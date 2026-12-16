import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { PLATFORM_ADAPTERS } from './adapters/platformAdapter';
import { getConfiguredDefaultGeminiModel } from './geminiService';
import {
  decryptSecretToken,
  encryptSecretToken,
  generateOpaqueToken,
  generatePairingCode,
  hashPassword,
  hashSecretToken,
  sanitizeDatabaseErrorMessage,
  timingSafeEqualStrings,
  verifyPassword,
} from './security';
import {
  DEFAULT_GREEN_THRESHOLD,
  DEFAULT_WEIGHTS,
  SCORING_VERSION,
  calculateLeadScore,
  getScoreLabel,
} from '../src/shared/scoring';
import type {
  AuditLogRecord,
  AuthUser,
  BotRunState,
  BotSettingsConfig,
  BotTaskRecord,
  CommentAnalysisResult,
  CommentRecord,
  ContentRecord,
  DashboardSummary,
  EvidenceAssetRecord,
  KeywordRecord,
  KeywordSuggestionRecord,
  LeadLifecycleStatus,
  LeadProfileRecord,
  ManualCaptureSessionRecord,
  NotificationRecord,
  PlatformCode,
  PlatformConnectionRecord,
  PlatformConnectionStatus,
  PlatformRecord,
  PlatformSyncRunRecord,
  PlatformWebhookEventRecord,
  TargetLocationRecord,
  TaskEventRecord,
  UserRole,
  WorkerRecord,
} from '../src/shared/types';

interface StoredUser extends AuthUser {
  passwordHash: string;
}

interface StoredSocialAccount {
  id: string;
  platformCode: string;
  externalId: string;
  displayName: string | null;
  profileUrl: string | null;
}

interface StoredLeadIdentity {
  leadProfileId: string;
  socialAccountId: string;
  matchMethod: 'same_platform_account' | 'manual_admin_verified';
  confidence: number;
  reviewedBy: string | null;
}

interface StoredWorker extends WorkerRecord {
  deviceTokenHash: string;
}

interface StoredPairing {
  codeHash: string;
  mode: 'local' | 'vps';
  expiresAt: string;
  usedAt: string | null;
  createdBy: string | null;
}

interface StoredPlatformCredential {
  connectionId: string;
  platformCode: PlatformCode;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  tokenExpiresAt: string | null;
  encryptionVersion: string;
}

export function parseDatabaseTargetInfo(connStr: string): {
  hostLabel: string;
  sslConfig: undefined | { rejectUnauthorized: boolean };
} {
  let parsed: URL;
  try {
    parsed = new URL(connStr);
  } catch {
    throw new Error('Format DATABASE_URL tidak valid (harus URL postgresql://...).');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Protokol DATABASE_URL harus postgres:// atau postgresql://.');
  }
  const hostname = parsed.hostname || 'unknown-host';
  const dbName = parsed.pathname.replace(/^\//, '') || 'neondb';
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
  const sslDisabled = isLocal && sslMode !== 'require' && sslMode !== 'verify-full';

  return {
    hostLabel: `${hostname}/${dbName}${sslDisabled ? ' (no-ssl)' : ' (ssl)'}`,
    sslConfig: sslDisabled ? undefined : { rejectUnauthorized: true },
  };
}

export class LeadHunterStore {
  private pool: Pool | null = null;
  public readonly storageMode: 'neon_postgres' | 'demo_memory';
  public readonly storageTarget: string = 'demo-memory';

  // In-memory state (digunakan untuk mode DEMO saat DATABASE_URL belum disetel,
  // serta sebagai cache/prototipe struktur data terpadu)
  private users: StoredUser[] = [];
  private platforms: PlatformRecord[] = [];
  private platformConnections: PlatformConnectionRecord[] = [];
  private platformCredentials = new Map<PlatformCode, StoredPlatformCredential>();
  private platformWebhookEvents: PlatformWebhookEventRecord[] = [];
  private platformSyncRuns: PlatformSyncRunRecord[] = [];
  private manualCaptureSessions: ManualCaptureSessionRecord[] = [];
  private keywords: KeywordRecord[] = [];
  private keywordSuggestions: KeywordSuggestionRecord[] = [];
  private locations: TargetLocationRecord[] = [];
  private contents: ContentRecord[] = [];
  private socialAccounts: StoredSocialAccount[] = [];
  private leadProfiles: Array<{
    id: string;
    displayLabel: string;
    platformCode: string;
    platformName: string;
    profileUrl: string | null;
    lifecycleStatus: LeadLifecycleStatus;
    explicitRegion: string | null;
    adminNotes: string;
    isDemo: boolean;
    firstSeenAt: string;
    lastSeenAt: string;
  }> = [];
  private leadIdentities: StoredLeadIdentity[] = [];
  private comments: CommentRecord[] = [];
  private workers: StoredWorker[] = [];
  private pairings: StoredPairing[] = [];
  private tasks: BotTaskRecord[] = [];
  private taskEvents: TaskEventRecord[] = [];
  private notifications: NotificationRecord[] = [];
  private auditLogs: AuditLogRecord[] = [];
  private evidenceAssets: EvidenceAssetRecord[] = [];
  private aiCache = new Map<string, { result: CommentAnalysisResult; cachedAtMs: number }>();
  private settings: BotSettingsConfig = {
    aiModel: getConfiguredDefaultGeminiModel(),
    promptVersion: 'v1.0-id-properti',
    scoringWeights: { ...DEFAULT_WEIGHTS },
    greenThreshold: DEFAULT_GREEN_THRESHOLD,
    monthlyBudgetCapIdr: 100000,
    dailyBudgetCapIdr: 5000,
    estimatedSpendIdr: 0,
    totalAiRequests: 0,
    cacheHitCount: 0,
    commentWindowDays: 10,
    maxVideosPerRun: 15,
    maxCommentsPerVideo: 50,
    scheduleIntervalMinutes: 60,
    activeWorkerMode: 'local',
    botState: 'idle',
    deduplicationPolicy: 'strict_same_platform',
    notificationPrefs: {
      notifyOnGreenLead: true,
      notifyOnWorkerOffline: true,
    },
  };

  constructor(databaseUrl?: string) {
    const connStr = databaseUrl?.trim();
    if (connStr) {
      const targetInfo = parseDatabaseTargetInfo(connStr);
      this.storageTarget = targetInfo.hostLabel;
      this.pool = new Pool({
        connectionString: connStr,
        ssl: targetInfo.sslConfig,
        max: 5,
        idleTimeoutMillis: 20000,
        connectionTimeoutMillis: 10000,
      });
      this.pool.on('error', (err) => {
        console.error('[Neon Postgres Pool Error]', sanitizeDatabaseErrorMessage(err.message));
      });
      this.storageMode = 'neon_postgres';
    } else {
      this.storageMode = 'demo_memory';
      this.storageTarget = 'demo-memory';
    }
  }

  async init(): Promise<void> {
    if (this.pool) {
      try {
        await this.pool.query('SELECT 1');
      } catch (err) {
        const safeMsg = sanitizeDatabaseErrorMessage(
          err instanceof Error ? err.message : 'Koneksi gagal'
        );
        throw new Error(
          `Gagal terhubung ke Neon PostgreSQL (${this.storageTarget}): ${safeMsg}. Server dihentikan agar tidak jatuh diam-diam ke mode demo_memory.`
        );
      }

      try {
        await this.pool.query(
          `CREATE TABLE IF NOT EXISTS schema_migrations (
             version TEXT PRIMARY KEY,
             applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
           )`
        );
        const migrationsDir = path.resolve(process.cwd(), 'migrations');
        if (fs.existsSync(migrationsDir)) {
          const appliedRes = await this.pool.query<{ version: string }>(
            `SELECT version FROM schema_migrations`
          );
          const applied = new Set(appliedRes.rows.map((r) => r.version));
          const files = fs
            .readdirSync(migrationsDir)
            .filter((f) => f.endsWith('.sql'))
            .sort();

          for (const file of files) {
            const version = file.replace(/\.sql$/i, '');
            if (applied.has(version)) continue;
            const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            const client = await this.pool.connect();
            try {
              await client.query('BEGIN');
              await client.query(sql);
              await client.query(
                `INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING`,
                [version]
              );
              await client.query('COMMIT');
            } catch (err) {
              await client.query('ROLLBACK').catch(() => {});
              throw err;
            } finally {
              client.release();
            }
          }
        }

        await this.seedPlatformsInPostgres();
        await this.ensurePlatformConnectionsInPostgres();
        await this.ensureDefaultSettingsInPostgres();
        await this.ensureDefaultLocationsInPostgres();
        await this.reconcileExpiredLeases();
        console.log(`[Neon Postgres] Koneksi & migrasi terverifikasi (${this.storageTarget})`);
        return;
      } catch (err) {
        const safeMsg = sanitizeDatabaseErrorMessage(
          err instanceof Error ? err.message : 'Migrasi gagal'
        );
        throw new Error(
          `Inisialisasi/migrasi Neon PostgreSQL (${this.storageTarget}) gagal: ${safeMsg}`
        );
      }
    }

    this.seedDemoMemoryState();
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  async checkDbHealth(): Promise<{
    dbOk: boolean;
    storageMode: 'neon_postgres' | 'demo_memory';
    storageTarget: string;
  }> {
    if (!this.pool) {
      return { dbOk: true, storageMode: this.storageMode, storageTarget: this.storageTarget };
    }
    try {
      await this.pool.query('SELECT 1');
      return { dbOk: true, storageMode: this.storageMode, storageTarget: this.storageTarget };
    } catch {
      return { dbOk: false, storageMode: this.storageMode, storageTarget: this.storageTarget };
    }
  }

  private async seedPlatformsInPostgres(): Promise<void> {
    if (!this.pool) return;
    for (const adapter of Object.values(PLATFORM_ADAPTERS)) {
      const cap = adapter.getCapability();
      await this.pool.query(
        `INSERT INTO platforms (code, display_name, adapter_key, enabled, support_status, capability_json)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (code) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           support_status = EXCLUDED.support_status,
           capability_json = EXCLUDED.capability_json,
           updated_at = NOW()`,
        [
          adapter.code,
          adapter.displayName,
          adapter.code,
          adapter.code === 'youtube',
          adapter.supportStatus,
          JSON.stringify(cap),
        ]
      );
    }
  }

  private async ensurePlatformConnectionsInPostgres(): Promise<void> {
    if (!this.pool) return;
    const codes: PlatformCode[] = ['youtube', 'facebook', 'instagram', 'tiktok'];
    for (const code of codes) {
      await this.pool.query(
        `INSERT INTO platform_connections (platform_code, account_type, connection_status)
         VALUES ($1, $2, 'NEEDS_CONFIGURATION')
         ON CONFLICT (platform_code) DO NOTHING`,
        [code, code === 'youtube' ? 'api_key' : 'oauth_app']
      );
    }
  }

  private async ensureDefaultSettingsInPostgres(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO bot_settings (setting_key, setting_value_json)
       VALUES ('global_config', $1::jsonb)
       ON CONFLICT (setting_key) DO NOTHING`,
      [JSON.stringify(this.settings)]
    );
  }

  private async ensureDefaultLocationsInPostgres(): Promise<void> {
    if (!this.pool) return;
    const countRes = await this.pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM target_locations`
    );
    if (Number(countRes.rows[0]?.cnt ?? '0') > 0) return;

    const defaults = [
      {
        name: 'Pontianak',
        regionCode: 'PTK',
        synonyms: [
          'pontianak kota',
          'pontianak barat',
          'pontianak selatan',
          'pontianak tenggara',
          'pontianak timur',
          'pontianak utara',
          'sungai jawi',
          'kota baru',
          'parit haji husin',
        ],
        areaNotes: 'Target utama wilayah Kota Pontianak.',
      },
      {
        name: 'Kubu Raya',
        regionCode: 'KBR',
        synonyms: ['sungai raya', 'sungai kakap', 'rasau jaya', 'kuala dua', 'parit baru'],
        areaNotes: 'Area penyangga pertumbuhan perumahan subsidi & komersial Pontianak dan sekitarnya.',
      },
    ];

    for (const loc of defaults) {
      await this.pool.query(
        `INSERT INTO target_locations (name, region_code, synonyms_json, area_notes, active)
         VALUES ($1, $2, $3::jsonb, $4, TRUE)
         ON CONFLICT (name) DO NOTHING`,
        [loc.name, loc.regionCode, JSON.stringify(loc.synonyms), loc.areaNotes]
      );
    }
  }

  private seedDemoMemoryState(): void {
    const now = Date.now();
    const hoursAgo = (h: number) => new Date(now - h * 3600 * 1000).toISOString();
    const daysAgo = (d: number) => new Date(now - d * 86400 * 1000).toISOString();

    this.platforms = Object.values(PLATFORM_ADAPTERS).map((adapter, idx) => ({
      id: `plat-${idx + 1}`,
      code: adapter.code,
      displayName: adapter.displayName,
      adapterKey: adapter.code,
      enabled: adapter.code === 'youtube',
      supportStatus: adapter.supportStatus,
      capability: adapter.getCapability(),
    }));

    const initNowIso = new Date().toISOString();
    this.platformConnections = (['youtube', 'facebook', 'instagram', 'tiktok'] as PlatformCode[]).map(
      (code, idx) => ({
        id: `pconn-${idx + 1}`,
        platformCode: code,
        externalAccountId: null,
        accountDisplayName: null,
        accountType: code === 'youtube' ? 'api_key' : 'oauth_app',
        connectionStatus: 'NEEDS_CONFIGURATION',
        permissions: [],
        connectedAt: null,
        expiresAt: null,
        lastVerifiedAt: null,
        lastError: null,
        hasEncryptedCredential: false,
        createdAt: initNowIso,
        updatedAt: initNowIso,
      })
    );

    this.locations = [
      {
        id: 'loc-ptk',
        name: 'Pontianak',
        regionCode: 'PTK',
        synonyms: [
          'pontianak kota',
          'pontianak barat',
          'pontianak selatan',
          'pontianak tenggara',
          'pontianak timur',
          'pontianak utara',
          'sungai jawi',
          'kota baru',
          'parit haji husin',
        ],
        areaNotes: 'Target utama wilayah Kota Pontianak.',
        active: true,
      },
      {
        id: 'loc-kbr',
        name: 'Kubu Raya',
        regionCode: 'KBR',
        synonyms: ['sungai raya', 'sungai kakap', 'rasau jaya', 'kuala dua', 'parit baru'],
        areaNotes: 'Area penyangga pertumbuhan perumahan subsidi & komersial.',
        active: true,
      },
    ];

    this.keywords = [
      {
        id: 'kw-1',
        phrase: 'rumah dijual pontianak',
        category: 'properti',
        language: 'id',
        targetRegion: 'Pontianak',
        platformCode: 'youtube',
        priority: 9,
        approvalMode: 'approval',
        maxResults: 15,
        active: true,
        createdAt: daysAgo(5),
      },
      {
        id: 'kw-2',
        phrase: 'perumahan subsidi kubu raya',
        category: 'kpr-subsidi',
        language: 'id',
        targetRegion: 'Kubu Raya',
        platformCode: 'youtube',
        priority: 8,
        approvalMode: 'approval',
        maxResults: 15,
        active: true,
        createdAt: daysAgo(4),
      },
      {
        id: 'kw-3',
        phrase: 'kpr rumah sungai kakap',
        category: 'kpr',
        language: 'id',
        targetRegion: 'Kubu Raya',
        platformCode: 'youtube',
        priority: 7,
        approvalMode: 'manual',
        maxResults: 10,
        active: true,
        createdAt: daysAgo(2),
      },
    ];

    this.keywordSuggestions = [
      {
        id: 'kws-1',
        keywordId: 'kw-1',
        basePhrase: 'rumah dijual pontianak',
        suggestedPhrase: 'simulasi cicilan kpr rumah pontianak 2026',
        rationale: 'Menarik komentar calon pembeli yang aktif menghitung DP dan angsuran bulanan.',
        status: 'pending',
        modelVersion: 'gemini-4-hydrogen',
        createdAt: hoursAgo(6),
      },
      {
        id: 'kws-2',
        keywordId: 'kw-2',
        basePhrase: 'perumahan subsidi kubu raya',
        suggestedPhrase: 'review rumah subsidi sungai raya dalam',
        rationale: 'Menjangkau area berkembang di Sungai Raya dengan banyak pertanyaan ketersediaan unit.',
        status: 'pending',
        modelVersion: 'gemini-4-hydrogen',
        createdAt: hoursAgo(4),
      },
    ];

    this.contents = [
      {
        id: 'cnt-1',
        platformCode: 'youtube',
        platformName: 'YouTube',
        externalId: 'DEMO_YT_VID_001',
        url: 'https://www.youtube.com/watch?v=DEMO_YT_VID_001',
        title: '[DEMO] Review Perumahan Subsidi & Komersial Sungai Raya Dalam Pontianak',
        caption: 'Tur unit tipe 36 dan tipe 45 akses dekat bandara Supadio dan kota.',
        publishedAt: daysAgo(4),
        relevanceStatus: 'relevant',
        relevanceReason: 'Membahas langsung unit perumahan, skema KPR, dan lokasi Pontianak/Kubu Raya.',
        isDemo: true,
        lastSeenAt: hoursAgo(2),
      },
      {
        id: 'cnt-2',
        platformCode: 'youtube',
        platformName: 'YouTube',
        externalId: 'DEMO_YT_VID_002',
        url: 'https://www.youtube.com/watch?v=DEMO_YT_VID_002',
        title: '[DEMO] Rumah Minimalis Siap Huni Pontianak Tenggara',
        caption: 'Update stok unit terbaru beserta info cicilan.',
        publishedAt: daysAgo(7),
        relevanceStatus: 'relevant',
        relevanceReason: 'Konten penawaran properti di wilayah Pontianak Tenggara.',
        isDemo: true,
        lastSeenAt: hoursAgo(3),
      },
    ];

    const demoAccounts: StoredSocialAccount[] = [
      {
        id: 'sa-1',
        platformCode: 'youtube',
        externalId: 'DEMO_UC_01',
        displayName: 'Budi Santoso [DEMO]',
        profileUrl: 'https://www.youtube.com/@demo_budi_santoso',
      },
      {
        id: 'sa-2',
        platformCode: 'youtube',
        externalId: 'DEMO_UC_02',
        displayName: 'Sari Wulandari [DEMO]',
        profileUrl: 'https://www.youtube.com/@demo_sari_wulandari',
      },
      {
        id: 'sa-3',
        platformCode: 'youtube',
        externalId: 'DEMO_UC_03',
        displayName: 'Hendra Wijaya [DEMO]',
        profileUrl: 'https://www.youtube.com/@demo_hendra_w',
      },
      {
        id: 'sa-4',
        platformCode: 'youtube',
        externalId: 'DEMO_UC_04',
        displayName: 'Rina P [DEMO]',
        profileUrl: 'https://www.youtube.com/@demo_rina_p',
      },
    ];
    this.socialAccounts = demoAccounts;

    this.leadProfiles = [
      {
        id: 'lead-1',
        displayLabel: 'Budi Santoso [DEMO]',
        platformCode: 'youtube',
        platformName: 'YouTube',
        profileUrl: demoAccounts[0].profileUrl,
        lifecycleStatus: 'Baru',
        explicitRegion: 'Kubu Raya',
        adminNotes: 'Data DEMO: menunjukkan minat kuat pada unit di Sungai Raya.',
        isDemo: true,
        firstSeenAt: daysAgo(3),
        lastSeenAt: hoursAgo(3),
      },
      {
        id: 'lead-2',
        displayLabel: 'Sari Wulandari [DEMO]',
        platformCode: 'youtube',
        platformName: 'YouTube',
        profileUrl: demoAccounts[1].profileUrl,
        lifecycleStatus: 'Ditinjau',
        explicitRegion: 'Pontianak',
        adminNotes: 'Data DEMO: menanyakan jadwal survei akhir pekan.',
        isDemo: true,
        firstSeenAt: daysAgo(2),
        lastSeenAt: hoursAgo(5),
      },
      {
        id: 'lead-3',
        displayLabel: 'Hendra Wijaya [DEMO]',
        platformCode: 'youtube',
        platformName: 'YouTube',
        profileUrl: demoAccounts[2].profileUrl,
        lifecycleStatus: 'Baru',
        explicitRegion: null,
        adminNotes: 'Data DEMO: komentar pujian umum tanpa sinyal lokasi.',
        isDemo: true,
        firstSeenAt: daysAgo(1),
        lastSeenAt: hoursAgo(12),
      },
      {
        id: 'lead-4',
        displayLabel: 'Rina P [DEMO]',
        platformCode: 'youtube',
        platformName: 'YouTube',
        profileUrl: demoAccounts[3].profileUrl,
        lifecycleStatus: 'Baru',
        explicitRegion: null,
        adminNotes: 'Data DEMO: komentar terlalu singkat, belum dapat dinilai.',
        isDemo: true,
        firstSeenAt: daysAgo(1),
        lastSeenAt: hoursAgo(18),
      },
    ];

    this.leadIdentities = [
      { leadProfileId: 'lead-1', socialAccountId: 'sa-1', matchMethod: 'same_platform_account', confidence: 1, reviewedBy: null },
      { leadProfileId: 'lead-2', socialAccountId: 'sa-2', matchMethod: 'same_platform_account', confidence: 1, reviewedBy: null },
      { leadProfileId: 'lead-3', socialAccountId: 'sa-3', matchMethod: 'same_platform_account', confidence: 1, reviewedBy: null },
      { leadProfileId: 'lead-4', socialAccountId: 'sa-4', matchMethod: 'same_platform_account', confidence: 1, reviewedBy: null },
    ];

    this.comments = [
      {
        id: 'cmt-1',
        platformCode: 'youtube',
        externalId: 'DEMO_CMT_101',
        contentId: 'cnt-1',
        contentTitle: this.contents[0].title,
        contentUrl: this.contents[0].url,
        socialAccountId: 'sa-1',
        accountDisplayName: 'Budi Santoso [DEMO]',
        accountProfileUrl: demoAccounts[0].profileUrl,
        leadProfileId: 'lead-1',
        text: '[DEMO] Untuk rumah di Sungai Raya Dalam DP nya berapa ya min? Bisa KPR subsidi untuk karyawan swasta?',
        publishedAt: hoursAgo(3),
        timestampStatus: 'verified',
        capturedAt: hoursAgo(2),
        captureStatus: 'complete',
        isDemo: true,
        analysis: {
          intentCategory: 'financing',
          contentScore: 90,
          locationScore: 95,
          recencyScore: 99,
          totalScore: 94,
          isGreenThreshold: true,
          scoreLabel: getScoreLabel(94),
          confidence: 0.92,
          locationEvidence: 'Menyebut "Sungai Raya Dalam"',
          reason: 'Menanyakan DP dan kelayakan KPR subsidi secara spesifik di wilayah target.',
          needsHumanReview: false,
          modelVersion: 'demo-seed',
          promptVersion: 'v1.0-id-properti',
          scoringVersion: SCORING_VERSION,
        },
      },
      {
        id: 'cmt-2',
        platformCode: 'youtube',
        externalId: 'DEMO_CMT_102',
        contentId: 'cnt-1',
        contentTitle: this.contents[0].title,
        contentUrl: this.contents[0].url,
        socialAccountId: 'sa-1',
        accountDisplayName: 'Budi Santoso [DEMO]',
        accountProfileUrl: demoAccounts[0].profileUrl,
        leadProfileId: 'lead-1',
        text: '[DEMO] Kalau masih ada unit blok depan saya mau cek lokasi minggu ini.',
        publishedAt: daysAgo(2),
        timestampStatus: 'verified',
        capturedAt: hoursAgo(2),
        captureStatus: 'complete',
        isDemo: true,
        analysis: {
          intentCategory: 'availability',
          contentScore: 86,
          locationScore: 0,
          recencyScore: 90,
          totalScore: 57,
          isGreenThreshold: false,
          scoreLabel: getScoreLabel(57),
          confidence: 0.81,
          locationEvidence: '',
          reason: 'Menanyakan ketersediaan unit dan rencana survei.',
          needsHumanReview: true,
          modelVersion: 'demo-seed',
          promptVersion: 'v1.0-id-properti',
          scoringVersion: SCORING_VERSION,
        },
      },
      {
        id: 'cmt-3',
        platformCode: 'youtube',
        externalId: 'DEMO_CMT_103',
        contentId: 'cnt-2',
        contentTitle: this.contents[1].title,
        contentUrl: this.contents[1].url,
        socialAccountId: 'sa-2',
        accountDisplayName: 'Sari Wulandari [DEMO]',
        accountProfileUrl: demoAccounts[1].profileUrl,
        leadProfileId: 'lead-2',
        text: '[DEMO] Harga cash untuk daerah Pontianak Tenggara berapa? Saya rencana mau beli tahun ini.',
        publishedAt: hoursAgo(5),
        timestampStatus: 'verified',
        capturedAt: hoursAgo(3),
        captureStatus: 'complete',
        isDemo: true,
        analysis: {
          intentCategory: 'purchase_intent',
          contentScore: 92,
          locationScore: 95,
          recencyScore: 98,
          totalScore: 95,
          isGreenThreshold: true,
          scoreLabel: getScoreLabel(95),
          confidence: 0.94,
          locationEvidence: 'Menyebut "Pontianak Tenggara"',
          reason: 'Menyatakan rencana pembelian dan menanyakan harga di wilayah Pontianak Tenggara.',
          needsHumanReview: false,
          modelVersion: 'demo-seed',
          promptVersion: 'v1.0-id-properti',
          scoringVersion: SCORING_VERSION,
        },
      },
      {
        id: 'cmt-4',
        platformCode: 'youtube',
        externalId: 'DEMO_CMT_104',
        contentId: 'cnt-2',
        contentTitle: this.contents[1].title,
        contentUrl: this.contents[1].url,
        socialAccountId: 'sa-3',
        accountDisplayName: 'Hendra Wijaya [DEMO]',
        accountProfileUrl: demoAccounts[2].profileUrl,
        leadProfileId: 'lead-3',
        text: '[DEMO] Keren banget desain rumahnya bang, sukses terus.',
        publishedAt: hoursAgo(12),
        timestampStatus: 'verified',
        capturedAt: hoursAgo(3),
        captureStatus: 'complete',
        isDemo: true,
        analysis: {
          intentCategory: 'general',
          contentScore: 20,
          locationScore: 0,
          recencyScore: 95,
          totalScore: 32,
          isGreenThreshold: false,
          scoreLabel: getScoreLabel(32),
          confidence: 0.88,
          locationEvidence: '',
          reason: 'Pujian umum tanpa indikasi minat membeli atau lokasi.',
          needsHumanReview: false,
          modelVersion: 'demo-seed',
          promptVersion: 'v1.0-id-properti',
          scoringVersion: SCORING_VERSION,
        },
      },
      {
        id: 'cmt-5',
        platformCode: 'youtube',
        externalId: 'DEMO_CMT_105',
        contentId: 'cnt-2',
        contentTitle: this.contents[1].title,
        contentUrl: this.contents[1].url,
        socialAccountId: 'sa-4',
        accountDisplayName: 'Rina P [DEMO]',
        accountProfileUrl: demoAccounts[3].profileUrl,
        leadProfileId: 'lead-4',
        text: '[DEMO] Info?',
        publishedAt: null,
        timestampStatus: 'timestamp_unknown',
        capturedAt: hoursAgo(3),
        captureStatus: 'partial',
        isDemo: true,
        analysis: {
          intentCategory: 'unknown',
          contentScore: null,
          locationScore: null,
          recencyScore: null,
          totalScore: null,
          isGreenThreshold: false,
          scoreLabel: getScoreLabel(null),
          confidence: 0.15,
          locationEvidence: '',
          reason: 'Teks terlalu singkat dan tanggal komentar tidak diketahui.',
          needsHumanReview: true,
          modelVersion: 'demo-seed',
          promptVersion: 'v1.0-id-properti',
          scoringVersion: SCORING_VERSION,
        },
      },
    ];

    this.notifications = [
      {
        id: 'notif-1',
        channel: 'dashboard',
        title: '[DEMO] Prospek Potensial (Skor 95) Ditemukan',
        body: 'Sari Wulandari [DEMO] menanyakan harga cash rumah di Pontianak Tenggara.',
        status: 'unread',
        createdAt: hoursAgo(3),
      },
      {
        id: 'notif-2',
        channel: 'dashboard',
        title: '[DEMO] Prospek Potensial (Skor 94) Ditemukan',
        body: 'Budi Santoso [DEMO] menanyakan DP & KPR subsidi di Sungai Raya Dalam.',
        status: 'unread',
        createdAt: hoursAgo(2),
      },
    ];

    this.auditLogs = [
      {
        id: 'aud-1',
        userEmail: 'system',
        action: 'DEMO_SEED_INITIALIZED',
        entityType: 'system',
        entityId: null,
        metadata: { note: 'Data berlabel DEMO aktif karena DATABASE_URL Neon belum disetel.' },
        createdAt: hoursAgo(3),
      },
    ];
  }

  // ==================== AUTH & USERS ====================
  async getAuthStatus(): Promise<{
    bootstrapped: boolean;
    envPasscodeActive: boolean;
    userCount: number;
  }> {
    const envPasscodeActive = Boolean(process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim());
    if (this.pool) {
      const res = await this.pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM users`);
      const userCount = Number(res.rows[0]?.cnt ?? '0');
      return { bootstrapped: userCount > 0 || envPasscodeActive, envPasscodeActive, userCount };
    }
    const userCount = this.users.length;
    return { bootstrapped: userCount > 0 || envPasscodeActive, envPasscodeActive, userCount };
  }

  async getUserById(id: string): Promise<AuthUser | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        email: string;
        display_name: string;
        role: UserRole;
        status: 'active' | 'disabled';
      }>(`SELECT id, email, display_name, role, status FROM users WHERE id = $1`, [id]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        role: r.role,
        status: r.status,
      };
    }
    const found = this.users.find((u) => u.id === id);
    if (!found) return null;
    const { passwordHash: _p, ...pub } = found;
    return pub;
  }

  async bootstrapSuperAdmin(params: {
    email: string;
    displayName: string;
    password: string;
  }): Promise<AuthUser> {
    if (process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim()) {
      throw new Error('Akun Super Admin dikelola lewat ADMIN_BOOTSTRAP_PASSCODE. Silakan login.');
    }
    const email = params.email.trim().toLowerCase();
    const passwordHash = hashPassword(params.password);

    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(90420261)`);
        const cntRes = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM users`);
        if (Number(cntRes.rows[0]?.cnt ?? '0') > 0) {
          throw new Error('Akun Super Admin sudah diklaim. Silakan login.');
        }
        const res = await client.query<{
          id: string;
          email: string;
          display_name: string;
          role: UserRole;
          status: 'active' | 'disabled';
        }>(
          `INSERT INTO users (email, display_name, password_hash, role, status)
           VALUES ($1, $2, $3, 'super_admin', 'active')
           RETURNING id, email, display_name, role, status`,
          [email, params.displayName.trim(), passwordHash]
        );
        await client.query('COMMIT');
        const row = res.rows[0];
        await this.addAuditLog(row.id, email, 'BOOTSTRAP_SUPER_ADMIN', 'users', row.id, {});
        return {
          id: row.id,
          email: row.email,
          displayName: row.display_name,
          role: row.role,
          status: row.status,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    if (this.users.length > 0) {
      throw new Error('Akun Super Admin sudah diklaim. Silakan login.');
    }

    const user: StoredUser = {
      id: crypto.randomUUID(),
      email,
      displayName: params.displayName.trim(),
      role: 'super_admin',
      status: 'active',
      passwordHash,
    };
    this.users.push(user);
    await this.addAuditLog(user.id, user.email, 'BOOTSTRAP_SUPER_ADMIN', 'users', user.id, {});
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      status: user.status,
    };
  }

  async authenticateUser(email: string, password: string): Promise<AuthUser | null> {
    const cleanEmail = email.trim().toLowerCase();
    const envPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim();
    const passcodeMatched = Boolean(envPasscode && timingSafeEqualStrings(password, envPasscode));

    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(90420261)`);
        const res = await client.query<{
          id: string;
          email: string;
          display_name: string;
          password_hash: string;
          role: UserRole;
          status: 'active' | 'disabled';
        }>(`SELECT id, email, display_name, password_hash, role, status FROM users WHERE email = $1`, [
          cleanEmail,
        ]);
        const row = res.rows[0];
        if (row) {
          await client.query('COMMIT');
          if (row.status !== 'active') return null;
          const ok =
            verifyPassword(password, row.password_hash) ||
            (row.role === 'super_admin' && passcodeMatched);
          if (!ok) return null;
          return {
            id: row.id,
            email: row.email,
            displayName: row.display_name,
            role: row.role,
            status: row.status,
          };
        }

        // ADMIN_BOOTSTRAP_PASSCODE hanya boleh mengklaim Super Admin PERTAMA saat tabel users masih kosong
        const cntRes = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM users`);
        const totalUsers = Number(cntRes.rows[0]?.cnt ?? '0');
        if (totalUsers === 0 && passcodeMatched && envPasscode) {
          const ins = await client.query<{
            id: string;
            email: string;
            display_name: string;
            role: UserRole;
            status: 'active' | 'disabled';
          }>(
            `INSERT INTO users (email, display_name, password_hash, role, status)
             VALUES ($1, $2, $3, 'super_admin', 'active')
             RETURNING id, email, display_name, role, status`,
            [cleanEmail, 'Super Admin', hashPassword(envPasscode)]
          );
          await client.query('COMMIT');
          const created = ins.rows[0];
          await this.addAuditLog(created.id, cleanEmail, 'BOOTSTRAP_SUPER_ADMIN_PASSCODE', 'users', created.id, {});
          return {
            id: created.id,
            email: created.email,
            displayName: created.display_name,
            role: created.role,
            status: created.status,
          };
        }
        await client.query('COMMIT');
        return null;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    const found = this.users.find((u) => u.email === cleanEmail);
    if (found) {
      if (found.status !== 'active') return null;
      const ok =
        verifyPassword(password, found.passwordHash) ||
        (found.role === 'super_admin' && passcodeMatched);
      if (!ok) return null;
      return {
        id: found.id,
        email: found.email,
        displayName: found.displayName,
        role: found.role,
        status: found.status,
      };
    }

    if (this.users.length === 0 && passcodeMatched && envPasscode) {
      const created: StoredUser = {
        id: crypto.randomUUID(),
        email: cleanEmail,
        displayName: 'Super Admin',
        role: 'super_admin',
        status: 'active',
        passwordHash: hashPassword(envPasscode),
      };
      this.users.push(created);
      await this.addAuditLog(created.id, cleanEmail, 'BOOTSTRAP_SUPER_ADMIN_PASSCODE', 'users', created.id, {});
      return {
        id: created.id,
        email: created.email,
        displayName: created.displayName,
        role: created.role,
        status: created.status,
      };
    }

    return null;
  }

  async changeUserPassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    actorEmail: string
  ): Promise<{ ok: boolean; error?: string }> {
    if (newPassword.length < 8) {
      return { ok: false, error: 'Password baru minimal 8 karakter.' };
    }
    const newHash = hashPassword(newPassword);

    if (this.pool) {
      const res = await this.pool.query<{ password_hash: string; status: string }>(
        `SELECT password_hash, status FROM users WHERE id = $1`,
        [userId]
      );
      const row = res.rows[0];
      if (!row || row.status !== 'active') {
        return { ok: false, error: 'Akun tidak ditemukan atau tidak aktif.' };
      }
      if (!verifyPassword(currentPassword, row.password_hash)) {
        return { ok: false, error: 'Password saat ini salah.' };
      }
      await this.pool.query(
        `UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1`,
        [userId, newHash]
      );
      await this.addAuditLog(userId, actorEmail, 'CHANGE_PASSWORD', 'users', userId, {});
      return { ok: true };
    }

    const found = this.users.find((u) => u.id === userId && u.status === 'active');
    if (!found) {
      return { ok: false, error: 'Akun tidak ditemukan atau tidak aktif.' };
    }
    if (!verifyPassword(currentPassword, found.passwordHash)) {
      return { ok: false, error: 'Password saat ini salah.' };
    }
    found.passwordHash = newHash;
    await this.addAuditLog(userId, actorEmail, 'CHANGE_PASSWORD', 'users', userId, {});
    return { ok: true };
  }

  async listUsers(): Promise<AuthUser[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        email: string;
        display_name: string;
        role: UserRole;
        status: 'active' | 'disabled';
      }>(`SELECT id, email, display_name, role, status FROM users ORDER BY created_at ASC`);
      return res.rows.map((r) => ({
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        role: r.role,
        status: r.status,
      }));
    }
    return this.users.map(({ passwordHash: _p, ...u }) => u);
  }

  async createUser(params: {
    email: string;
    displayName: string;
    password: string;
    role: UserRole;
    actor: AuthUser;
  }): Promise<AuthUser> {
    const email = params.email.trim().toLowerCase();
    const passwordHash = hashPassword(params.password);
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        email: string;
        display_name: string;
        role: UserRole;
        status: 'active' | 'disabled';
      }>(
        `INSERT INTO users (email, display_name, password_hash, role, status)
         VALUES ($1, $2, $3, $4, 'active')
         RETURNING id, email, display_name, role, status`,
        [email, params.displayName.trim(), passwordHash, params.role]
      );
      const r = res.rows[0];
      await this.addAuditLog(params.actor.id, params.actor.email, 'CREATE_USER', 'users', r.id, {
        email,
        role: params.role,
      });
      return {
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        role: r.role,
        status: r.status,
      };
    }

    if (this.users.some((u) => u.email === email)) {
      throw new Error('Email sudah terdaftar.');
    }
    const u: StoredUser = {
      id: crypto.randomUUID(),
      email,
      displayName: params.displayName.trim(),
      role: params.role,
      status: 'active',
      passwordHash,
    };
    this.users.push(u);
    await this.addAuditLog(params.actor.id, params.actor.email, 'CREATE_USER', 'users', u.id, {
      email,
      role: params.role,
    });
    const { passwordHash: _p, ...pub } = u;
    return pub;
  }

  async updateUser(
    id: string,
    patch: { role?: UserRole; status?: 'active' | 'disabled' },
    actor: AuthUser
  ): Promise<AuthUser | null> {
    if (id === actor.id && (patch.role !== undefined || patch.status === 'disabled')) {
      throw new Error('Super Admin tidak dapat mengubah role atau menonaktifkan akunnya sendiri.');
    }
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        email: string;
        display_name: string;
        role: UserRole;
        status: 'active' | 'disabled';
      }>(
        `UPDATE users
         SET role = COALESCE($2, role), status = COALESCE($3, status), updated_at = NOW()
         WHERE id = $1
         RETURNING id, email, display_name, role, status`,
        [id, patch.role ?? null, patch.status ?? null]
      );
      const r = res.rows[0];
      if (!r) return null;
      await this.addAuditLog(actor.id, actor.email, 'UPDATE_USER', 'users', id, patch);
      return {
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        role: r.role,
        status: r.status,
      };
    }

    const found = this.users.find((u) => u.id === id);
    if (!found) return null;
    if (patch.role) found.role = patch.role;
    if (patch.status) found.status = patch.status;
    await this.addAuditLog(actor.id, actor.email, 'UPDATE_USER', 'users', id, patch);
    const { passwordHash: _p, ...pub } = found;
    return pub;
  }

  // ==================== PLATFORMS ====================
  async listPlatforms(): Promise<PlatformRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        code: string;
        display_name: string;
        adapter_key: string;
        enabled: boolean;
        support_status: PlatformRecord['supportStatus'];
        capability_json: PlatformRecord['capability'];
      }>(`SELECT id, code, display_name, adapter_key, enabled, support_status, capability_json FROM platforms ORDER BY code ASC`);
      return res.rows.map((r) => ({
        id: r.id,
        code: r.code,
        displayName: r.display_name,
        adapterKey: r.adapter_key,
        enabled: r.enabled,
        supportStatus: r.support_status,
        capability: PLATFORM_ADAPTERS[r.code]?.getCapability() ?? r.capability_json,
      }));
    }
    return this.platforms.map((p) => ({
      ...p,
      capability: PLATFORM_ADAPTERS[p.code]?.getCapability() ?? p.capability,
    }));
  }

  async togglePlatform(code: string, enabled: boolean, actor: AuthUser): Promise<PlatformRecord | null> {
    const adapter = PLATFORM_ADAPTERS[code];
    if (!adapter) return null;

    if (enabled && adapter.supportStatus === 'UNAVAILABLE') {
      throw new Error(
        `Platform ${adapter.displayName} berstatus UNAVAILABLE: ${adapter.getCapability().reason}`
      );
    }

    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        code: string;
        display_name: string;
        adapter_key: string;
        enabled: boolean;
        support_status: PlatformRecord['supportStatus'];
        capability_json: PlatformRecord['capability'];
      }>(
        `UPDATE platforms SET enabled = $2, updated_at = NOW() WHERE code = $1
         RETURNING id, code, display_name, adapter_key, enabled, support_status, capability_json`,
        [code, enabled]
      );
      const r = res.rows[0];
      if (!r) return null;
      await this.addAuditLog(actor.id, actor.email, 'TOGGLE_PLATFORM', 'platforms', code, { enabled });
      return {
        id: r.id,
        code: r.code,
        displayName: r.display_name,
        adapterKey: r.adapter_key,
        enabled: r.enabled,
        supportStatus: r.support_status,
        capability: adapter.getCapability(),
      };
    }

    const found = this.platforms.find((p) => p.code === code);
    if (!found) return null;
    found.enabled = enabled;
    await this.addAuditLog(actor.id, actor.email, 'TOGGLE_PLATFORM', 'platforms', code, { enabled });
    return { ...found, capability: adapter.getCapability() };
  }

  // ==================== KEYWORDS & SUGGESTIONS ====================
  async listKeywords(): Promise<KeywordRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        phrase: string;
        category: string;
        language: string;
        target_region: string;
        platform_code: string;
        priority: number;
        approval_mode: KeywordRecord['approvalMode'];
        max_results: number;
        active: boolean;
        created_at: Date;
      }>(`SELECT * FROM keywords ORDER BY priority DESC, created_at DESC`);
      return res.rows.map((r) => ({
        id: r.id,
        phrase: r.phrase,
        category: r.category,
        language: r.language,
        targetRegion: r.target_region,
        platformCode: r.platform_code,
        priority: r.priority,
        approvalMode: r.approval_mode,
        maxResults: r.max_results,
        active: r.active,
        createdAt: r.created_at.toISOString(),
      }));
    }
    return [...this.keywords].sort((a, b) => b.priority - a.priority);
  }

  async createKeyword(
    input: Omit<KeywordRecord, 'id' | 'createdAt'>,
    actor: AuthUser
  ): Promise<KeywordRecord> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        phrase: string;
        category: string;
        language: string;
        target_region: string;
        platform_code: string;
        priority: number;
        approval_mode: KeywordRecord['approvalMode'];
        max_results: number;
        active: boolean;
        created_at: Date;
      }>(
        `INSERT INTO keywords (phrase, category, language, target_region, platform_code, priority, approval_mode, max_results, active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          input.phrase.trim(),
          input.category,
          input.language,
          input.targetRegion,
          input.platformCode,
          input.priority,
          input.approvalMode,
          input.maxResults,
          input.active,
          actor.id,
        ]
      );
      const r = res.rows[0];
      await this.addAuditLog(actor.id, actor.email, 'CREATE_KEYWORD', 'keywords', r.id, {
        phrase: r.phrase,
      });
      return {
        id: r.id,
        phrase: r.phrase,
        category: r.category,
        language: r.language,
        targetRegion: r.target_region,
        platformCode: r.platform_code,
        priority: r.priority,
        approvalMode: r.approval_mode,
        maxResults: r.max_results,
        active: r.active,
        createdAt: r.created_at.toISOString(),
      };
    }

    const rec: KeywordRecord = {
      ...input,
      id: crypto.randomUUID(),
      phrase: input.phrase.trim(),
      createdAt: new Date().toISOString(),
    };
    this.keywords.unshift(rec);
    await this.addAuditLog(actor.id, actor.email, 'CREATE_KEYWORD', 'keywords', rec.id, {
      phrase: rec.phrase,
    });
    return rec;
  }

  async updateKeyword(
    id: string,
    patch: Partial<Omit<KeywordRecord, 'id' | 'createdAt'>>,
    actor: AuthUser
  ): Promise<KeywordRecord | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        phrase: string;
        category: string;
        language: string;
        target_region: string;
        platform_code: string;
        priority: number;
        approval_mode: KeywordRecord['approvalMode'];
        max_results: number;
        active: boolean;
        created_at: Date;
      }>(
        `UPDATE keywords
         SET phrase = COALESCE($2, phrase),
             category = COALESCE($3, category),
             target_region = COALESCE($4, target_region),
             priority = COALESCE($5, priority),
             approval_mode = COALESCE($6, approval_mode),
             max_results = COALESCE($7, max_results),
             active = COALESCE($8, active),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          id,
          patch.phrase ?? null,
          patch.category ?? null,
          patch.targetRegion ?? null,
          patch.priority ?? null,
          patch.approvalMode ?? null,
          patch.maxResults ?? null,
          patch.active ?? null,
        ]
      );
      const r = res.rows[0];
      if (!r) return null;
      await this.addAuditLog(actor.id, actor.email, 'UPDATE_KEYWORD', 'keywords', id, patch);
      return {
        id: r.id,
        phrase: r.phrase,
        category: r.category,
        language: r.language,
        targetRegion: r.target_region,
        platformCode: r.platform_code,
        priority: r.priority,
        approvalMode: r.approval_mode,
        maxResults: r.max_results,
        active: r.active,
        createdAt: r.created_at.toISOString(),
      };
    }

    const found = this.keywords.find((k) => k.id === id);
    if (!found) return null;
    Object.assign(found, patch);
    await this.addAuditLog(actor.id, actor.email, 'UPDATE_KEYWORD', 'keywords', id, patch);
    return found;
  }

  async deleteKeyword(id: string, actor: AuthUser): Promise<boolean> {
    if (this.pool) {
      const res = await this.pool.query(`DELETE FROM keywords WHERE id = $1`, [id]);
      if ((res.rowCount ?? 0) > 0) {
        await this.addAuditLog(actor.id, actor.email, 'DELETE_KEYWORD', 'keywords', id, {});
        return true;
      }
      return false;
    }
    const idx = this.keywords.findIndex((k) => k.id === id);
    if (idx === -1) return false;
    this.keywords.splice(idx, 1);
    await this.addAuditLog(actor.id, actor.email, 'DELETE_KEYWORD', 'keywords', id, {});
    return true;
  }

  async listKeywordSuggestions(): Promise<KeywordSuggestionRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        keyword_id: string;
        base_phrase: string;
        suggested_phrase: string;
        rationale: string;
        status: KeywordSuggestionRecord['status'];
        model_version: string;
        created_at: Date;
      }>(
        `SELECT ks.*, k.phrase AS base_phrase
         FROM keyword_suggestions ks
         JOIN keywords k ON k.id = ks.keyword_id
         ORDER BY ks.created_at DESC`
      );
      return res.rows.map((r) => ({
        id: r.id,
        keywordId: r.keyword_id,
        basePhrase: r.base_phrase,
        suggestedPhrase: r.suggested_phrase,
        rationale: r.rationale,
        status: r.status,
        modelVersion: r.model_version,
        createdAt: r.created_at.toISOString(),
      }));
    }
    return this.keywordSuggestions;
  }

  async saveKeywordSuggestions(
    keywordId: string,
    suggestions: Array<{ phrase: string; rationale: string }>,
    modelVersion: string,
    autoApprove: boolean,
    actor: AuthUser
  ): Promise<KeywordSuggestionRecord[]> {
    const created: KeywordSuggestionRecord[] = [];
    const baseKeywords = await this.listKeywords();
    const baseKw = baseKeywords.find((k) => k.id === keywordId);
    if (!baseKw) return [];

    for (const s of suggestions) {
      const status: KeywordSuggestionRecord['status'] = autoApprove ? 'approved' : 'pending';
      if (this.pool) {
        const res = await this.pool.query<{ id: string; created_at: Date }>(
          `INSERT INTO keyword_suggestions (keyword_id, suggested_phrase, rationale, status, model_version)
           VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
          [keywordId, s.phrase, s.rationale, status, modelVersion]
        );
        created.push({
          id: res.rows[0].id,
          keywordId,
          basePhrase: baseKw.phrase,
          suggestedPhrase: s.phrase,
          rationale: s.rationale,
          status,
          modelVersion,
          createdAt: res.rows[0].created_at.toISOString(),
        });
      } else {
        const rec: KeywordSuggestionRecord = {
          id: crypto.randomUUID(),
          keywordId,
          basePhrase: baseKw.phrase,
          suggestedPhrase: s.phrase,
          rationale: s.rationale,
          status,
          modelVersion,
          createdAt: new Date().toISOString(),
        };
        this.keywordSuggestions.unshift(rec);
        created.push(rec);
      }

      if (autoApprove) {
        await this.createKeyword(
          {
            phrase: s.phrase,
            category: baseKw.category,
            language: baseKw.language,
            targetRegion: baseKw.targetRegion,
            platformCode: baseKw.platformCode,
            priority: Math.max(1, baseKw.priority - 1),
            approvalMode: 'manual',
            maxResults: baseKw.maxResults,
            active: true,
          },
          actor
        );
      }
    }
    return created;
  }

  async decideKeywordSuggestion(
    id: string,
    decision: 'approved' | 'rejected',
    actor: AuthUser
  ): Promise<KeywordSuggestionRecord | null> {
    const all = await this.listKeywordSuggestions();
    const found = all.find((s) => s.id === id);
    if (!found) return null;

    if (this.pool) {
      await this.pool.query(`UPDATE keyword_suggestions SET status = $2 WHERE id = $1`, [
        id,
        decision,
      ]);
    } else {
      found.status = decision;
    }

    if (decision === 'approved') {
      const kws = await this.listKeywords();
      const baseKw = kws.find((k) => k.id === found.keywordId);
      if (baseKw) {
        await this.createKeyword(
          {
            phrase: found.suggestedPhrase,
            category: baseKw.category,
            language: baseKw.language,
            targetRegion: baseKw.targetRegion,
            platformCode: baseKw.platformCode,
            priority: Math.max(1, baseKw.priority - 1),
            approvalMode: 'manual',
            maxResults: baseKw.maxResults,
            active: true,
          },
          actor
        );
      }
    }
    await this.addAuditLog(actor.id, actor.email, 'DECIDE_KEYWORD_SUGGESTION', 'keyword_suggestions', id, {
      decision,
    });
    return { ...found, status: decision };
  }

  // ==================== TARGET LOCATIONS ====================
  async listLocations(): Promise<TargetLocationRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        name: string;
        region_code: string;
        synonyms_json: string[];
        area_notes: string;
        active: boolean;
      }>(`SELECT * FROM target_locations ORDER BY name ASC`);
      return res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        regionCode: r.region_code,
        synonyms: Array.isArray(r.synonyms_json) ? r.synonyms_json : [],
        areaNotes: r.area_notes,
        active: r.active,
      }));
    }
    return this.locations;
  }

  async createLocation(
    input: Omit<TargetLocationRecord, 'id'>,
    actor: AuthUser
  ): Promise<TargetLocationRecord> {
    if (this.pool) {
      const res = await this.pool.query<{ id: string }>(
        `INSERT INTO target_locations (name, region_code, synonyms_json, area_notes, active)
         VALUES ($1, $2, $3::jsonb, $4, $5) RETURNING id`,
        [
          input.name.trim(),
          input.regionCode.trim().toUpperCase(),
          JSON.stringify(input.synonyms),
          input.areaNotes,
          input.active,
        ]
      );
      await this.addAuditLog(actor.id, actor.email, 'CREATE_LOCATION', 'target_locations', res.rows[0].id, {
        name: input.name,
      });
      return { id: res.rows[0].id, ...input };
    }
    const rec: TargetLocationRecord = { id: crypto.randomUUID(), ...input };
    this.locations.push(rec);
    await this.addAuditLog(actor.id, actor.email, 'CREATE_LOCATION', 'target_locations', rec.id, {
      name: rec.name,
    });
    return rec;
  }

  async updateLocation(
    id: string,
    patch: Partial<Omit<TargetLocationRecord, 'id'>>,
    actor: AuthUser
  ): Promise<TargetLocationRecord | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        name: string;
        region_code: string;
        synonyms_json: string[];
        area_notes: string;
        active: boolean;
      }>(
        `UPDATE target_locations
         SET name = COALESCE($2, name),
             region_code = COALESCE($3, region_code),
             synonyms_json = COALESCE($4::jsonb, synonyms_json),
             area_notes = COALESCE($5, area_notes),
             active = COALESCE($6, active),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          id,
          patch.name ?? null,
          patch.regionCode ?? null,
          patch.synonyms ? JSON.stringify(patch.synonyms) : null,
          patch.areaNotes ?? null,
          patch.active ?? null,
        ]
      );
      const r = res.rows[0];
      if (!r) return null;
      await this.addAuditLog(actor.id, actor.email, 'UPDATE_LOCATION', 'target_locations', id, patch);
      return {
        id: r.id,
        name: r.name,
        regionCode: r.region_code,
        synonyms: r.synonyms_json,
        areaNotes: r.area_notes,
        active: r.active,
      };
    }

    const found = this.locations.find((l) => l.id === id);
    if (!found) return null;
    Object.assign(found, patch);
    await this.addAuditLog(actor.id, actor.email, 'UPDATE_LOCATION', 'target_locations', id, patch);
    return found;
  }

  async deleteLocation(id: string, actor: AuthUser): Promise<boolean> {
    if (this.pool) {
      const res = await this.pool.query(`DELETE FROM target_locations WHERE id = $1`, [id]);
      if ((res.rowCount ?? 0) > 0) {
        await this.addAuditLog(actor.id, actor.email, 'DELETE_LOCATION', 'target_locations', id, {});
        return true;
      }
      return false;
    }
    const idx = this.locations.findIndex((l) => l.id === id);
    if (idx === -1) return false;
    this.locations.splice(idx, 1);
    await this.addAuditLog(actor.id, actor.email, 'DELETE_LOCATION', 'target_locations', id, {});
    return true;
  }

  // ==================== WORKERS, PAIRING & TASK QUEUE / LEASE ====================
  async createWorkerPairingCode(
    mode: 'local' | 'vps',
    actor: AuthUser
  ): Promise<{ pairingCode: string; expiresAt: string }> {
    const pairingCode = generatePairingCode();
    const codeHash = hashSecretToken(pairingCode);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    if (this.pool) {
      await this.pool.query(
        `INSERT INTO worker_pairings (code_hash, mode, expires_at, created_by)
         VALUES ($1, $2, $3, $4)`,
        [codeHash, mode, expiresAt, actor.id]
      );
    } else {
      this.pairings.push({
        codeHash,
        mode,
        expiresAt,
        usedAt: null,
        createdBy: actor.id,
      });
    }
    await this.addAuditLog(actor.id, actor.email, 'CREATE_PAIRING_CODE', 'workers', null, { mode });
    return { pairingCode, expiresAt };
  }

  async registerWorkerWithPairing(params: {
    pairingCode: string;
    deviceName: string;
    agentVersion: string;
    browserInfo: string;
  }): Promise<{ worker: WorkerRecord; deviceToken: string } | null> {
    const codeHash = hashSecretToken(params.pairingCode.trim().toUpperCase());
    const nowIso = new Date().toISOString();
    const deviceToken = generateOpaqueToken('wrk_');
    const deviceTokenHash = hashSecretToken(deviceToken);

    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const pairRes = await client.query<{ id: string; mode: 'local' | 'vps' }>(
          `UPDATE worker_pairings
           SET used_at = NOW()
           WHERE code_hash = $1 AND used_at IS NULL AND expires_at > NOW()
           RETURNING id, mode`,
          [codeHash]
        );
        const pair = pairRes.rows[0];
        if (!pair) {
          await client.query('ROLLBACK');
          return null;
        }
        const wrkRes = await client.query<{
          id: string;
          device_name: string;
          mode: 'local' | 'vps';
          status: WorkerRecord['status'];
          agent_version: string;
          browser_info: string;
          last_heartbeat_at: Date;
          revoked_at: Date | null;
        }>(
          `INSERT INTO workers (device_name, mode, status, device_token_hash, agent_version, browser_info)
           VALUES ($1, $2, 'online', $3, $4, $5)
           RETURNING id, device_name, mode, status, agent_version, browser_info, last_heartbeat_at, revoked_at`,
          [
            params.deviceName.trim(),
            pair.mode,
            deviceTokenHash,
            params.agentVersion,
            params.browserInfo,
          ]
        );
        await client.query('COMMIT');
        const w = wrkRes.rows[0];
        return {
          worker: {
            id: w.id,
            deviceName: w.device_name,
            mode: w.mode,
            status: w.status,
            agentVersion: w.agent_version,
            browserInfo: w.browser_info,
            lastHeartbeatAt: w.last_heartbeat_at.toISOString(),
            revokedAt: w.revoked_at ? w.revoked_at.toISOString() : null,
          },
          deviceToken,
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    const pair = this.pairings.find(
      (p) => p.codeHash === codeHash && !p.usedAt && new Date(p.expiresAt).getTime() > Date.now()
    );
    if (!pair) return null;
    pair.usedAt = nowIso;

    const stored: StoredWorker = {
      id: crypto.randomUUID(),
      deviceName: params.deviceName.trim(),
      mode: pair.mode,
      status: 'online',
      agentVersion: params.agentVersion,
      browserInfo: params.browserInfo,
      lastHeartbeatAt: nowIso,
      revokedAt: null,
      deviceTokenHash,
    };
    this.workers.unshift(stored);
    const { deviceTokenHash: _h, ...pub } = stored;
    return { worker: pub, deviceToken };
  }

  async authenticateWorkerToken(deviceToken: string): Promise<WorkerRecord | null> {
    const hash = hashSecretToken(deviceToken.trim());
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        device_name: string;
        mode: 'local' | 'vps';
        status: WorkerRecord['status'];
        agent_version: string;
        browser_info: string;
        last_heartbeat_at: Date;
        revoked_at: Date | null;
      }>(
        `SELECT id, device_name, mode, status, agent_version, browser_info, last_heartbeat_at, revoked_at
         FROM workers WHERE device_token_hash = $1 AND revoked_at IS NULL`,
        [hash]
      );
      const w = res.rows[0];
      if (!w) return null;
      return {
        id: w.id,
        deviceName: w.device_name,
        mode: w.mode,
        status: w.status,
        agentVersion: w.agent_version,
        browserInfo: w.browser_info,
        lastHeartbeatAt: w.last_heartbeat_at.toISOString(),
        revokedAt: null,
      };
    }
    const found = this.workers.find((w) => w.deviceTokenHash === hash && !w.revokedAt);
    if (!found) return null;
    const { deviceTokenHash: _h, ...pub } = found;
    return pub;
  }

  async listWorkers(): Promise<WorkerRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        device_name: string;
        mode: 'local' | 'vps';
        status: WorkerRecord['status'];
        agent_version: string;
        browser_info: string;
        last_heartbeat_at: Date;
        revoked_at: Date | null;
      }>(
        `SELECT id, device_name, mode, status, agent_version, browser_info, last_heartbeat_at, revoked_at
         FROM workers ORDER BY last_heartbeat_at DESC`
      );
      return res.rows.map((w) => ({
        id: w.id,
        deviceName: w.device_name,
        mode: w.mode,
        status:
          !w.revoked_at && Date.now() - w.last_heartbeat_at.getTime() > 90000 && w.status !== 'offline'
            ? 'offline'
            : w.status,
        agentVersion: w.agent_version,
        browserInfo: w.browser_info,
        lastHeartbeatAt: w.last_heartbeat_at.toISOString(),
        revokedAt: w.revoked_at ? w.revoked_at.toISOString() : null,
      }));
    }
    return this.workers.map(({ deviceTokenHash: _h, ...w }) => w);
  }

  async heartbeatWorker(workerId: string, status: 'online' | 'busy' | 'paused'): Promise<void> {
    if (this.pool) {
      await this.pool.query(
        `UPDATE workers SET status = $2, last_heartbeat_at = NOW() WHERE id = $1 AND revoked_at IS NULL`,
        [workerId, status]
      );
      return;
    }
    const found = this.workers.find((w) => w.id === workerId && !w.revokedAt);
    if (found) {
      found.status = status;
      found.lastHeartbeatAt = new Date().toISOString();
    }
  }

  async revokeWorker(workerId: string, actor: AuthUser): Promise<boolean> {
    if (this.pool) {
      const res = await this.pool.query(
        `UPDATE workers SET status = 'revoked', revoked_at = NOW() WHERE id = $1`,
        [workerId]
      );
      await this.pool.query(
        `UPDATE bot_tasks
         SET status = 'interrupted', lease_owner = NULL, lease_expires_at = NULL, updated_at = NOW()
         WHERE lease_owner = $1 AND status IN ('leased', 'running')`,
        [workerId]
      );
      await this.addAuditLog(actor.id, actor.email, 'REVOKE_WORKER', 'workers', workerId, {});
      return (res.rowCount ?? 0) > 0;
    }
    const found = this.workers.find((w) => w.id === workerId);
    if (!found) return false;
    found.status = 'revoked';
    found.revokedAt = new Date().toISOString();
    for (const t of this.tasks) {
      if (t.leaseOwner === workerId && (t.status === 'leased' || t.status === 'running')) {
        t.status = 'interrupted';
        t.leaseOwner = null;
        t.leaseExpiresAt = null;
      }
    }
    await this.addAuditLog(actor.id, actor.email, 'REVOKE_WORKER', 'workers', workerId, {});
    return true;
  }

  async createTask(params: {
    taskType: string;
    platformCode: string;
    payload: Record<string, unknown>;
    maxRetries?: number;
  }): Promise<BotTaskRecord> {
    const correlationId = `corr_${crypto.randomBytes(6).toString('hex')}`;
    const maxRetries = params.maxRetries ?? 3;
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        correlation_id: string;
        task_type: string;
        platform_code: string;
        payload_json: Record<string, unknown>;
        checkpoint_json: Record<string, unknown>;
        status: BotTaskRecord['status'];
        lease_owner: string | null;
        lease_expires_at: Date | null;
        retry_count: number;
        max_retries: number;
        error_code: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `INSERT INTO bot_tasks (correlation_id, task_type, platform_code, payload_json, max_retries)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         RETURNING *`,
        [correlationId, params.taskType, params.platformCode, JSON.stringify(params.payload), maxRetries]
      );
      const r = res.rows[0];
      return {
        id: r.id,
        correlationId: r.correlation_id,
        taskType: r.task_type,
        platformCode: r.platform_code,
        payload: r.payload_json,
        checkpoint: r.checkpoint_json,
        status: r.status,
        leaseOwner: r.lease_owner,
        leaseExpiresAt: r.lease_expires_at ? r.lease_expires_at.toISOString() : null,
        retryCount: r.retry_count,
        maxRetries: r.max_retries,
        errorCode: r.error_code,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };
    }

    const now = new Date().toISOString();
    const rec: BotTaskRecord = {
      id: crypto.randomUUID(),
      correlationId,
      taskType: params.taskType,
      platformCode: params.platformCode,
      payload: params.payload,
      checkpoint: {},
      status: 'queued',
      leaseOwner: null,
      leaseExpiresAt: null,
      retryCount: 0,
      maxRetries,
      errorCode: null,
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.unshift(rec);
    return rec;
  }

  async reconcileExpiredLeases(): Promise<number> {
    if (this.pool) {
      const res = await this.pool.query<{ id: string; status: string }>(
        `UPDATE bot_tasks
         SET status = CASE WHEN retry_count + 1 >= max_retries THEN 'failed' ELSE 'queued' END,
             retry_count = retry_count + 1,
             lease_owner = NULL,
             lease_expires_at = NULL,
             error_code = 'LEASE_EXPIRED',
             updated_at = NOW()
         WHERE status IN ('leased', 'running') AND lease_expires_at < NOW()
         RETURNING id, status`
      );
      for (const r of res.rows) {
        await this.pool.query(
          `INSERT INTO task_events (task_id, event_type, message) VALUES ($1, $2, $3)`,
          [
            r.id,
            r.status === 'failed' ? 'LEASE_EXPIRED_MAX_RETRY' : 'LEASE_EXPIRED_REQUEUED',
            r.status === 'failed'
              ? 'Lease habis dan mencapai batas retry maksimal.'
              : 'Lease habis; task dikembalikan ke antrean.',
          ]
        );
      }
      return res.rowCount ?? 0;
    }
    const nowMs = Date.now();
    let count = 0;
    for (const t of this.tasks) {
      if (
        (t.status === 'leased' || t.status === 'running') &&
        t.leaseExpiresAt &&
        new Date(t.leaseExpiresAt).getTime() < nowMs
      ) {
        t.retryCount += 1;
        t.status = t.retryCount >= t.maxRetries ? 'failed' : 'queued';
        t.leaseOwner = null;
        t.leaseExpiresAt = null;
        t.errorCode = 'LEASE_EXPIRED';
        t.updatedAt = new Date().toISOString();
        this.taskEvents.unshift({
          id: crypto.randomUUID(),
          taskId: t.id,
          correlationId: t.correlationId,
          eventType: t.status === 'failed' ? 'LEASE_EXPIRED_MAX_RETRY' : 'LEASE_EXPIRED_REQUEUED',
          message:
            t.status === 'failed'
              ? 'Lease habis dan mencapai batas retry maksimal.'
              : 'Lease habis; task dikembalikan ke antrean.',
          createdAt: t.updatedAt,
        });
        count += 1;
      }
    }
    return count;
  }

  async leaseNextTask(workerId: string, leaseSeconds = 120): Promise<BotTaskRecord | null> {
    const cfg = await this.getSettings();
    if (cfg.botState !== 'running') return null;

    await this.reconcileExpiredLeases();

    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        // Pastikan hanya 1 worker aktif atau worker sesuai mode yang mengambil task
        const wrk = await client.query<{ mode: 'local' | 'vps'; revoked_at: Date | null }>(
          `SELECT mode, revoked_at FROM workers WHERE id = $1`,
          [workerId]
        );
        if (!wrk.rows[0] || wrk.rows[0].revoked_at || wrk.rows[0].mode !== cfg.activeWorkerMode) {
          await client.query('ROLLBACK');
          return null;
        }
        const res = await client.query<{
          id: string;
          correlation_id: string;
          task_type: string;
          platform_code: string;
          payload_json: Record<string, unknown>;
          checkpoint_json: Record<string, unknown>;
          status: BotTaskRecord['status'];
          lease_owner: string | null;
          lease_expires_at: Date | null;
          retry_count: number;
          max_retries: number;
          error_code: string | null;
          created_at: Date;
          updated_at: Date;
        }>(
          `WITH next_task AS (
             SELECT id FROM bot_tasks
             WHERE status = 'queued'
             ORDER BY created_at ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1
           )
           UPDATE bot_tasks bt
           SET status = 'leased',
               lease_owner = $1,
               lease_expires_at = NOW() + ($2 || ' seconds')::interval,
               updated_at = NOW()
           FROM next_task
           WHERE bt.id = next_task.id
           RETURNING bt.*`,
          [workerId, String(leaseSeconds)]
        );
        await client.query('COMMIT');
        const r = res.rows[0];
        if (!r) return null;
        return {
          id: r.id,
          correlationId: r.correlation_id,
          taskType: r.task_type,
          platformCode: r.platform_code,
          payload: r.payload_json,
          checkpoint: r.checkpoint_json,
          status: r.status,
          leaseOwner: r.lease_owner,
          leaseExpiresAt: r.lease_expires_at ? r.lease_expires_at.toISOString() : null,
          retryCount: r.retry_count,
          maxRetries: r.max_retries,
          errorCode: r.error_code,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    const worker = this.workers.find((w) => w.id === workerId && !w.revokedAt);
    if (!worker || worker.mode !== cfg.activeWorkerMode) return null;

    // Atomic in-memory pick: pertama kali mencari task 'queued' yang belum di-lease
    const next = this.tasks.find((t) => t.status === 'queued' && !t.leaseOwner);
    if (!next) return null;
    next.status = 'leased';
    next.leaseOwner = workerId;
    next.leaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    next.updatedAt = new Date().toISOString();
    return { ...next };
  }

  async saveTaskCheckpoint(
    taskId: string,
    workerId: string,
    checkpoint: Record<string, unknown>
  ): Promise<BotTaskRecord | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        correlation_id: string;
        task_type: string;
        platform_code: string;
        payload_json: Record<string, unknown>;
        checkpoint_json: Record<string, unknown>;
        status: BotTaskRecord['status'];
        lease_owner: string | null;
        lease_expires_at: Date | null;
        retry_count: number;
        max_retries: number;
        error_code: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `UPDATE bot_tasks
         SET status = 'running',
             checkpoint_json = $3::jsonb,
             lease_expires_at = NOW() + interval '120 seconds',
             updated_at = NOW()
         WHERE id = $1 AND lease_owner = $2 AND status IN ('leased', 'running', 'paused')
         RETURNING *`,
        [taskId, workerId, JSON.stringify(checkpoint)]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: r.id,
        correlationId: r.correlation_id,
        taskType: r.task_type,
        platformCode: r.platform_code,
        payload: r.payload_json,
        checkpoint: r.checkpoint_json,
        status: r.status,
        leaseOwner: r.lease_owner,
        leaseExpiresAt: r.lease_expires_at ? r.lease_expires_at.toISOString() : null,
        retryCount: r.retry_count,
        maxRetries: r.max_retries,
        errorCode: r.error_code,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };
    }

    const found = this.tasks.find(
      (t) =>
        t.id === taskId &&
        t.leaseOwner === workerId &&
        (t.status === 'leased' || t.status === 'running' || t.status === 'paused')
    );
    if (!found) return null;
    found.status = 'running';
    found.checkpoint = { ...found.checkpoint, ...checkpoint };
    found.leaseExpiresAt = new Date(Date.now() + 120 * 1000).toISOString();
    found.updatedAt = new Date().toISOString();
    return { ...found };
  }

  async completeTask(
    taskId: string,
    workerId: string,
    outcome: {
      status: 'completed' | 'failed';
      errorCode?: string;
      message?: string;
      retryable?: boolean;
    }
  ): Promise<BotTaskRecord | null> {
    if (this.pool) {
      const shouldRetrySql = Boolean(outcome.retryable && outcome.status === 'failed');
      const res = await this.pool.query<{
        id: string;
        correlation_id: string;
        task_type: string;
        platform_code: string;
        payload_json: Record<string, unknown>;
        checkpoint_json: Record<string, unknown>;
        status: BotTaskRecord['status'];
        lease_owner: string | null;
        lease_expires_at: Date | null;
        retry_count: number;
        max_retries: number;
        error_code: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `UPDATE bot_tasks
         SET status = CASE
               WHEN $5::boolean AND retry_count + 1 < max_retries THEN 'queued'
               ELSE $3
             END,
             retry_count = CASE
               WHEN $5::boolean THEN retry_count + 1
               ELSE retry_count
             END,
             error_code = $4,
             lease_owner = NULL,
             lease_expires_at = NULL,
             updated_at = NOW()
         WHERE id = $1 AND lease_owner = $2
         RETURNING *`,
        [taskId, workerId, outcome.status, outcome.errorCode ?? null, shouldRetrySql]
      );
      const r = res.rows[0];
      if (!r) return null;
      await this.pool.query(
        `INSERT INTO task_events (task_id, event_type, message) VALUES ($1, $2, $3)`,
        [taskId, r.status.toUpperCase(), outcome.message ?? r.status]
      );
      return {
        id: r.id,
        correlationId: r.correlation_id,
        taskType: r.task_type,
        platformCode: r.platform_code,
        payload: r.payload_json,
        checkpoint: r.checkpoint_json,
        status: r.status,
        leaseOwner: null,
        leaseExpiresAt: null,
        retryCount: r.retry_count,
        maxRetries: r.max_retries,
        errorCode: r.error_code,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      };
    }

    const found = this.tasks.find((t) => t.id === taskId && t.leaseOwner === workerId);
    if (!found) return null;
    if (outcome.status === 'failed' && outcome.retryable) {
      found.retryCount += 1;
      found.status = found.retryCount < found.maxRetries ? 'queued' : 'failed';
    } else {
      found.status = outcome.status;
    }
    found.errorCode = outcome.errorCode ?? null;
    found.leaseOwner = null;
    found.leaseExpiresAt = null;
    found.updatedAt = new Date().toISOString();
    this.taskEvents.unshift({
      id: crypto.randomUUID(),
      taskId: found.id,
      correlationId: found.correlationId,
      eventType: found.status.toUpperCase(),
      message: outcome.message ?? found.status,
      createdAt: found.updatedAt,
    });
    if (this.taskEvents.length > 200) this.taskEvents.pop();
    return { ...found };
  }

  async listTaskEvents(limit = 40): Promise<TaskEventRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        task_id: string;
        correlation_id: string | null;
        event_type: string;
        message: string;
        created_at: Date;
      }>(
        `SELECT te.id, te.task_id, bt.correlation_id, te.event_type, te.message, te.created_at
         FROM task_events te
         LEFT JOIN bot_tasks bt ON bt.id = te.task_id
         ORDER BY te.created_at DESC
         LIMIT $1`,
        [safeLimit]
      );
      return res.rows.map((r) => ({
        id: r.id,
        taskId: r.task_id,
        correlationId: r.correlation_id ?? undefined,
        eventType: r.event_type,
        message: r.message,
        createdAt: r.created_at.toISOString(),
      }));
    }
    return this.taskEvents.slice(0, safeLimit);
  }

  async listTasks(): Promise<BotTaskRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        correlation_id: string;
        task_type: string;
        platform_code: string;
        payload_json: Record<string, unknown>;
        checkpoint_json: Record<string, unknown>;
        status: BotTaskRecord['status'];
        lease_owner: string | null;
        lease_expires_at: Date | null;
        retry_count: number;
        max_retries: number;
        error_code: string | null;
        created_at: Date;
        updated_at: Date;
      }>(`SELECT * FROM bot_tasks ORDER BY created_at DESC LIMIT 100`);
      return res.rows.map((r) => ({
        id: r.id,
        correlationId: r.correlation_id,
        taskType: r.task_type,
        platformCode: r.platform_code,
        payload: r.payload_json,
        checkpoint: r.checkpoint_json,
        status: r.status,
        leaseOwner: r.lease_owner,
        leaseExpiresAt: r.lease_expires_at ? r.lease_expires_at.toISOString() : null,
        retryCount: r.retry_count,
        maxRetries: r.max_retries,
        errorCode: r.error_code,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      }));
    }
    return this.tasks.slice(0, 100);
  }

  async controlBot(
    action: 'START' | 'PAUSE' | 'RESUME' | 'STOP' | 'EMERGENCY_STOP',
    actor: AuthUser
  ): Promise<{ botState: BotRunState; affectedTasks: number }> {
    const cfg = await this.getSettings();
    let affectedTasks = 0;

    if (action === 'START') {
      const platforms = (await this.listPlatforms()).filter(
        (p) => p.enabled && p.supportStatus === 'AVAILABLE'
      );
      const allowedPlatformCodes = new Set(platforms.map((p) => p.code));
      const keywords = (await this.listKeywords()).filter(
        (k) => k.active && allowedPlatformCodes.has(k.platformCode)
      );
      if (platforms.length === 0) {
        throw new Error(
          'Tidak ada platform AVAILABLE yang diaktifkan (mis. YouTube). Aktifkan platform yang tervalidasi di menu Platform.'
        );
      }
      if (keywords.length === 0) {
        throw new Error(
          'Tidak ada kata kunci aktif untuk platform AVAILABLE (YouTube). Tambahkan atau aktifkan kata kunci terlebih dahulu.'
        );
      }

      const existing = await this.listTasks();
      const hasQueued = existing.some((t) => t.status === 'queued' || t.status === 'paused');
      if (!hasQueued) {
        for (const kw of keywords.slice(0, 5)) {
          await this.createTask({
            taskType: 'keyword_search',
            platformCode: kw.platformCode,
            payload: {
              keywordId: kw.id,
              phrase: kw.phrase,
              region: kw.targetRegion,
              maxResults: kw.maxResults,
              windowDays: cfg.commentWindowDays,
              maxCommentsPerVideo: cfg.maxCommentsPerVideo,
            },
          });
          affectedTasks += 1;
        }
      }
      cfg.botState = 'running';
    } else if (action === 'PAUSE') {
      cfg.botState = 'paused';
      if (this.pool) {
        const res = await this.pool.query(
          `UPDATE bot_tasks SET status = 'paused', updated_at = NOW() WHERE status IN ('queued', 'leased', 'running')`
        );
        affectedTasks = res.rowCount ?? 0;
      } else {
        for (const t of this.tasks) {
          if (t.status === 'queued' || t.status === 'leased' || t.status === 'running') {
            t.status = 'paused';
            t.updatedAt = new Date().toISOString();
            affectedTasks += 1;
          }
        }
      }
    } else if (action === 'RESUME') {
      cfg.botState = 'running';
      if (this.pool) {
        const res = await this.pool.query(
          `UPDATE bot_tasks SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, updated_at = NOW()
           WHERE status IN ('paused', 'interrupted')`
        );
        affectedTasks = res.rowCount ?? 0;
      } else {
        for (const t of this.tasks) {
          if (t.status === 'paused' || t.status === 'interrupted') {
            t.status = 'queued';
            t.leaseOwner = null;
            t.leaseExpiresAt = null;
            t.updatedAt = new Date().toISOString();
            affectedTasks += 1;
          }
        }
      }
    } else if (action === 'STOP') {
      cfg.botState = 'stopped';
      if (this.pool) {
        const res = await this.pool.query(
          `UPDATE bot_tasks SET status = 'stopped', lease_owner = NULL, lease_expires_at = NULL, updated_at = NOW()
           WHERE status IN ('queued', 'paused')`
        );
        affectedTasks = res.rowCount ?? 0;
      } else {
        for (const t of this.tasks) {
          if (t.status === 'queued' || t.status === 'paused') {
            t.status = 'stopped';
            t.leaseOwner = null;
            t.leaseExpiresAt = null;
            t.updatedAt = new Date().toISOString();
            affectedTasks += 1;
          }
        }
      }
    } else if (action === 'EMERGENCY_STOP') {
      cfg.botState = 'emergency_stopped';
      if (this.pool) {
        const res = await this.pool.query(
          `UPDATE bot_tasks SET status = 'interrupted', lease_owner = NULL, lease_expires_at = NULL, error_code = 'EMERGENCY_STOP', updated_at = NOW()
           WHERE status IN ('queued', 'leased', 'running', 'paused')`
        );
        affectedTasks = res.rowCount ?? 0;
      } else {
        for (const t of this.tasks) {
          if (['queued', 'leased', 'running', 'paused'].includes(t.status)) {
            t.status = 'interrupted';
            t.leaseOwner = null;
            t.leaseExpiresAt = null;
            t.errorCode = 'EMERGENCY_STOP';
            t.updatedAt = new Date().toISOString();
            affectedTasks += 1;
          }
        }
      }
    }

    await this.updateSettings({ botState: cfg.botState }, actor);
    await this.addAuditLog(actor.id, actor.email, `BOT_${action}`, 'bot_control', null, {
      affectedTasks,
    });
    return { botState: cfg.botState, affectedTasks };
  }

  // ==================== INGESTION, LEADS & DEDUPLICATION ====================
  async upsertAnalyzedCapture(params: {
    platformCode: string;
    content: {
      externalId: string;
      url: string;
      title: string;
      caption: string;
      publishedAt: string | null;
      relevanceStatus: ContentRecord['relevanceStatus'];
      relevanceReason: string;
    };
    comment: {
      externalId: string;
      authorExternalId: string;
      authorDisplayName: string | null;
      authorProfileUrl: string | null;
      text: string;
      publishedAt: string | null;
      timestampStatus: 'verified' | 'timestamp_unknown';
      captureStatus: CommentRecord['captureStatus'];
    };
    analysis: CommentAnalysisResult;
    explicitRegion: string | null;
    isDemo?: boolean;
  }): Promise<{ leadProfileId: string; commentId: string }> {
    const isDemo = Boolean(params.isDemo);
    const nowIso = new Date().toISOString();

    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const platRes = await client.query<{ id: string; display_name: string }>(
          `SELECT id, display_name FROM platforms WHERE code = $1`,
          [params.platformCode]
        );
        const plat = platRes.rows[0];
        if (!plat) throw new Error(`Platform ${params.platformCode} tidak ditemukan`);

        const cntRes = await client.query<{ id: string; is_demo: boolean }>(
          `INSERT INTO contents (platform_id, external_id, url, title, caption, published_at, relevance_status, relevance_reason, is_demo, last_seen_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
           ON CONFLICT (platform_id, external_id) DO UPDATE SET
             title = EXCLUDED.title,
             relevance_status = EXCLUDED.relevance_status,
             is_demo = CASE WHEN contents.is_demo AND NOT EXCLUDED.is_demo THEN FALSE ELSE contents.is_demo END,
             last_seen_at = NOW()
           RETURNING id, is_demo`,
          [
            plat.id,
            params.content.externalId,
            params.content.url,
            params.content.title,
            params.content.caption,
            params.content.publishedAt,
            params.content.relevanceStatus,
            params.content.relevanceReason,
            isDemo,
          ]
        );
        const contentId = cntRes.rows[0].id;

        const saRes = await client.query<{ id: string }>(
          `INSERT INTO social_accounts (platform_id, external_id, display_name, profile_url, is_demo)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (platform_id, external_id) DO UPDATE SET
             display_name = COALESCE(EXCLUDED.display_name, social_accounts.display_name),
             profile_url = COALESCE(EXCLUDED.profile_url, social_accounts.profile_url)
           RETURNING id`,
          [
            plat.id,
            params.comment.authorExternalId,
            params.comment.authorDisplayName,
            params.comment.authorProfileUrl,
            isDemo,
          ]
        );
        const socialAccountId = saRes.rows[0].id;

        // Deduplikasi ketat: hanya gabungkan jika social_account_id sama sudah terpetakan ke lead_profile_id dengan flag is_demo yang sama
        const mapRes = await client.query<{ lead_profile_id: string }>(
          `SELECT li.lead_profile_id
           FROM lead_identities li
           JOIN lead_profiles lp ON lp.id = li.lead_profile_id
           WHERE li.social_account_id = $1 AND lp.is_demo = $2
           LIMIT 1`,
          [socialAccountId, isDemo]
        );
        let leadProfileId = mapRes.rows[0]?.lead_profile_id;
        if (!leadProfileId) {
          const lpRes = await client.query<{ id: string }>(
            `INSERT INTO lead_profiles (display_label, lifecycle_status, explicit_region, is_demo)
             VALUES ($1, 'Baru', $2, $3) RETURNING id`,
            [
              params.comment.authorDisplayName || `Akun ${plat.display_name}`,
              params.explicitRegion,
              isDemo,
            ]
          );
          leadProfileId = lpRes.rows[0].id;
          await client.query(
            `INSERT INTO lead_identities (lead_profile_id, social_account_id, match_method, confidence)
             VALUES ($1, $2, 'same_platform_account', 1.000)
             ON CONFLICT (lead_profile_id, social_account_id) DO NOTHING`,
            [leadProfileId, socialAccountId]
          );
        } else {
          await client.query(
            `UPDATE lead_profiles
             SET last_seen_at = NOW(),
                 explicit_region = COALESCE(explicit_region, $2)
             WHERE id = $1`,
            [leadProfileId, params.explicitRegion]
          );
        }

        const cmtRes = await client.query<{ id: string }>(
          `INSERT INTO comments (platform_id, external_id, content_id, social_account_id, lead_profile_id, text, published_at, timestamp_status, capture_status, is_demo)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (platform_id, external_id) DO UPDATE SET
             text = EXCLUDED.text,
             capture_status = EXCLUDED.capture_status
           RETURNING id`,
          [
            plat.id,
            params.comment.externalId,
            contentId,
            socialAccountId,
            leadProfileId,
            params.comment.text,
            params.comment.publishedAt,
            params.comment.timestampStatus,
            params.comment.captureStatus,
            isDemo,
          ]
        );
        const commentId = cmtRes.rows[0].id;

        await client.query(
          `INSERT INTO analyses (comment_id, intent, component_scores_json, total_score, is_green_threshold, confidence, location_evidence, rationale, needs_human_review, model_version, prompt_version, scoring_version)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            commentId,
            params.analysis.intentCategory,
            JSON.stringify({
              content: params.analysis.contentScore,
              location: params.analysis.locationScore,
              recency: params.analysis.recencyScore,
            }),
            params.analysis.totalScore,
            params.analysis.isGreenThreshold,
            params.analysis.confidence,
            params.analysis.locationEvidence,
            params.analysis.reason,
            params.analysis.needsHumanReview,
            params.analysis.modelVersion,
            params.analysis.promptVersion,
            params.analysis.scoringVersion,
          ]
        );

        await client.query(
          `INSERT INTO lead_scores (lead_profile_id, score, threshold, scoring_version)
           VALUES ($1, $2, $3, $4)`,
          [
            leadProfileId,
            params.analysis.totalScore,
            this.settings.greenThreshold,
            params.analysis.scoringVersion,
          ]
        );

        if (params.analysis.isGreenThreshold && this.settings.notificationPrefs.notifyOnGreenLead) {
          await client.query(
            `INSERT INTO notifications (channel, title, body, metadata_json)
             VALUES ('dashboard', $1, $2, $3::jsonb)`,
            [
              `Prospek Potensial (Skor ${params.analysis.totalScore})`,
              `${params.comment.authorDisplayName || 'Akun publik'}: "${params.comment.text.slice(0, 120)}"`,
              JSON.stringify({ leadProfileId, score: params.analysis.totalScore }),
            ]
          );
        }

        await client.query('COMMIT');
        return { leadProfileId, commentId };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    // In-memory mode
    const plat = this.platforms.find((p) => p.code === params.platformCode);
    if (!plat) throw new Error(`Platform ${params.platformCode} tidak ditemukan`);

    let content = this.contents.find(
      (c) => c.platformCode === params.platformCode && c.externalId === params.content.externalId
    );
    if (!content) {
      content = {
        id: crypto.randomUUID(),
        platformCode: params.platformCode,
        platformName: plat.displayName,
        externalId: params.content.externalId,
        url: params.content.url,
        title: params.content.title,
        caption: params.content.caption,
        publishedAt: params.content.publishedAt,
        relevanceStatus: params.content.relevanceStatus,
        relevanceReason: params.content.relevanceReason,
        isDemo,
        lastSeenAt: nowIso,
      };
      this.contents.unshift(content);
    }

    let sa = this.socialAccounts.find(
      (s) => s.platformCode === params.platformCode && s.externalId === params.comment.authorExternalId
    );
    if (!sa) {
      sa = {
        id: crypto.randomUUID(),
        platformCode: params.platformCode,
        externalId: params.comment.authorExternalId,
        displayName: params.comment.authorDisplayName,
        profileUrl: params.comment.authorProfileUrl,
      };
      this.socialAccounts.push(sa);
    }

    // Deduplikasi ketat: hanya berdasarkan socialAccountId exact match & flag isDemo yang sama
    let identity = this.leadIdentities.find((li) => {
      if (li.socialAccountId !== sa!.id) return false;
      const lpMatch = this.leadProfiles.find((l) => l.id === li.leadProfileId);
      return Boolean(lpMatch && lpMatch.isDemo === isDemo);
    });
    let leadProfileId = identity?.leadProfileId;
    if (!leadProfileId) {
      leadProfileId = crypto.randomUUID();
      this.leadProfiles.unshift({
        id: leadProfileId,
        displayLabel: params.comment.authorDisplayName || `Akun ${plat.displayName}`,
        platformCode: params.platformCode,
        platformName: plat.displayName,
        profileUrl: params.comment.authorProfileUrl,
        lifecycleStatus: 'Baru',
        explicitRegion: params.explicitRegion,
        adminNotes: '',
        isDemo,
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      });
      this.leadIdentities.push({
        leadProfileId,
        socialAccountId: sa.id,
        matchMethod: 'same_platform_account',
        confidence: 1,
        reviewedBy: null,
      });
    } else {
      const lp = this.leadProfiles.find((l) => l.id === leadProfileId);
      if (lp) {
        lp.lastSeenAt = nowIso;
        if (!lp.explicitRegion && params.explicitRegion) lp.explicitRegion = params.explicitRegion;
      }
    }

    let comment = this.comments.find(
      (c) => c.platformCode === params.platformCode && c.externalId === params.comment.externalId
    );
    if (!comment) {
      comment = {
        id: crypto.randomUUID(),
        platformCode: params.platformCode,
        externalId: params.comment.externalId,
        contentId: content.id,
        contentTitle: content.title,
        contentUrl: content.url,
        socialAccountId: sa.id,
        accountDisplayName: params.comment.authorDisplayName,
        accountProfileUrl: params.comment.authorProfileUrl,
        leadProfileId,
        text: params.comment.text,
        publishedAt: params.comment.publishedAt,
        timestampStatus: params.comment.timestampStatus,
        capturedAt: nowIso,
        captureStatus: params.comment.captureStatus,
        isDemo,
        analysis: params.analysis,
      };
      this.comments.unshift(comment);
    } else {
      comment.analysis = params.analysis;
    }

    if (params.analysis.isGreenThreshold && this.settings.notificationPrefs.notifyOnGreenLead) {
      this.notifications.unshift({
        id: crypto.randomUUID(),
        channel: 'dashboard',
        title: `Prospek Potensial (Skor ${params.analysis.totalScore})`,
        body: `${params.comment.authorDisplayName || 'Akun publik'}: "${params.comment.text.slice(0, 120)}"`,
        status: 'unread',
        createdAt: nowIso,
      });
    }

    return { leadProfileId, commentId: comment.id };
  }

  async listLeads(options?: { limit?: number; offset?: number }): Promise<LeadProfileRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.round(options?.limit ?? 200)));
    const offset = Math.max(0, Math.round(options?.offset ?? 0));

    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        display_label: string;
        lifecycle_status: LeadLifecycleStatus;
        explicit_region: string | null;
        admin_notes: string;
        is_demo: boolean;
        first_seen_at: Date;
        last_seen_at: Date;
        platform_code: string | null;
        platform_name: string | null;
        profile_url: string | null;
        latest_comment_text: string | null;
        latest_comment_at: Date | null;
        latest_content_title: string | null;
        latest_content_url: string | null;
        latest_score: number | null;
        is_green_threshold: boolean | null;
        confidence: number | null;
        comment_count: string;
        identities_count: string;
      }>(
        `
        SELECT
          lp.*,
          latest.platform_code,
          latest.platform_name,
          latest.profile_url,
          latest.text AS latest_comment_text,
          latest.published_at AS latest_comment_at,
          latest.content_title AS latest_content_title,
          latest.content_url AS latest_content_url,
          best.total_score AS latest_score,
          best.is_green_threshold,
          best.confidence,
          (SELECT COUNT(*)::text FROM comments c2 WHERE c2.lead_profile_id = lp.id) AS comment_count,
          (SELECT COUNT(*)::text FROM lead_identities li WHERE li.lead_profile_id = lp.id) AS identities_count
        FROM lead_profiles lp
        LEFT JOIN LATERAL (
          SELECT
            p.code AS platform_code,
            p.display_name AS platform_name,
            sa.profile_url,
            c.text,
            c.published_at,
            cnt.title AS content_title,
            cnt.url AS content_url
          FROM comments c
          JOIN platforms p ON p.id = c.platform_id
          LEFT JOIN social_accounts sa ON sa.id = c.social_account_id
          JOIN contents cnt ON cnt.id = c.content_id
          WHERE c.lead_profile_id = lp.id
          ORDER BY COALESCE(c.published_at, c.captured_at) DESC
          LIMIT 1
        ) latest ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            a.total_score,
            a.is_green_threshold,
            a.confidence
          FROM comments c
          JOIN analyses a ON a.comment_id = c.id
          WHERE c.lead_profile_id = lp.id
          ORDER BY a.total_score DESC NULLS LAST, a.created_at DESC
          LIMIT 1
        ) best ON TRUE
        ORDER BY COALESCE(best.total_score, -1) DESC, lp.last_seen_at DESC
        LIMIT $1 OFFSET $2
      `,
        [limit, offset]
      );

      return res.rows.map((r) => ({
        id: r.id,
        displayLabel: r.display_label,
        platformCode: r.platform_code ?? 'youtube',
        platformName: r.platform_name ?? 'YouTube',
        profileUrl: r.profile_url,
        lifecycleStatus: r.lifecycle_status,
        explicitRegion: r.explicit_region,
        adminNotes: r.admin_notes,
        latestCommentText: r.latest_comment_text ?? '',
        latestCommentAt: r.latest_comment_at ? r.latest_comment_at.toISOString() : null,
        latestContentTitle: r.latest_content_title ?? '',
        latestContentUrl: r.latest_content_url ?? '',
        latestScore: r.latest_score,
        isGreenThreshold: Boolean(r.is_green_threshold),
        scoreLabel: getScoreLabel(r.latest_score),
        confidence: Number(r.confidence ?? 0),
        commentCount: Number(r.comment_count ?? '0'),
        linkedIdentitiesCount: Number(r.identities_count ?? '1'),
        isDemo: r.is_demo,
        firstSeenAt: r.first_seen_at.toISOString(),
        lastSeenAt: r.last_seen_at.toISOString(),
      }));
    }

    return this.leadProfiles
      .map((lp) => {
        const lpComments = this.comments
          .filter((c) => c.leadProfileId === lp.id)
          .sort((a, b) => {
            const ta = new Date(a.publishedAt || a.capturedAt).getTime();
            const tb = new Date(b.publishedAt || b.capturedAt).getTime();
            return tb - ta;
          });
        const bestComment =
          [...lpComments].sort(
            (a, b) => (b.analysis?.totalScore ?? -1) - (a.analysis?.totalScore ?? -1)
          )[0] ?? lpComments[0];
        const latest = lpComments[0];
        const score = bestComment?.analysis?.totalScore ?? null;
        const identitiesCount = this.leadIdentities.filter(
          (li) => li.leadProfileId === lp.id
        ).length;

        return {
          id: lp.id,
          displayLabel: lp.displayLabel,
          platformCode: lp.platformCode,
          platformName: lp.platformName,
          profileUrl: lp.profileUrl,
          lifecycleStatus: lp.lifecycleStatus,
          explicitRegion: lp.explicitRegion,
          adminNotes: lp.adminNotes,
          latestCommentText: latest?.text ?? '',
          latestCommentAt: latest?.publishedAt ?? null,
          latestContentTitle: latest?.contentTitle ?? '',
          latestContentUrl: latest?.contentUrl ?? '',
          latestScore: score,
          isGreenThreshold: score !== null && score >= this.settings.greenThreshold,
          scoreLabel: getScoreLabel(score),
          confidence: bestComment?.analysis?.confidence ?? 0,
          commentCount: lpComments.length,
          linkedIdentitiesCount: identitiesCount,
          isDemo: lp.isDemo,
          firstSeenAt: lp.firstSeenAt,
          lastSeenAt: lp.lastSeenAt,
        };
      })
      .sort((a, b) => (b.latestScore ?? -1) - (a.latestScore ?? -1))
      .slice(offset, offset + limit);
  }

  async updateLead(
    id: string,
    patch: { lifecycleStatus?: LeadLifecycleStatus; adminNotes?: string },
    actor: AuthUser
  ): Promise<boolean> {
    if (this.pool) {
      const res = await this.pool.query(
        `UPDATE lead_profiles
         SET lifecycle_status = COALESCE($2, lifecycle_status),
             admin_notes = COALESCE($3, admin_notes)
         WHERE id = $1`,
        [id, patch.lifecycleStatus ?? null, patch.adminNotes ?? null]
      );
      if ((res.rowCount ?? 0) > 0) {
        await this.addAuditLog(actor.id, actor.email, 'UPDATE_LEAD', 'lead_profiles', id, patch);
        return true;
      }
      return false;
    }

    const lp = this.leadProfiles.find((l) => l.id === id);
    if (!lp) return false;
    if (patch.lifecycleStatus) lp.lifecycleStatus = patch.lifecycleStatus;
    if (patch.adminNotes !== undefined) lp.adminNotes = patch.adminNotes;
    await this.addAuditLog(actor.id, actor.email, 'UPDATE_LEAD', 'lead_profiles', id, patch);
    return true;
  }

  async manualLinkLeadIdentity(
    targetLeadId: string,
    sourceLeadId: string,
    actor: AuthUser
  ): Promise<boolean> {
    if (targetLeadId === sourceLeadId) return false;
    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const checkRes = await client.query<{ id: string; is_demo: boolean }>(
          `SELECT id, is_demo FROM lead_profiles WHERE id IN ($1, $2)`,
          [targetLeadId, sourceLeadId]
        );
        const targetRow = checkRes.rows.find((r) => r.id === targetLeadId);
        const sourceRow = checkRes.rows.find((r) => r.id === sourceLeadId);
        if (!targetRow || !sourceRow) {
          await client.query('ROLLBACK');
          return false;
        }
        if (targetRow.is_demo !== sourceRow.is_demo) {
          throw new Error('Tidak boleh menggabungkan data DEMO dengan data aktual.');
        }

        await client.query(
          `UPDATE lead_identities SET lead_profile_id = $1, match_method = 'manual_admin_verified', reviewed_by = $3
           WHERE lead_profile_id = $2`,
          [targetLeadId, sourceLeadId, actor.id]
        );
        await client.query(
          `UPDATE comments SET lead_profile_id = $1 WHERE lead_profile_id = $2`,
          [targetLeadId, sourceLeadId]
        );
        await client.query(
          `UPDATE evidence_assets SET lead_profile_id = $1 WHERE lead_profile_id = $2`,
          [targetLeadId, sourceLeadId]
        );
        await client.query(`DELETE FROM lead_profiles WHERE id = $1`, [sourceLeadId]);
        await client.query('COMMIT');
        await this.addAuditLog(
          actor.id,
          actor.email,
          'MANUAL_MERGE_LEAD_IDENTITY',
          'lead_profiles',
          targetLeadId,
          { mergedFrom: sourceLeadId }
        );
        return true;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    const target = this.leadProfiles.find((l) => l.id === targetLeadId);
    const sourceIdx = this.leadProfiles.findIndex((l) => l.id === sourceLeadId);
    if (!target || sourceIdx === -1) return false;
    const source = this.leadProfiles[sourceIdx];
    if (target.isDemo !== source.isDemo) {
      throw new Error('Tidak boleh menggabungkan data DEMO dengan data aktual.');
    }

    for (const li of this.leadIdentities) {
      if (li.leadProfileId === sourceLeadId) {
        li.leadProfileId = targetLeadId;
        li.matchMethod = 'manual_admin_verified';
        li.reviewedBy = actor.id;
      }
    }
    for (const c of this.comments) {
      if (c.leadProfileId === sourceLeadId) {
        c.leadProfileId = targetLeadId;
      }
    }
    for (const ev of this.evidenceAssets) {
      if (ev.leadProfileId === sourceLeadId) {
        ev.leadProfileId = targetLeadId;
      }
    }
    this.leadProfiles.splice(sourceIdx, 1);
    await this.addAuditLog(
      actor.id,
      actor.email,
      'MANUAL_MERGE_LEAD_IDENTITY',
      'lead_profiles',
      targetLeadId,
      { mergedFrom: sourceLeadId }
    );
    return true;
  }

  async listComments(options?: { limit?: number; offset?: number }): Promise<CommentRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.round(options?.limit ?? 300)));
    const offset = Math.max(0, Math.round(options?.offset ?? 0));

    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: string;
        external_id: string;
        content_id: string;
        content_title: string;
        content_url: string;
        social_account_id: string | null;
        account_display_name: string | null;
        account_profile_url: string | null;
        lead_profile_id: string | null;
        text: string;
        published_at: Date | null;
        timestamp_status: CommentRecord['timestampStatus'];
        captured_at: Date;
        capture_status: CommentRecord['captureStatus'];
        is_demo: boolean;
        intent: CommentAnalysisResult['intentCategory'] | null;
        component_scores_json: { content?: number | null; location?: number | null; recency?: number | null } | null;
        total_score: number | null;
        is_green_threshold: boolean | null;
        confidence: number | null;
        location_evidence: string | null;
        rationale: string | null;
        needs_human_review: boolean | null;
        model_version: string | null;
        prompt_version: string | null;
        scoring_version: string | null;
      }>(
        `
        SELECT
          c.*,
          p.code AS platform_code,
          cnt.title AS content_title,
          cnt.url AS content_url,
          sa.display_name AS account_display_name,
          sa.profile_url AS account_profile_url,
          a.intent,
          a.component_scores_json,
          a.total_score,
          a.is_green_threshold,
          a.confidence,
          a.location_evidence,
          a.rationale,
          a.needs_human_review,
          a.model_version,
          a.prompt_version,
          a.scoring_version
        FROM comments c
        JOIN platforms p ON p.id = c.platform_id
        JOIN contents cnt ON cnt.id = c.content_id
        LEFT JOIN social_accounts sa ON sa.id = c.social_account_id
        LEFT JOIN LATERAL (
          SELECT * FROM analyses a2 WHERE a2.comment_id = c.id ORDER BY a2.created_at DESC LIMIT 1
        ) a ON TRUE
        ORDER BY COALESCE(c.published_at, c.captured_at) DESC
        LIMIT $1 OFFSET $2
      `,
        [limit, offset]
      );

      return res.rows.map((r) => ({
        id: r.id,
        platformCode: r.platform_code,
        externalId: r.external_id,
        contentId: r.content_id,
        contentTitle: r.content_title,
        contentUrl: r.content_url,
        socialAccountId: r.social_account_id,
        accountDisplayName: r.account_display_name,
        accountProfileUrl: r.account_profile_url,
        leadProfileId: r.lead_profile_id,
        text: r.text,
        publishedAt: r.published_at ? r.published_at.toISOString() : null,
        timestampStatus: r.timestamp_status,
        capturedAt: r.captured_at.toISOString(),
        captureStatus: r.capture_status,
        isDemo: r.is_demo,
        analysis: r.intent
          ? {
              intentCategory: r.intent,
              contentScore: r.component_scores_json?.content ?? null,
              locationScore: r.component_scores_json?.location ?? null,
              recencyScore: r.component_scores_json?.recency ?? null,
              totalScore: r.total_score,
              isGreenThreshold: Boolean(r.is_green_threshold),
              scoreLabel: getScoreLabel(r.total_score),
              confidence: Number(r.confidence ?? 0),
              locationEvidence: r.location_evidence ?? '',
              reason: r.rationale ?? '',
              needsHumanReview: Boolean(r.needs_human_review),
              modelVersion: r.model_version ?? '',
              promptVersion: r.prompt_version ?? '',
              scoringVersion: r.scoring_version ?? SCORING_VERSION,
            }
          : null,
      }));
    }
    return this.comments.slice(offset, offset + limit);
  }

  async listContents(options?: { limit?: number; offset?: number }): Promise<ContentRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.round(options?.limit ?? 200)));
    const offset = Math.max(0, Math.round(options?.offset ?? 0));

    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: string;
        platform_name: string;
        external_id: string;
        url: string;
        title: string;
        caption: string;
        published_at: Date | null;
        relevance_status: ContentRecord['relevanceStatus'];
        relevance_reason: string;
        is_demo: boolean;
        last_seen_at: Date;
      }>(
        `
        SELECT cnt.*, p.code AS platform_code, p.display_name AS platform_name
        FROM contents cnt
        JOIN platforms p ON p.id = cnt.platform_id
        ORDER BY cnt.last_seen_at DESC
        LIMIT $1 OFFSET $2
      `,
        [limit, offset]
      );
      return res.rows.map((r) => ({
        id: r.id,
        platformCode: r.platform_code,
        platformName: r.platform_name,
        externalId: r.external_id,
        url: r.url,
        title: r.title,
        caption: r.caption,
        publishedAt: r.published_at ? r.published_at.toISOString() : null,
        relevanceStatus: r.relevance_status,
        relevanceReason: r.relevance_reason,
        isDemo: r.is_demo,
        lastSeenAt: r.last_seen_at.toISOString(),
      }));
    }
    return this.contents.slice(offset, offset + limit);
  }

  // ==================== AI CACHE, SETTINGS & METRICS ====================
  async lookupAiCache(cacheHash: string, ttlDays = 30): Promise<CommentAnalysisResult | null> {
    const safeTtlDays = Math.max(1, Math.min(365, Math.round(ttlDays)));
    if (this.pool) {
      const res = await this.pool.query<{ response_json: CommentAnalysisResult }>(
        `SELECT response_json
         FROM ai_analysis_cache
         WHERE cache_hash = $1
           AND created_at > NOW() - ($2 * interval '1 day')`,
        [cacheHash, safeTtlDays]
      );
      if (res.rows[0]) {
        const cfg = await this.getSettings();
        cfg.cacheHitCount += 1;
        this.settings = cfg;
        await this.pool.query(
          `UPDATE bot_settings SET setting_value_json = $1::jsonb, updated_at = NOW() WHERE setting_key = 'global_config'`,
          [JSON.stringify(cfg)]
        );
        return res.rows[0].response_json;
      }
      return null;
    }
    const hit = this.aiCache.get(cacheHash);
    if (hit) {
      if (hit.cachedAtMs + safeTtlDays * 86400 * 1000 <= Date.now()) {
        this.aiCache.delete(cacheHash);
        return null;
      }
      this.settings.cacheHitCount += 1;
      return hit.result;
    }
    return null;
  }

  async saveAiCache(
    cacheHash: string,
    result: CommentAnalysisResult,
    estCostIdr: number,
    tokenUsage?: { promptTokens: number; candidatesTokens: number; totalTokens: number }
  ): Promise<void> {
    const cfg = await this.getSettings();
    cfg.estimatedSpendIdr += estCostIdr;
    cfg.totalAiRequests += 1;
    this.settings = cfg;

    if (this.pool) {
      await this.pool.query(
        `INSERT INTO ai_analysis_cache (cache_hash, response_json, token_usage_json, model_version, prompt_version, created_at)
         VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, NOW())
         ON CONFLICT (cache_hash) DO UPDATE SET
           response_json = EXCLUDED.response_json,
           token_usage_json = EXCLUDED.token_usage_json,
           model_version = EXCLUDED.model_version,
           prompt_version = EXCLUDED.prompt_version,
           created_at = NOW()`,
        [
          cacheHash,
          JSON.stringify(result),
          JSON.stringify(tokenUsage ?? {}),
          result.modelVersion,
          result.promptVersion,
        ]
      );
      await this.pool.query(
        `UPDATE bot_settings SET setting_value_json = $1::jsonb, updated_at = NOW() WHERE setting_key = 'global_config'`,
        [JSON.stringify(cfg)]
      );
      return;
    }
    this.aiCache.set(cacheHash, { result, cachedAtMs: Date.now() });
  }

  async recordAiUsage(estCostIdr: number): Promise<void> {
    const cfg = await this.getSettings();
    cfg.estimatedSpendIdr += Math.max(0, estCostIdr);
    cfg.totalAiRequests += 1;
    this.settings = cfg;
    if (this.pool) {
      await this.pool.query(
        `UPDATE bot_settings SET setting_value_json = $1::jsonb, updated_at = NOW() WHERE setting_key = 'global_config'`,
        [JSON.stringify(cfg)]
      );
    }
  }

  // ==================== CLOUDINARY EVIDENCE ASSETS ====================
  async listEvidenceAssets(leadProfileId?: string): Promise<EvidenceAssetRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        lead_profile_id: string | null;
        comment_id: string | null;
        cloudinary_public_id: string;
        secure_url: string;
        resource_type: 'image' | 'raw';
        format: string;
        bytes: number;
        caption: string;
        is_demo: boolean;
        uploaded_by_email: string | null;
        created_at: Date;
      }>(
        leadProfileId
          ? `SELECT ea.*, u.email AS uploaded_by_email
             FROM evidence_assets ea
             LEFT JOIN users u ON u.id = ea.uploaded_by
             WHERE ea.lead_profile_id = $1
             ORDER BY ea.created_at DESC`
          : `SELECT ea.*, u.email AS uploaded_by_email
             FROM evidence_assets ea
             LEFT JOIN users u ON u.id = ea.uploaded_by
             ORDER BY ea.created_at DESC
             LIMIT 100`,
        leadProfileId ? [leadProfileId] : []
      );
      return res.rows.map((r) => ({
        id: r.id,
        leadProfileId: r.lead_profile_id,
        commentId: r.comment_id,
        cloudinaryPublicId: r.cloudinary_public_id,
        secureUrl: r.secure_url,
        resourceType: r.resource_type,
        format: r.format,
        bytes: r.bytes,
        caption: r.caption,
        isDemo: r.is_demo,
        isOrphaned: r.lead_profile_id === null,
        uploadedByEmail: r.uploaded_by_email,
        createdAt: r.created_at.toISOString(),
      }));
    }
    const items = leadProfileId
      ? this.evidenceAssets.filter((e) => e.leadProfileId === leadProfileId)
      : this.evidenceAssets;
    return items.map((e) => ({
      ...e,
      isOrphaned: e.leadProfileId === null,
    }));
  }

  async createEvidenceAsset(
    params: {
      leadProfileId: string | null;
      commentId?: string | null;
      cloudinaryPublicId: string;
      secureUrl: string;
      resourceType: 'image' | 'raw';
      format: string;
      bytes: number;
      caption: string;
    },
    actor: AuthUser
  ): Promise<EvidenceAssetRecord> {
    if (this.pool) {
      let isDemo = false;
      if (params.leadProfileId) {
        const lpRes = await this.pool.query<{ is_demo: boolean }>(
          `SELECT is_demo FROM lead_profiles WHERE id = $1`,
          [params.leadProfileId]
        );
        if (!lpRes.rows[0]) {
          throw new Error('Profil prospek tidak ditemukan.');
        }
        isDemo = lpRes.rows[0].is_demo;
      }

      const res = await this.pool.query<{ id: string; created_at: Date }>(
        `INSERT INTO evidence_assets (lead_profile_id, comment_id, cloudinary_public_id, secure_url, resource_type, format, bytes, caption, is_demo, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, created_at`,
        [
          params.leadProfileId,
          params.commentId ?? null,
          params.cloudinaryPublicId,
          params.secureUrl,
          params.resourceType,
          params.format,
          params.bytes,
          params.caption,
          isDemo,
          actor.id,
        ]
      );
      await this.addAuditLog(actor.id, actor.email, 'UPLOAD_EVIDENCE_ASSET', 'evidence_assets', res.rows[0].id, {
        leadProfileId: params.leadProfileId,
        cloudinaryPublicId: params.cloudinaryPublicId,
      });
      return {
        id: res.rows[0].id,
        leadProfileId: params.leadProfileId,
        commentId: params.commentId ?? null,
        cloudinaryPublicId: params.cloudinaryPublicId,
        secureUrl: params.secureUrl,
        resourceType: params.resourceType,
        format: params.format,
        bytes: params.bytes,
        caption: params.caption,
        isDemo,
        uploadedByEmail: actor.email,
        createdAt: res.rows[0].created_at.toISOString(),
      };
    }

    const lp = params.leadProfileId
      ? this.leadProfiles.find((l) => l.id === params.leadProfileId)
      : undefined;
    if (params.leadProfileId && !lp) {
      throw new Error('Profil prospek tidak ditemukan.');
    }
    const rec: EvidenceAssetRecord = {
      id: crypto.randomUUID(),
      leadProfileId: params.leadProfileId,
      commentId: params.commentId ?? null,
      cloudinaryPublicId: params.cloudinaryPublicId,
      secureUrl: params.secureUrl,
      resourceType: params.resourceType,
      format: params.format,
      bytes: params.bytes,
      caption: params.caption,
      isDemo: Boolean(lp?.isDemo),
      uploadedByEmail: actor.email,
      createdAt: new Date().toISOString(),
    };
    this.evidenceAssets.unshift(rec);
    await this.addAuditLog(actor.id, actor.email, 'UPLOAD_EVIDENCE_ASSET', 'evidence_assets', rec.id, {
      leadProfileId: params.leadProfileId,
      cloudinaryPublicId: params.cloudinaryPublicId,
    });
    return rec;
  }

  async deleteEvidenceAsset(id: string, actor: AuthUser): Promise<EvidenceAssetRecord | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        lead_profile_id: string | null;
        comment_id: string | null;
        cloudinary_public_id: string;
        secure_url: string;
        resource_type: 'image' | 'raw';
        format: string;
        bytes: number;
        caption: string;
        is_demo: boolean;
        created_at: Date;
      }>(`DELETE FROM evidence_assets WHERE id = $1 RETURNING *`, [id]);
      const r = res.rows[0];
      if (!r) return null;
      await this.addAuditLog(actor.id, actor.email, 'DELETE_EVIDENCE_ASSET', 'evidence_assets', id, {
        cloudinaryPublicId: r.cloudinary_public_id,
      });
      return {
        id: r.id,
        leadProfileId: r.lead_profile_id,
        commentId: r.comment_id,
        cloudinaryPublicId: r.cloudinary_public_id,
        secureUrl: r.secure_url,
        resourceType: r.resource_type,
        format: r.format,
        bytes: r.bytes,
        caption: r.caption,
        isDemo: r.is_demo,
        uploadedByEmail: actor.email,
        createdAt: r.created_at.toISOString(),
      };
    }

    const idx = this.evidenceAssets.findIndex((e) => e.id === id);
    if (idx === -1) return null;
    const [removed] = this.evidenceAssets.splice(idx, 1);
    await this.addAuditLog(actor.id, actor.email, 'DELETE_EVIDENCE_ASSET', 'evidence_assets', id, {
      cloudinaryPublicId: removed.cloudinaryPublicId,
    });
    return removed;
  }

  async getSettings(): Promise<BotSettingsConfig> {
    if (this.pool) {
      const res = await this.pool.query<{ setting_value_json: Partial<BotSettingsConfig> }>(
        `SELECT setting_value_json FROM bot_settings WHERE setting_key = 'global_config'`
      );
      if (res.rows[0]?.setting_value_json) {
        const loaded = res.rows[0].setting_value_json;
        this.settings = {
          ...this.settings,
          ...loaded,
          scoringWeights: loaded.scoringWeights
            ? { ...this.settings.scoringWeights, ...loaded.scoringWeights }
            : this.settings.scoringWeights,
          notificationPrefs: loaded.notificationPrefs
            ? { ...this.settings.notificationPrefs, ...loaded.notificationPrefs }
            : this.settings.notificationPrefs,
        };
      }
    }
    return {
      ...this.settings,
      scoringWeights: { ...this.settings.scoringWeights },
      notificationPrefs: { ...this.settings.notificationPrefs },
    };
  }

  async updateSettings(
    patch: Partial<BotSettingsConfig>,
    actor: AuthUser
  ): Promise<BotSettingsConfig> {
    const current = await this.getSettings();
    const updated: BotSettingsConfig = {
      ...current,
      ...patch,
      scoringWeights: patch.scoringWeights
        ? { ...current.scoringWeights, ...patch.scoringWeights }
        : current.scoringWeights,
      notificationPrefs: patch.notificationPrefs
        ? { ...current.notificationPrefs, ...patch.notificationPrefs }
        : current.notificationPrefs,
    };
    this.settings = updated;

    if (this.pool) {
      await this.pool.query(
        `INSERT INTO bot_settings (setting_key, setting_value_json, updated_by, updated_at)
         VALUES ('global_config', $1::jsonb, $2, NOW())
         ON CONFLICT (setting_key) DO UPDATE SET
           setting_value_json = EXCLUDED.setting_value_json,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [JSON.stringify(updated), actor.id]
      );
    }
    await this.addAuditLog(actor.id, actor.email, 'UPDATE_SETTINGS', 'bot_settings', 'global_config', patch);
    return {
      ...updated,
      scoringWeights: { ...updated.scoringWeights },
      notificationPrefs: { ...updated.notificationPrefs },
    };
  }

  async listNotifications(): Promise<NotificationRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        channel: 'dashboard' | 'email';
        title: string;
        body: string;
        status: 'unread' | 'read';
        created_at: Date;
      }>(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50`);
      return res.rows.map((r) => ({
        id: r.id,
        channel: r.channel,
        title: r.title,
        body: r.body,
        status: r.status,
        createdAt: r.created_at.toISOString(),
      }));
    }
    return this.notifications;
  }

  async markNotificationRead(id: string): Promise<void> {
    if (this.pool) {
      await this.pool.query(`UPDATE notifications SET status = 'read' WHERE id = $1`, [id]);
      return;
    }
    const found = this.notifications.find((n) => n.id === id);
    if (found) found.status = 'read';
  }

  async addAuditLog(
    userId: string | null,
    userEmail: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    metadata: Record<string, unknown>
  ): Promise<void> {
    if (this.pool) {
      await this.pool.query(
        `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, metadata_json)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [userId, action, entityType, entityId, JSON.stringify({ ...metadata, userEmail })]
      );
      return;
    }
    this.auditLogs.unshift({
      id: crypto.randomUUID(),
      userEmail,
      action,
      entityType,
      entityId,
      metadata,
      createdAt: new Date().toISOString(),
    });
    if (this.auditLogs.length > 200) this.auditLogs.pop();
  }

  async listAuditLogs(options?: { limit?: number; offset?: number }): Promise<AuditLogRecord[]> {
    const limit = Math.max(1, Math.min(500, Math.round(options?.limit ?? 150)));
    const offset = Math.max(0, Math.round(options?.offset ?? 0));
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        action: string;
        entity_type: string;
        entity_id: string | null;
        metadata_json: Record<string, unknown>;
        created_at: Date;
        email: string | null;
      }>(
        `
        SELECT al.*, u.email
        FROM audit_logs al
        LEFT JOIN users u ON u.id = al.user_id
        ORDER BY al.created_at DESC
        LIMIT $1 OFFSET $2
      `,
        [limit, offset]
      );
      return res.rows.map((r) => ({
        id: r.id,
        userEmail: r.email ?? (r.metadata_json?.userEmail as string) ?? 'system',
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        metadata: r.metadata_json,
        createdAt: r.created_at.toISOString(),
      }));
    }
    return this.auditLogs.slice(offset, offset + limit);
  }

  async getDashboardSummary(): Promise<DashboardSummary> {
    const [leads, comments, contents, tasks, workers, platforms, cfg, recentEvents] = await Promise.all([
      this.listLeads(),
      this.listComments(),
      this.listContents(),
      this.listTasks(),
      this.listWorkers(),
      this.listPlatforms(),
      this.getSettings(),
      this.listTaskEvents(12),
    ]);

    const intentMap = new Map<string, number>();
    for (const c of comments) {
      const intent = c.analysis?.intentCategory ?? 'unknown';
      intentMap.set(intent, (intentMap.get(intent) ?? 0) + 1);
    }
    const totalAnalyzed = comments.filter((c) => c.analysis !== null).length;
    const intentBreakdown = Array.from(intentMap.entries())
      .map(([intent, count]) => ({
        intent,
        count,
        percentage: totalAnalyzed > 0 ? Math.round((count / totalAnalyzed) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    const platformBreakdown = platforms.map((p) => {
      const pLeads = leads.filter((l) => l.platformCode === p.code);
      return {
        platformCode: p.code,
        displayName: p.displayName,
        leads: pLeads.length,
        greenLeads: pLeads.filter((l) => l.isGreenThreshold).length,
      };
    });

    // Hitung tren harian 7 hari terakhir (Zona Asia/Jakarta)
    const fmtJakartaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' });
    const dayKeys: string[] = [];
    const trendMap = new Map<string, { leads: Set<string>; greenLeads: Set<string>; comments: number }>();
    for (let i = 6; i >= 0; i -= 1) {
      const d = fmtJakartaDay.format(new Date(Date.now() - i * 86400 * 1000));
      dayKeys.push(d);
      trendMap.set(d, { leads: new Set(), greenLeads: new Set(), comments: 0 });
    }
    for (const c of comments) {
      const refIso = c.publishedAt || c.capturedAt;
      if (!refIso) continue;
      const day = fmtJakartaDay.format(new Date(refIso));
      const bucket = trendMap.get(day);
      if (!bucket) continue;
      bucket.comments += 1;
      if (c.leadProfileId) {
        bucket.leads.add(c.leadProfileId);
        if (c.analysis?.isGreenThreshold) {
          bucket.greenLeads.add(c.leadProfileId);
        }
      }
    }
    const dailyTrend = dayKeys.map((date) => {
      const b = trendMap.get(date)!;
      return {
        date,
        leads: b.leads.size,
        greenLeads: b.greenLeads.size,
        comments: b.comments,
      };
    });

    const totalCalls = cfg.totalAiRequests + cfg.cacheHitCount;
    return {
      storageMode: this.storageMode,
      storageTarget: this.storageTarget,
      neonConfigured: Boolean(process.env.DATABASE_URL?.trim()),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      youtubeApiConfigured: Boolean(process.env.YOUTUBE_API_KEY?.trim()),
      cloudinaryConfigured: Boolean(
        process.env.CLOUDINARY_CLOUD_NAME?.trim() && process.env.CLOUDINARY_API_KEY?.trim()
      ),
      totalLeads: leads.length,
      greenLeads: leads.filter((l) => l.isGreenThreshold).length,
      analyzedComments: totalAnalyzed,
      relevantVideos: contents.filter((v) => v.relevanceStatus === 'relevant').length,
      failedTasks: tasks.filter((t) => t.status === 'failed' || t.status === 'interrupted').length,
      queuedTasks: tasks.filter((t) => t.status === 'queued' || t.status === 'leased' || t.status === 'running').length,
      onlineWorkers: workers.filter((w) => w.status === 'online' || w.status === 'busy').length,
      estimatedSpendIdr: cfg.estimatedSpendIdr,
      monthlyBudgetCapIdr: cfg.monthlyBudgetCapIdr,
      cacheHitRatePercent: totalCalls > 0 ? Math.round((cfg.cacheHitCount / totalCalls) * 100) : 0,
      botState: cfg.botState,
      activeWorkerMode: cfg.activeWorkerMode,
      intentBreakdown,
      platformBreakdown,
      dailyTrend,
      recentEvents,
    };
  }

  // ==================== PLATFORM INTEGRATIONS, TOKENS, WEBHOOKS & MANUAL CAPTURE ====================
  async listPlatformConnections(): Promise<PlatformConnectionRecord[]> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        external_account_id: string | null;
        account_display_name: string | null;
        account_type: string;
        connection_status: PlatformConnectionStatus;
        permissions: string[] | null;
        connected_at: Date | null;
        expires_at: Date | null;
        last_verified_at: Date | null;
        last_error: string | null;
        has_cred: boolean;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT pc.*, EXISTS(SELECT 1 FROM platform_credentials pcr WHERE pcr.connection_id = pc.id) AS has_cred
         FROM platform_connections pc
         ORDER BY pc.platform_code ASC`
      );
      return res.rows.map((r) => ({
        id: r.id,
        platformCode: r.platform_code,
        externalAccountId: r.external_account_id,
        accountDisplayName: r.account_display_name,
        accountType: r.account_type,
        connectionStatus: r.connection_status,
        permissions: Array.isArray(r.permissions) ? r.permissions : [],
        connectedAt: r.connected_at ? r.connected_at.toISOString() : null,
        expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
        lastVerifiedAt: r.last_verified_at ? r.last_verified_at.toISOString() : null,
        lastError: r.last_error,
        hasEncryptedCredential: Boolean(r.has_cred),
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      }));
    }
    return this.platformConnections.map((c) => ({ ...c, permissions: [...c.permissions] }));
  }

  async getPlatformConnection(platformCode: PlatformCode): Promise<PlatformConnectionRecord | null> {
    const all = await this.listPlatformConnections();
    return all.find((c) => c.platformCode === platformCode) ?? null;
  }

  async upsertPlatformConnection(params: {
    platformCode: PlatformCode;
    externalAccountId?: string | null;
    accountDisplayName?: string | null;
    accountType?: string;
    connectionStatus: PlatformConnectionStatus;
    permissions?: string[];
    connectedAt?: string | null;
    expiresAt?: string | null;
    lastVerifiedAt?: string | null;
    lastError?: string | null;
    accessToken?: string;
    refreshToken?: string | null;
    actor?: AuthUser | null;
  }): Promise<PlatformConnectionRecord> {
    const permissions = params.permissions ?? [];
    const nowIso = new Date().toISOString();

    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const upRes = await client.query<{
          id: string;
          platform_code: PlatformCode;
          external_account_id: string | null;
          account_display_name: string | null;
          account_type: string;
          connection_status: PlatformConnectionStatus;
          permissions: string[];
          connected_at: Date | null;
          expires_at: Date | null;
          last_verified_at: Date | null;
          last_error: string | null;
          created_at: Date;
          updated_at: Date;
        }>(
          `INSERT INTO platform_connections (
             platform_code, external_account_id, account_display_name, account_type,
             connection_status, permissions, connected_at, expires_at, last_verified_at, last_error, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, NOW())
           ON CONFLICT (platform_code) DO UPDATE SET
             external_account_id = COALESCE(EXCLUDED.external_account_id, platform_connections.external_account_id),
             account_display_name = COALESCE(EXCLUDED.account_display_name, platform_connections.account_display_name),
             account_type = EXCLUDED.account_type,
             connection_status = EXCLUDED.connection_status,
             permissions = EXCLUDED.permissions,
             connected_at = COALESCE(EXCLUDED.connected_at, platform_connections.connected_at),
             expires_at = EXCLUDED.expires_at,
             last_verified_at = EXCLUDED.last_verified_at,
             last_error = EXCLUDED.last_error,
             updated_at = NOW()
           RETURNING *`,
          [
            params.platformCode,
            params.externalAccountId ?? null,
            params.accountDisplayName ?? null,
            params.accountType ?? 'oauth_app',
            params.connectionStatus,
            JSON.stringify(permissions),
            params.connectedAt ?? null,
            params.expiresAt ?? null,
            params.lastVerifiedAt ?? null,
            params.lastError ?? null,
          ]
        );
        const conn = upRes.rows[0];

        if (params.accessToken) {
          const encAccess = encryptSecretToken(params.accessToken);
          const encRefresh = params.refreshToken ? encryptSecretToken(params.refreshToken) : null;
          await client.query(
            `INSERT INTO platform_credentials (
               connection_id, encrypted_access_token, encrypted_refresh_token, token_expires_at, encryption_version, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (connection_id) DO UPDATE SET
               encrypted_access_token = EXCLUDED.encrypted_access_token,
               encrypted_refresh_token = COALESCE(EXCLUDED.encrypted_refresh_token, platform_credentials.encrypted_refresh_token),
               token_expires_at = EXCLUDED.token_expires_at,
               encryption_version = EXCLUDED.encryption_version,
               updated_at = NOW()`,
            [
              conn.id,
              encAccess.ciphertext,
              encRefresh?.ciphertext ?? null,
              params.expiresAt ?? null,
              encAccess.version,
            ]
          );
        }

        const credCheck = await client.query<{ has_cred: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM platform_credentials WHERE connection_id = $1) AS has_cred`,
          [conn.id]
        );

        await client.query('COMMIT');
        if (params.actor) {
          await this.addAuditLog(
            params.actor.id,
            params.actor.email,
            'UPSERT_PLATFORM_CONNECTION',
            'platform_connections',
            params.platformCode,
            { status: params.connectionStatus }
          );
        }

        return {
          id: conn.id,
          platformCode: conn.platform_code,
          externalAccountId: conn.external_account_id,
          accountDisplayName: conn.account_display_name,
          accountType: conn.account_type,
          connectionStatus: conn.connection_status,
          permissions: Array.isArray(conn.permissions) ? conn.permissions : [],
          connectedAt: conn.connected_at ? conn.connected_at.toISOString() : null,
          expiresAt: conn.expires_at ? conn.expires_at.toISOString() : null,
          lastVerifiedAt: conn.last_verified_at ? conn.last_verified_at.toISOString() : null,
          lastError: conn.last_error,
          hasEncryptedCredential: Boolean(credCheck.rows[0]?.has_cred),
          createdAt: conn.created_at.toISOString(),
          updatedAt: conn.updated_at.toISOString(),
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    let found = this.platformConnections.find((c) => c.platformCode === params.platformCode);
    if (!found) {
      found = {
        id: crypto.randomUUID(),
        platformCode: params.platformCode,
        externalAccountId: null,
        accountDisplayName: null,
        accountType: params.accountType ?? 'oauth_app',
        connectionStatus: params.connectionStatus,
        permissions: [],
        connectedAt: null,
        expiresAt: null,
        lastVerifiedAt: null,
        lastError: null,
        hasEncryptedCredential: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.platformConnections.push(found);
    }
    if (params.externalAccountId !== undefined) found.externalAccountId = params.externalAccountId;
    if (params.accountDisplayName !== undefined) found.accountDisplayName = params.accountDisplayName;
    if (params.accountType) found.accountType = params.accountType;
    found.connectionStatus = params.connectionStatus;
    found.permissions = [...permissions];
    if (params.connectedAt !== undefined) found.connectedAt = params.connectedAt;
    if (params.expiresAt !== undefined) found.expiresAt = params.expiresAt;
    if (params.lastVerifiedAt !== undefined) found.lastVerifiedAt = params.lastVerifiedAt;
    found.lastError = params.lastError ?? null;
    found.updatedAt = nowIso;

    if (params.accessToken) {
      const encAccess = encryptSecretToken(params.accessToken);
      const encRefresh = params.refreshToken ? encryptSecretToken(params.refreshToken) : null;
      this.platformCredentials.set(params.platformCode, {
        connectionId: found.id,
        platformCode: params.platformCode,
        encryptedAccessToken: encAccess.ciphertext,
        encryptedRefreshToken: encRefresh?.ciphertext ?? null,
        tokenExpiresAt: params.expiresAt ?? null,
        encryptionVersion: encAccess.version,
      });
      found.hasEncryptedCredential = true;
    }

    if (params.actor) {
      await this.addAuditLog(
        params.actor.id,
        params.actor.email,
        'UPSERT_PLATFORM_CONNECTION',
        'platform_connections',
        params.platformCode,
        { status: params.connectionStatus }
      );
    }

    return { ...found, permissions: [...found.permissions] };
  }

  async getDecryptedPlatformCredential(platformCode: PlatformCode): Promise<{
    connectionId: string;
    accessToken: string;
    refreshToken: string | null;
    expiresAt: string | null;
  } | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        connection_id: string;
        encrypted_access_token: string;
        encrypted_refresh_token: string | null;
        token_expires_at: Date | null;
      }>(
        `SELECT pcr.connection_id, pcr.encrypted_access_token, pcr.encrypted_refresh_token, pcr.token_expires_at
         FROM platform_credentials pcr
         JOIN platform_connections pc ON pc.id = pcr.connection_id
         WHERE pc.platform_code = $1`,
        [platformCode]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        connectionId: r.connection_id,
        accessToken: decryptSecretToken(r.encrypted_access_token),
        refreshToken: r.encrypted_refresh_token ? decryptSecretToken(r.encrypted_refresh_token) : null,
        expiresAt: r.token_expires_at ? r.token_expires_at.toISOString() : null,
      };
    }

    const cred = this.platformCredentials.get(platformCode);
    if (!cred) return null;
    return {
      connectionId: cred.connectionId,
      accessToken: decryptSecretToken(cred.encryptedAccessToken),
      refreshToken: cred.encryptedRefreshToken ? decryptSecretToken(cred.encryptedRefreshToken) : null,
      expiresAt: cred.tokenExpiresAt,
    };
  }

  async disconnectPlatformConnection(
    platformCode: PlatformCode,
    actor: AuthUser
  ): Promise<PlatformConnectionRecord> {
    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const res = await client.query<{
          id: string;
          platform_code: PlatformCode;
          account_type: string;
          created_at: Date;
          updated_at: Date;
        }>(
          `UPDATE platform_connections
           SET external_account_id = NULL,
               account_display_name = NULL,
               connection_status = 'DISCONNECTED',
               permissions = '[]'::jsonb,
               expires_at = NULL,
               last_error = NULL,
               updated_at = NOW()
           WHERE platform_code = $1
           RETURNING id, platform_code, account_type, created_at, updated_at`,
          [platformCode]
        );
        const row = res.rows[0];
        if (row) {
          await client.query(`DELETE FROM platform_credentials WHERE connection_id = $1`, [row.id]);
        }
        await client.query('COMMIT');
        await this.addAuditLog(
          actor.id,
          actor.email,
          'DISCONNECT_PLATFORM',
          'platform_connections',
          platformCode,
          {}
        );
        return (await this.getPlatformConnection(platformCode))!;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    this.platformCredentials.delete(platformCode);
    const updated = await this.upsertPlatformConnection({
      platformCode,
      externalAccountId: null,
      accountDisplayName: null,
      connectionStatus: 'DISCONNECTED',
      permissions: [],
      expiresAt: null,
      lastError: null,
    });
    updated.externalAccountId = null;
    updated.accountDisplayName = null;
    updated.hasEncryptedCredential = false;
    await this.addAuditLog(
      actor.id,
      actor.email,
      'DISCONNECT_PLATFORM',
      'platform_connections',
      platformCode,
      {}
    );
    return updated;
  }

  async createPlatformSyncRun(params: {
    platformCode: PlatformCode;
    connectionId: string | null;
    syncMethod: PlatformSyncRunRecord['syncMethod'];
  }): Promise<PlatformSyncRunRecord> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        connection_id: string | null;
        sync_method: PlatformSyncRunRecord['syncMethod'];
        status: PlatformSyncRunRecord['status'];
        items_received: number;
        items_saved: number;
        error_message: string | null;
        started_at: Date;
        finished_at: Date | null;
      }>(
        `INSERT INTO platform_sync_runs (platform_code, connection_id, sync_method, status)
         VALUES ($1, $2, $3, 'running')
         RETURNING *`,
        [params.platformCode, params.connectionId, params.syncMethod]
      );
      const r = res.rows[0];
      return {
        id: r.id,
        platformCode: r.platform_code,
        connectionId: r.connection_id,
        syncMethod: r.sync_method,
        status: r.status,
        itemsReceived: r.items_received,
        itemsSaved: r.items_saved,
        errorMessage: r.error_message,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
      };
    }

    const rec: PlatformSyncRunRecord = {
      id: crypto.randomUUID(),
      platformCode: params.platformCode,
      connectionId: params.connectionId,
      syncMethod: params.syncMethod,
      status: 'running',
      itemsReceived: 0,
      itemsSaved: 0,
      errorMessage: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.platformSyncRuns.unshift(rec);
    if (this.platformSyncRuns.length > 100) this.platformSyncRuns.pop();
    return { ...rec };
  }

  async finishPlatformSyncRun(
    id: string,
    outcome: {
      status: 'completed' | 'partial' | 'failed';
      itemsReceived: number;
      itemsSaved: number;
      errorMessage?: string | null;
    }
  ): Promise<PlatformSyncRunRecord | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        connection_id: string | null;
        sync_method: PlatformSyncRunRecord['syncMethod'];
        status: PlatformSyncRunRecord['status'];
        items_received: number;
        items_saved: number;
        error_message: string | null;
        started_at: Date;
        finished_at: Date | null;
      }>(
        `UPDATE platform_sync_runs
         SET status = $2,
             items_received = $3,
             items_saved = $4,
             error_message = $5,
             finished_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [id, outcome.status, outcome.itemsReceived, outcome.itemsSaved, outcome.errorMessage ?? null]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: r.id,
        platformCode: r.platform_code,
        connectionId: r.connection_id,
        syncMethod: r.sync_method,
        status: r.status,
        itemsReceived: r.items_received,
        itemsSaved: r.items_saved,
        errorMessage: r.error_message,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
      };
    }

    const found = this.platformSyncRuns.find((s) => s.id === id);
    if (!found) return null;
    found.status = outcome.status;
    found.itemsReceived = outcome.itemsReceived;
    found.itemsSaved = outcome.itemsSaved;
    found.errorMessage = outcome.errorMessage ?? null;
    found.finishedAt = new Date().toISOString();
    return { ...found };
  }

  async listPlatformSyncRuns(limit = 30): Promise<PlatformSyncRunRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        connection_id: string | null;
        sync_method: PlatformSyncRunRecord['syncMethod'];
        status: PlatformSyncRunRecord['status'];
        items_received: number;
        items_saved: number;
        error_message: string | null;
        started_at: Date;
        finished_at: Date | null;
      }>(`SELECT * FROM platform_sync_runs ORDER BY started_at DESC LIMIT $1`, [safeLimit]);
      return res.rows.map((r) => ({
        id: r.id,
        platformCode: r.platform_code,
        connectionId: r.connection_id,
        syncMethod: r.sync_method,
        status: r.status,
        itemsReceived: r.items_received,
        itemsSaved: r.items_saved,
        errorMessage: r.error_message,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
      }));
    }
    return this.platformSyncRuns.slice(0, safeLimit);
  }

  async recordWebhookEvent(params: {
    platformCode: PlatformCode;
    externalEventId: string;
    eventType: string;
    payload: Record<string, unknown>;
    processingStatus?: PlatformWebhookEventRecord['processingStatus'];
  }): Promise<{ event: PlatformWebhookEventRecord; inserted: boolean }> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        external_event_id: string;
        event_type: string;
        payload: Record<string, unknown>;
        processing_status: PlatformWebhookEventRecord['processingStatus'];
        received_at: Date;
        processed_at: Date | null;
      }>(
        `INSERT INTO platform_webhook_events (platform_code, external_event_id, event_type, payload, processing_status, processed_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, CASE WHEN $5 IN ('processed', 'ignored') THEN NOW() ELSE NULL END)
         ON CONFLICT (platform_code, external_event_id) DO NOTHING
         RETURNING *`,
        [
          params.platformCode,
          params.externalEventId,
          params.eventType,
          JSON.stringify(params.payload),
          params.processingStatus ?? 'received',
        ]
      );
      if (res.rows[0]) {
        const r = res.rows[0];
        return {
          inserted: true,
          event: {
            id: r.id,
            platformCode: r.platform_code,
            externalEventId: r.external_event_id,
            eventType: r.event_type,
            payload: r.payload,
            processingStatus: r.processing_status,
            receivedAt: r.received_at.toISOString(),
            processedAt: r.processed_at ? r.processed_at.toISOString() : null,
          },
        };
      }
      const existing = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        external_event_id: string;
        event_type: string;
        payload: Record<string, unknown>;
        processing_status: PlatformWebhookEventRecord['processingStatus'];
        received_at: Date;
        processed_at: Date | null;
      }>(
        `SELECT * FROM platform_webhook_events WHERE platform_code = $1 AND external_event_id = $2`,
        [params.platformCode, params.externalEventId]
      );
      const e = existing.rows[0];
      return {
        inserted: false,
        event: {
          id: e.id,
          platformCode: e.platform_code,
          externalEventId: e.external_event_id,
          eventType: e.event_type,
          payload: e.payload,
          processingStatus: e.processing_status,
          receivedAt: e.received_at.toISOString(),
          processedAt: e.processed_at ? e.processed_at.toISOString() : null,
        },
      };
    }

    const dup = this.platformWebhookEvents.find(
      (ev) => ev.platformCode === params.platformCode && ev.externalEventId === params.externalEventId
    );
    if (dup) {
      return { inserted: false, event: { ...dup } };
    }
    const nowIso = new Date().toISOString();
    const rec: PlatformWebhookEventRecord = {
      id: crypto.randomUUID(),
      platformCode: params.platformCode,
      externalEventId: params.externalEventId,
      eventType: params.eventType,
      payload: params.payload,
      processingStatus: params.processingStatus ?? 'received',
      receivedAt: nowIso,
      processedAt:
        params.processingStatus === 'processed' || params.processingStatus === 'ignored'
          ? nowIso
          : null,
    };
    this.platformWebhookEvents.unshift(rec);
    if (this.platformWebhookEvents.length > 100) this.platformWebhookEvents.pop();
    return { inserted: true, event: { ...rec } };
  }

  async listWebhookEvents(limit = 30): Promise<PlatformWebhookEventRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        external_event_id: string;
        event_type: string;
        payload: Record<string, unknown>;
        processing_status: PlatformWebhookEventRecord['processingStatus'];
        received_at: Date;
        processed_at: Date | null;
      }>(`SELECT * FROM platform_webhook_events ORDER BY received_at DESC LIMIT $1`, [safeLimit]);
      return res.rows.map((r) => ({
        id: r.id,
        platformCode: r.platform_code,
        externalEventId: r.external_event_id,
        eventType: r.event_type,
        payload: r.payload,
        processingStatus: r.processing_status,
        receivedAt: r.received_at.toISOString(),
        processedAt: r.processed_at ? r.processed_at.toISOString() : null,
      }));
    }
    return this.platformWebhookEvents.slice(0, safeLimit);
  }

  async createManualCaptureSession(params: {
    platformCode: PlatformCode;
    workerId?: string | null;
    sourceUrl: string;
    status?: ManualCaptureSessionRecord['status'];
    notes?: string;
  }): Promise<ManualCaptureSessionRecord> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        worker_id: string | null;
        source_url: string;
        status: ManualCaptureSessionRecord['status'];
        comments_captured: number;
        notes: string;
        started_at: Date;
        finished_at: Date | null;
      }>(
        `INSERT INTO manual_capture_sessions (platform_code, worker_id, source_url, status, notes)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          params.platformCode,
          params.workerId ?? null,
          params.sourceUrl,
          params.status ?? 'previewed',
          params.notes ?? '',
        ]
      );
      const r = res.rows[0];
      return {
        id: r.id,
        platformCode: r.platform_code,
        workerId: r.worker_id,
        sourceUrl: r.source_url,
        status: r.status,
        commentsCaptured: r.comments_captured,
        notes: r.notes,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
      };
    }

    const rec: ManualCaptureSessionRecord = {
      id: crypto.randomUUID(),
      platformCode: params.platformCode,
      workerId: params.workerId ?? null,
      sourceUrl: params.sourceUrl,
      status: params.status ?? 'previewed',
      commentsCaptured: 0,
      notes: params.notes ?? '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.manualCaptureSessions.unshift(rec);
    if (this.manualCaptureSessions.length > 100) this.manualCaptureSessions.pop();
    return { ...rec };
  }

  async updateManualCaptureSession(
    id: string,
    patch: {
      status?: ManualCaptureSessionRecord['status'];
      commentsCaptured?: number;
      notes?: string;
      finished?: boolean;
    }
  ): Promise<ManualCaptureSessionRecord | null> {
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        worker_id: string | null;
        source_url: string;
        status: ManualCaptureSessionRecord['status'];
        comments_captured: number;
        notes: string;
        started_at: Date;
        finished_at: Date | null;
      }>(
        `UPDATE manual_capture_sessions
         SET status = COALESCE($2, status),
             comments_captured = COALESCE($3, comments_captured),
             notes = COALESCE($4, notes),
             finished_at = CASE WHEN $5::boolean THEN NOW() ELSE finished_at END
         WHERE id = $1
         RETURNING *`,
        [
          id,
          patch.status ?? null,
          patch.commentsCaptured ?? null,
          patch.notes ?? null,
          Boolean(patch.finished),
        ]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: r.id,
        platformCode: r.platform_code,
        workerId: r.worker_id,
        sourceUrl: r.source_url,
        status: r.status,
        commentsCaptured: r.comments_captured,
        notes: r.notes,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
      };
    }

    const found = this.manualCaptureSessions.find((s) => s.id === id);
    if (!found) return null;
    if (patch.status) found.status = patch.status;
    if (patch.commentsCaptured !== undefined) found.commentsCaptured = patch.commentsCaptured;
    if (patch.notes !== undefined) found.notes = patch.notes;
    if (patch.finished) found.finishedAt = new Date().toISOString();
    return { ...found };
  }

  async listManualCaptureSessions(limit = 30): Promise<ManualCaptureSessionRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
    if (this.pool) {
      const res = await this.pool.query<{
        id: string;
        platform_code: PlatformCode;
        worker_id: string | null;
        source_url: string;
        status: ManualCaptureSessionRecord['status'];
        comments_captured: number;
        notes: string;
        started_at: Date;
        finished_at: Date | null;
      }>(`SELECT * FROM manual_capture_sessions ORDER BY started_at DESC LIMIT $1`, [safeLimit]);
      return res.rows.map((r) => ({
        id: r.id,
        platformCode: r.platform_code,
        workerId: r.worker_id,
        sourceUrl: r.source_url,
        status: r.status,
        commentsCaptured: r.comments_captured,
        notes: r.notes,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
      }));
    }
    return this.manualCaptureSessions.slice(0, safeLimit);
  }
}

export { calculateLeadScore };

import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import {
  analyzeCommentWithGeminiOrFallback,
  resolveSafeGeminiModel,
  suggestKeywordVariationsWithGemini,
} from './geminiService';
import {
  deleteEvidenceFromCloudinary,
  isCloudinaryConfigured,
  uploadEvidenceToCloudinary,
  validateEvidenceUploadInput,
} from './cloudinaryService';
import {
  extractYouTubeVideoId,
  getIntegrationAdapter,
  getPlatformAdapter,
  getYouTubeAdapter,
  resolveAllowedHostsForPlatform,
} from './adapters/platformAdapter';
import {
  SlidingRateLimiter,
  signOAuthState,
  signSessionToken,
  timingSafeEqualStrings,
  verifyMetaWebhookSignature,
  verifyOAuthState,
  verifySessionToken,
  verifyTikTokWebhookSignature,
} from './security';
import { LeadHunterStore } from './store';
import {
  calculateRecencyScore,
  evaluateCommentWindowStop,
  formatJakartaDateTime,
  parseRelativeTimestampText,
  sanitizeCsvCell,
  validatePublicPlatformUrl,
} from '../src/shared/scoring';
import type {
  AuthUser,
  BotSettingsConfig,
  LeadLifecycleStatus,
  ManualCapturePreview,
  PlatformCode,
  PlatformIntegrationOverview,
  UserRole,
  WorkerRecord,
} from '../src/shared/types';

interface AuthedRequest extends Request {
  authUser?: AuthUser;
  authWorker?: WorkerRecord;
  rawBody?: Buffer;
}

const VALID_PLATFORM_CODES: ReadonlySet<PlatformCode> = new Set([
  'youtube',
  'facebook',
  'instagram',
  'tiktok',
]);

function isPlatformCode(code: string): code is PlatformCode {
  return VALID_PLATFORM_CODES.has(code as PlatformCode);
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolvePublicBaseUrl(req: Request): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl) {
    try {
      return new URL(envUrl).origin;
    } catch {
      // Abaikan APP_URL tidak valid
    }
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'http';
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = forwardedHost || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`.replace(/\/$/, '');
}

function renderOAuthCallbackHtml(payload: {
  ok: boolean;
  platformCode: string;
  status: string;
  message: string;
}): string {
  const safeJson = JSON.stringify({
    type: 'OAUTH_PLATFORM_RESULT',
    ...payload,
  }).replace(/</g, '\\u003c');
  const titleText = payload.ok ? 'Koneksi Platform Berhasil' : 'Koneksi Platform Tidak Selesai';
  const escapedMsg = escapeHtmlText(payload.message);

  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${titleText}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0B1120; color: #F8FAFC; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 440px; width: 100%; background: #0F172A; border: 1px solid #1E293B; border-radius: 12px; padding: 24px; }
    h1 { font-size: 16px; margin: 0 0 8px; color: ${payload.ok ? '#34D399' : '#FBBF24'}; }
    p { font-size: 13px; color: #CBD5E1; line-height: 1.5; margin: 0 0 16px; }
    button { background: #C9A96E; color: #0B1120; border: 0; border-radius: 8px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${titleText} (${escapeHtmlText(payload.platformCode.toUpperCase())})</h1>
    <p>${escapedMsg}</p>
    <button type="button" onclick="window.close()">Tutup Jendela</button>
  </div>
  <script>
    (function () {
      var data = ${safeJson};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(data, '*');
        }
      } catch (e) {}
      setTimeout(function () { window.close(); }, 600);
    })();
  </script>
</body>
</html>`;
}

const VALID_LIFECYCLE_STATUSES: ReadonlySet<LeadLifecycleStatus> = new Set([
  'Baru',
  'Ditinjau',
  'Dihubungi Manual',
  'Potensial',
  'Tertarik',
  'Tidak Tertarik',
  'Konversi',
]);

interface WorkerCapturePayload {
  platformCode: string;
  newestSortVerified?: boolean;
  content: {
    externalId: string;
    url: string;
    title: string;
    caption?: string;
    publishedAt?: string | null;
    relevanceReason?: string;
  };
  comments: Array<{
    externalId: string;
    authorExternalId: string;
    authorDisplayName: string | null;
    authorProfileUrl: string | null;
    text: string;
    publishedAt: string | null;
    rawTimestampText?: string | null;
  }>;
}

function parsePaginationQuery(req: Request, defaultLimit = 200): { limit: number; offset: number } {
  const limitRaw = Number(req.query.limit);
  const offsetRaw = Number(req.query.offset);
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(500, Math.round(limitRaw)))
    : defaultLimit;
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.round(offsetRaw)) : 0;
  return { limit, offset };
}

function resolveAllowedOrigins(): Set<string> {
  const origins = new Set<string>([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://0.0.0.0:3000',
  ]);
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
      // Abaikan URL env tidak valid
    }
  }
  return origins;
}

export function createApiApp(store: LeadHunterStore): express.Express {
  const app = express();
  const allowedOrigins = resolveAllowedOrigins();

  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    const origin = req.headers.origin;
    if (origin && (allowedOrigins.has(origin) || req.headers.host && origin.endsWith(`://${req.headers.host}`))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(
    express.json({
      limit: '8mb',
      verify: (req, _res, buf) => {
        (req as AuthedRequest).rawBody = buf;
      },
    })
  );

  const authRateLimiter = new SlidingRateLimiter(25, 60_000);
  const checkAuthRateLimit = (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    if (!authRateLimiter.allow(key)) {
      res.status(429).json({
        error: 'Terlalu banyak percobaan autentikasi. Tunggu 1 menit lalu coba kembali.',
      });
      return;
    }
    next();
  };

  const apiMutationRateLimiter = new SlidingRateLimiter(60, 60_000);
  const checkApiMutationLimit = (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    if (!apiMutationRateLimiter.allow(key)) {
      res.status(429).json({
        error: 'Batas laju permintaan tercapai. Tunggu sebentar sebelum mencoba lagi.',
      });
      return;
    }
    next();
  };

  const requireAuth = (roles?: UserRole[]) => {
    return async (req: AuthedRequest, res: Response, next: NextFunction) => {
      try {
        const authHeader = req.headers.authorization;
        const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (!token) {
          res.status(401).json({ error: 'Sesi login diperlukan.' });
          return;
        }
        const tokenUser = verifySessionToken(token);
        if (!tokenUser) {
          res.status(401).json({ error: 'Token sesi tidak valid atau kedaluwarsa.' });
          return;
        }
        const activeUser = await store.getUserById(tokenUser.id);
        if (!activeUser || activeUser.status !== 'active') {
          res.status(401).json({ error: 'Akun tidak aktif atau sudah dinonaktifkan.' });
          return;
        }
        if (roles && !roles.includes(activeUser.role)) {
          res.status(403).json({ error: 'Role Anda tidak memiliki izin untuk aksi ini.' });
          return;
        }
        req.authUser = activeUser;
        next();
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Auth check error' });
      }
    };
  };

  const requireWorker = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Device token worker diperlukan.' });
      return;
    }
    const worker = await store.authenticateWorkerToken(token);
    if (!worker) {
      res.status(401).json({ error: 'Device token worker tidak valid atau sudah dicabut.' });
      return;
    }
    req.authWorker = worker;
    next();
  };

  const ingestWorkerCaptures = async (captures: WorkerCapturePayload[]) => {
    const [cfg, locs] = await Promise.all([store.getSettings(), store.listLocations()]);
    let savedComments = 0;

    for (const cap of captures) {
      if (!isPlatformCode(cap.platformCode) || !cap.content?.url || !cap.content?.externalId) continue;
      const allowedHosts = resolveAllowedHostsForPlatform(cap.platformCode);
      const urlCheck = validatePublicPlatformUrl(cap.content.url, allowedHosts);
      if (!urlCheck.valid || !urlCheck.normalizedUrl) continue;

      const normalizedComments = (Array.isArray(cap.comments) ? cap.comments : [])
        .filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0 && c.externalId)
        .map((c) => {
          const parsedIso =
            c.publishedAt ||
            (c.rawTimestampText ? parseRelativeTimestampText(c.rawTimestampText) : null);
          return {
            ...c,
            publishedAt: parsedIso,
          };
        });

      const windowResult = evaluateCommentWindowStop({
        comments: normalizedComments.map((c) => ({
          externalId: c.externalId,
          text: c.text,
          publishedAt: c.publishedAt,
        })),
        newestSortVerified: Boolean(cap.newestSortVerified),
        windowDays: cfg.commentWindowDays,
        maxComments: cfg.maxCommentsPerVideo,
      });

      const acceptedIds = new Set(windowResult.accepted.map((c) => c.externalId));
      const acceptedComments = normalizedComments.filter((c) => acceptedIds.has(c.externalId));

      for (const c of acceptedComments) {
        const latestCfg = await store.getSettings();
        const budgetExceeded =
          latestCfg.estimatedSpendIdr >= latestCfg.monthlyBudgetCapIdr ||
          latestCfg.estimatedSpendIdr >= latestCfg.dailyBudgetCapIdr;

        const analyzed = await analyzeCommentWithGeminiOrFallback({
          text: c.text,
          contentTitle: cap.content.title,
          publishedAt: c.publishedAt,
          locations: locs,
          weights: latestCfg.scoringWeights,
          greenThreshold: latestCfg.greenThreshold,
          modelVersion: latestCfg.aiModel,
          promptVersion: latestCfg.promptVersion,
          windowDays: latestCfg.commentWindowDays,
          budgetExceeded,
          lookupCache: (h) => store.lookupAiCache(h),
          saveCache: (h, r, cost, usage) => store.saveAiCache(h, r, cost, usage),
          onUsageRecorded: (cost) => store.recordAiUsage(cost),
        });

        await store.upsertAnalyzedCapture({
          platformCode: cap.platformCode,
          content: {
            externalId: cap.content.externalId,
            url: urlCheck.normalizedUrl,
            title: String(cap.content.title || urlCheck.normalizedUrl).slice(0, 300),
            caption: String(cap.content.caption ?? '').slice(0, 1000),
            publishedAt: cap.content.publishedAt ?? null,
            relevanceStatus: 'relevant',
            relevanceReason:
              cap.content.relevanceReason || 'Dikirim oleh Desktop Agent terotorisasi.',
          },
          comment: {
            externalId: c.externalId,
            authorExternalId: c.authorExternalId || `${cap.platformCode}-public-${c.externalId}`,
            authorDisplayName: c.authorDisplayName,
            authorProfileUrl: c.authorProfileUrl,
            text: c.text,
            publishedAt: c.publishedAt,
            timestampStatus: c.publishedAt ? 'verified' : 'timestamp_unknown',
            captureStatus: windowResult.captureStatus,
          },
          analysis: analyzed.result,
          explicitRegion: analyzed.result.locationEvidence || null,
          isDemo: false,
        });
        savedComments += 1;
      }
    }

    return savedComments;
  };

  const buildPlatformIntegrationOverviews = async (
    req: Request
  ): Promise<PlatformIntegrationOverview[]> => {
    const baseUrl = resolvePublicBaseUrl(req);
    const [platforms, connections, syncRuns] = await Promise.all([
      store.listPlatforms(),
      store.listPlatformConnections(),
      store.listPlatformSyncRuns(50),
    ]);

    const ytAdapter = getYouTubeAdapter();
    const ytKeyConfigured = Boolean(process.env.YOUTUBE_API_KEY?.trim());

    return platforms.map((platform) => {
      const code = (isPlatformCode(platform.code) ? platform.code : 'youtube') as PlatformCode;
      const storedConn = connections.find((c) => c.platformCode === code);
      const lastSyncRun = syncRuns.find((r) => r.platformCode === code) ?? null;

      if (code === 'youtube') {
        const reconciledStatus = ytKeyConfigured
          ? storedConn?.connectionStatus === 'ERROR'
            ? 'ERROR'
            : 'CONNECTED'
          : 'NEEDS_CONFIGURATION';

        return {
          platform,
          connection: storedConn
            ? {
                ...storedConn,
                connectionStatus: reconciledStatus,
                accountDisplayName: ytKeyConfigured
                  ? storedConn.accountDisplayName || 'YouTube Data API v3 (Server Key)'
                  : 'YouTube oEmbed & Desktop Agent',
                permissions: ytKeyConfigured
                  ? ['youtube.readonly', 'commentThreads.list', 'search.list']
                  : ['public_oembed', 'desktop_agent'],
              }
            : {
                id: `conn-${code}`,
                platformCode: code,
                externalAccountId: ytKeyConfigured ? 'youtube-data-api-v3' : null,
                accountDisplayName: ytKeyConfigured
                  ? 'YouTube Data API v3 (Server Key)'
                  : 'YouTube oEmbed & Desktop Agent',
                accountType: 'api_key',
                connectionStatus: reconciledStatus,
                permissions: ytKeyConfigured
                  ? ['youtube.readonly', 'commentThreads.list', 'search.list']
                  : ['public_oembed', 'desktop_agent'],
                connectedAt: null,
                expiresAt: null,
                lastVerifiedAt: null,
                lastError: null,
                hasEncryptedCredential: false,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
          oauthConfigured: ytKeyConfigured,
          webhookConfigured: false,
          requiredEnvVars: ['YOUTUBE_API_KEY'],
          requiredScopes: ['youtube.readonly'],
          oauthCallbackUrlHint: `${baseUrl}/api/integrations/youtube/oauth/callback`,
          webhookUrlHint: `${baseUrl}/api/webhooks/youtube`,
          captureModes: {
            officialApi: ytKeyConfigured,
            oauthApi: false,
            webhook: false,
            desktopAgent: true,
            manualCapture: true,
          },
          complianceNote: ytAdapter.getCapability().reason,
          lastSyncRun,
        };
      }

      const adapter = getIntegrationAdapter(code)!;
      const oauthConfigured = adapter.isOAuthConfigured();
      const webhookConfigured = adapter.isWebhookConfigured();

      let reconciledStatus = storedConn?.connectionStatus ?? 'NOT_CONNECTED';
      if (!oauthConfigured && !storedConn?.hasEncryptedCredential) {
        reconciledStatus = 'NEEDS_CONFIGURATION';
      } else if (oauthConfigured && reconciledStatus === 'NEEDS_CONFIGURATION') {
        reconciledStatus = 'NOT_CONNECTED';
      }

      return {
        platform,
        connection: storedConn
          ? {
              ...storedConn,
              connectionStatus: reconciledStatus,
            }
          : {
              id: `conn-${code}`,
              platformCode: code,
              externalAccountId: null,
              accountDisplayName: null,
              accountType: code === 'facebook' ? 'page' : code === 'instagram' ? 'business_creator' : 'tiktok_creator',
              connectionStatus: reconciledStatus,
              permissions: [],
              connectedAt: null,
              expiresAt: null,
              lastVerifiedAt: null,
              lastError: null,
              hasEncryptedCredential: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
        oauthConfigured,
        webhookConfigured,
        requiredEnvVars: adapter.requiredEnvVars,
        requiredScopes: adapter.requiredScopes,
        oauthCallbackUrlHint: `${baseUrl}/api/integrations/${code}/oauth/callback`,
        webhookUrlHint: `${baseUrl}/api/webhooks/${code}`,
        captureModes: {
          officialApi: oauthConfigured && code !== 'tiktok',
          oauthApi: oauthConfigured,
          webhook: webhookConfigured,
          desktopAgent: true,
          manualCapture: true,
        },
        complianceNote: adapter.getCapability().reason,
        lastSyncRun,
      };
    });
  };

  // ==================== HEALTH & AUTH ROUTES ====================
  app.get('/api/health', async (_req, res) => {
    const health = await store.checkDbHealth();
    res.status(health.dbOk ? 200 : 503).json({
      ok: health.dbOk,
      storageMode: health.storageMode,
      dbOk: health.dbOk,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/auth/status', async (_req, res) => {
    try {
      const status = await store.getAuthStatus();
      res.json({ ...status, storageMode: store.storageMode });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Server error' });
    }
  });

  app.post('/api/auth/bootstrap', checkAuthRateLimit, async (req, res) => {
    try {
      const { email, displayName, password } = req.body as {
        email?: string;
        displayName?: string;
        password?: string;
      };
      if (!email || !displayName || !password || password.length < 8) {
        res.status(400).json({
          error: 'Email, nama tampilan, dan password minimal 8 karakter wajib diisi.',
        });
        return;
      }
      const user = await store.bootstrapSuperAdmin({ email, displayName, password });
      const token = signSessionToken(user);
      res.status(201).json({ user, token });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bootstrap gagal' });
    }
  });

  app.post('/api/auth/login', checkAuthRateLimit, async (req, res) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) {
        res.status(400).json({ error: 'Email dan password wajib diisi.' });
        return;
      }
      const user = await store.authenticateUser(email, password);
      if (!user) {
        res.status(401).json({ error: 'Email atau password salah.' });
        return;
      }
      const token = signSessionToken(user);
      res.json({ user, token });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Login gagal' });
    }
  });

  app.post('/api/auth/logout', requireAuth(), async (req: AuthedRequest, res) => {
    if (req.authUser) {
      await store.addAuditLog(req.authUser.id, req.authUser.email, 'LOGOUT', 'users', req.authUser.id, {});
    }
    res.json({ ok: true });
  });

  app.post(
    '/api/auth/change-password',
    checkAuthRateLimit,
    requireAuth(),
    async (req: AuthedRequest, res) => {
      const { currentPassword, newPassword } = req.body as {
        currentPassword?: string;
        newPassword?: string;
      };
      if (!currentPassword || !newPassword || newPassword.length < 8) {
        res.status(400).json({
          error: 'Password saat ini dan password baru minimal 8 karakter wajib diisi.',
        });
        return;
      }
      const result = await store.changeUserPassword(
        req.authUser!.id,
        currentPassword,
        newPassword,
        req.authUser!.email
      );
      if (!result.ok) {
        res.status(400).json({ error: result.error || 'Gagal mengganti password.' });
        return;
      }
      res.json({ ok: true });
    }
  );

  app.get('/api/auth/me', requireAuth(), (req: AuthedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // ==================== USERS & RBAC ====================
  app.get('/api/users', requireAuth(['super_admin']), async (_req, res) => {
    res.json({ users: await store.listUsers() });
  });

  app.post('/api/users', requireAuth(['super_admin']), async (req: AuthedRequest, res) => {
    try {
      const { email, displayName, password, role } = req.body as {
        email?: string;
        displayName?: string;
        password?: string;
        role?: UserRole;
      };
      if (!email || !displayName || !password || password.length < 8) {
        res.status(400).json({ error: 'Data pengguna tidak lengkap (password min 8 karakter).' });
        return;
      }
      const safeRole: UserRole =
        role === 'super_admin' || role === 'operator' || role === 'viewer' ? role : 'operator';
      const user = await store.createUser({
        email,
        displayName,
        password,
        role: safeRole,
        actor: req.authUser!,
      });
      res.status(201).json({ user });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat akun' });
    }
  });

  app.patch('/api/users/:id', requireAuth(['super_admin']), async (req: AuthedRequest, res) => {
    try {
      const raw = (req.body ?? {}) as { role?: unknown; status?: unknown };
      const patch: { role?: UserRole; status?: 'active' | 'disabled' } = {};

      if (raw.role !== undefined) {
        if (raw.role !== 'super_admin' && raw.role !== 'operator' && raw.role !== 'viewer') {
          res.status(400).json({ error: 'Role tidak valid. Pilih super_admin, operator, atau viewer.' });
          return;
        }
        patch.role = raw.role;
      }
      if (raw.status !== undefined) {
        if (raw.status !== 'active' && raw.status !== 'disabled') {
          res.status(400).json({ error: 'Status akun harus active atau disabled.' });
          return;
        }
        patch.status = raw.status;
      }
      if (req.params.id === req.authUser!.id && (patch.role !== undefined || patch.status === 'disabled')) {
        res.status(400).json({ error: 'Super Admin tidak dapat mengubah role atau menonaktifkan akun sendiri.' });
        return;
      }

      const updated = await store.updateUser(req.params.id, patch, req.authUser!);
      if (!updated) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
        return;
      }
      res.json({ user: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui pengguna.' });
    }
  });

  // ==================== DASHBOARD ====================
  app.get('/api/dashboard/summary', requireAuth(), async (_req, res) => {
    res.json(await store.getDashboardSummary());
  });

  // ==================== KEYWORDS & SUGGESTIONS ====================
  app.get('/api/keywords', requireAuth(), async (_req, res) => {
    const [keywords, suggestions] = await Promise.all([
      store.listKeywords(),
      store.listKeywordSuggestions(),
    ]);
    res.json({ keywords, suggestions });
  });

  app.post(
    '/api/keywords',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const {
        phrase,
        category = 'properti',
        language = 'id',
        targetRegion = 'Pontianak',
        platformCode = 'youtube',
        priority = 5,
        approvalMode = 'approval',
        maxResults = 15,
        active = true,
      } = req.body as Record<string, unknown>;

      if (typeof phrase !== 'string' || phrase.trim().length < 2) {
        res.status(400).json({ error: 'Kata kunci minimal 2 karakter.' });
        return;
      }

      const keyword = await store.createKeyword(
        {
          phrase: phrase.trim(),
          category: String(category),
          language: String(language),
          targetRegion: String(targetRegion),
          platformCode: String(platformCode),
          priority: Math.max(1, Math.min(10, Number(priority) || 5)),
          approvalMode:
            approvalMode === 'manual' || approvalMode === 'auto' ? approvalMode : 'approval',
          maxResults: Math.max(1, Math.min(100, Number(maxResults) || 15)),
          active: Boolean(active),
        },
        req.authUser!
      );
      res.status(201).json({ keyword });
    }
  );

  app.patch(
    '/api/keywords/:id',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      const patch: Partial<{
        phrase: string;
        category: string;
        targetRegion: string;
        priority: number;
        approvalMode: 'manual' | 'approval' | 'auto';
        maxResults: number;
        active: boolean;
      }> = {};

      if (raw.phrase !== undefined) {
        if (typeof raw.phrase !== 'string' || raw.phrase.trim().length < 2) {
          res.status(400).json({ error: 'Kata kunci minimal 2 karakter.' });
          return;
        }
        patch.phrase = raw.phrase.trim().slice(0, 120);
      }
      if (raw.category !== undefined) {
        patch.category = String(raw.category).trim().slice(0, 50) || 'properti';
      }
      if (raw.targetRegion !== undefined) {
        patch.targetRegion = String(raw.targetRegion).trim().slice(0, 80) || 'Pontianak';
      }
      if (raw.priority !== undefined) {
        const prio = Number(raw.priority);
        if (!Number.isFinite(prio)) {
          res.status(400).json({ error: 'Prioritas harus berupa angka 1-10.' });
          return;
        }
        patch.priority = Math.max(1, Math.min(10, Math.round(prio)));
      }
      if (raw.approvalMode !== undefined) {
        if (raw.approvalMode !== 'manual' && raw.approvalMode !== 'approval' && raw.approvalMode !== 'auto') {
          res.status(400).json({ error: 'approvalMode harus manual, approval, atau auto.' });
          return;
        }
        patch.approvalMode = raw.approvalMode;
      }
      if (raw.maxResults !== undefined) {
        const mr = Number(raw.maxResults);
        if (!Number.isFinite(mr)) {
          res.status(400).json({ error: 'maxResults harus berupa angka.' });
          return;
        }
        patch.maxResults = Math.max(1, Math.min(100, Math.round(mr)));
      }
      if (raw.active !== undefined) {
        patch.active = Boolean(raw.active);
      }

      const updated = await store.updateKeyword(req.params.id, patch, req.authUser!);
      if (!updated) {
        res.status(404).json({ error: 'Kata kunci tidak ditemukan.' });
        return;
      }
      res.json({ keyword: updated });
    }
  );

  app.delete(
    '/api/keywords/:id',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const ok = await store.deleteKeyword(req.params.id, req.authUser!);
      if (!ok) {
        res.status(404).json({ error: 'Kata kunci tidak ditemukan.' });
        return;
      }
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/keywords/:id/suggest',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const kws = await store.listKeywords();
      const target = kws.find((k) => k.id === req.params.id);
      if (!target) {
        res.status(404).json({ error: 'Kata kunci tidak ditemukan.' });
        return;
      }
      if (target.approvalMode === 'manual') {
        res.status(400).json({
          error: 'Kata kunci ini disetel ke mode Manual. Ubah mode persetujuan untuk memakai usulan AI.',
        });
        return;
      }
      const cfg = await store.getSettings();
      const budgetExceeded =
        cfg.estimatedSpendIdr >= cfg.monthlyBudgetCapIdr ||
        cfg.estimatedSpendIdr >= cfg.dailyBudgetCapIdr;
      const { suggestions, modelUsed, estimatedCostIdr } = await suggestKeywordVariationsWithGemini({
        phrase: target.phrase,
        region: target.targetRegion,
        category: target.category,
        modelVersion: cfg.aiModel,
        budgetExceeded,
      });
      if (estimatedCostIdr > 0) {
        await store.recordAiUsage(estimatedCostIdr);
      }
      const saved = await store.saveKeywordSuggestions(
        target.id,
        suggestions,
        modelUsed,
        target.approvalMode === 'auto',
        req.authUser!
      );
      res.json({
        suggestions: saved,
        autoApproved: target.approvalMode === 'auto',
        estimatedCostIdr,
      });
    }
  );

  app.post(
    '/api/keywords/suggestions/:id/decision',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const { decision } = req.body as { decision?: 'approved' | 'rejected' };
      if (decision !== 'approved' && decision !== 'rejected') {
        res.status(400).json({ error: 'Keputusan harus approved atau rejected.' });
        return;
      }
      const updated = await store.decideKeywordSuggestion(req.params.id, decision, req.authUser!);
      if (!updated) {
        res.status(404).json({ error: 'Usulan kata kunci tidak ditemukan.' });
        return;
      }
      res.json({ suggestion: updated });
    }
  );

  // ==================== TARGET LOCATIONS ====================
  app.get('/api/locations', requireAuth(), async (_req, res) => {
    res.json({ locations: await store.listLocations() });
  });

  app.post(
    '/api/locations',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const { name, regionCode, synonyms, areaNotes = '', active = true } = req.body as {
        name?: string;
        regionCode?: string;
        synonyms?: string[];
        areaNotes?: string;
        active?: boolean;
      };
      if (!name || !regionCode) {
        res.status(400).json({ error: 'Nama wilayah dan kode wilayah wajib diisi.' });
        return;
      }
      const location = await store.createLocation(
        {
          name: name.trim(),
          regionCode: regionCode.trim().toUpperCase(),
          synonyms: Array.isArray(synonyms) ? synonyms.map((s) => String(s).trim()).filter(Boolean) : [],
          areaNotes: String(areaNotes),
          active: Boolean(active),
        },
        req.authUser!
      );
      res.status(201).json({ location });
    }
  );

  app.patch(
    '/api/locations/:id',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const raw = (req.body ?? {}) as Record<string, unknown>;
      const patch: Partial<{
        name: string;
        regionCode: string;
        synonyms: string[];
        areaNotes: string;
        active: boolean;
      }> = {};

      if (raw.name !== undefined) {
        if (typeof raw.name !== 'string' || raw.name.trim().length < 2) {
          res.status(400).json({ error: 'Nama wilayah minimal 2 karakter.' });
          return;
        }
        patch.name = raw.name.trim().slice(0, 80);
      }
      if (raw.regionCode !== undefined) {
        if (typeof raw.regionCode !== 'string' || raw.regionCode.trim().length < 2) {
          res.status(400).json({ error: 'Kode wilayah minimal 2 karakter.' });
          return;
        }
        patch.regionCode = raw.regionCode.trim().toUpperCase().slice(0, 16);
      }
      if (raw.synonyms !== undefined) {
        if (!Array.isArray(raw.synonyms)) {
          res.status(400).json({ error: 'Sinonim wilayah harus berupa daftar teks.' });
          return;
        }
        patch.synonyms = raw.synonyms
          .map((s) => String(s).trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 50);
      }
      if (raw.areaNotes !== undefined) {
        patch.areaNotes = String(raw.areaNotes).trim().slice(0, 240);
      }
      if (raw.active !== undefined) {
        patch.active = Boolean(raw.active);
      }

      const updated = await store.updateLocation(req.params.id, patch, req.authUser!);
      if (!updated) {
        res.status(404).json({ error: 'Wilayah tidak ditemukan.' });
        return;
      }
      res.json({ location: updated });
    }
  );

  app.delete(
    '/api/locations/:id',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const ok = await store.deleteLocation(req.params.id, req.authUser!);
      if (!ok) {
        res.status(404).json({ error: 'Wilayah tidak ditemukan.' });
        return;
      }
      res.json({ ok: true });
    }
  );

  // ==================== PLATFORMS & COMPLIANT PUBLIC URL INSPECTOR ====================
  app.get('/api/platforms', requireAuth(), async (_req, res) => {
    res.json({ platforms: await store.listPlatforms() });
  });

  app.patch(
    '/api/platforms/:code',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      try {
        const { enabled } = req.body as { enabled?: boolean };
        const updated = await store.togglePlatform(
          req.params.code,
          Boolean(enabled),
          req.authUser!
        );
        if (!updated) {
          res.status(404).json({ error: 'Platform tidak ditemukan.' });
          return;
        }
        res.json({ platform: updated });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengubah platform' });
      }
    }
  );

  app.post(
    '/api/platforms/:code/inspect-url',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const adapter = getPlatformAdapter(req.params.code);
      if (!adapter) {
        res.status(404).json({ error: 'Adapter platform tidak ditemukan.' });
        return;
      }
      const { url, fetchComments } = req.body as { url?: string; fetchComments?: boolean };
      if (!url) {
        res.status(400).json({ error: 'URL publik wajib diisi.' });
        return;
      }

      const inspectRes = await adapter.inspectPublicUrl(url);
      if (inspectRes.status !== 'OK' || inspectRes.items.length === 0) {
        res.json({
          status: inspectRes.status,
          reason: inspectRes.reason,
          content: null,
          commentsImported: 0,
        });
        return;
      }

      const item = inspectRes.items[0];
      let commentsImported = 0;
      let commentReason = 'Metadata konten tersimpan.';

      if (fetchComments) {
        const cfg = await store.getSettings();
        const locs = await store.listLocations();
        const cmtRes = await adapter.fetchAccessibleComments({
          contentExternalId: item.externalId,
          contentUrl: item.url,
          maxComments: cfg.maxCommentsPerVideo,
          windowDays: cfg.commentWindowDays,
        });
        commentReason = cmtRes.reason;

        for (const c of cmtRes.comments) {
          const latestCfg = await store.getSettings();
          const budgetExceeded =
            latestCfg.estimatedSpendIdr >= latestCfg.monthlyBudgetCapIdr ||
            latestCfg.estimatedSpendIdr >= latestCfg.dailyBudgetCapIdr;
          const analyzed = await analyzeCommentWithGeminiOrFallback({
            text: c.text,
            contentTitle: item.title,
            publishedAt: c.publishedAt,
            locations: locs,
            weights: latestCfg.scoringWeights,
            greenThreshold: latestCfg.greenThreshold,
            modelVersion: latestCfg.aiModel,
            promptVersion: latestCfg.promptVersion,
            windowDays: latestCfg.commentWindowDays,
            budgetExceeded,
            lookupCache: (h) => store.lookupAiCache(h),
            saveCache: (h, r, cost, usage) => store.saveAiCache(h, r, cost, usage),
            onUsageRecorded: (cost) => store.recordAiUsage(cost),
          });
          await store.upsertAnalyzedCapture({
            platformCode: adapter.code,
            content: {
              externalId: item.externalId,
              url: item.url,
              title: item.title,
              caption: item.caption,
              publishedAt: item.publishedAt,
              relevanceStatus: 'relevant',
              relevanceReason: 'Ditambahkan melalui inspeksi tautan publik resmi.',
            },
            comment: {
              externalId: c.externalId,
              authorExternalId: c.authorExternalId,
              authorDisplayName: c.authorDisplayName,
              authorProfileUrl: c.authorProfileUrl,
              text: c.text,
              publishedAt: c.publishedAt,
              timestampStatus: c.publishedAt ? 'verified' : 'timestamp_unknown',
              captureStatus: cmtRes.captureStatus,
            },
            analysis: analyzed.result,
            explicitRegion: analyzed.result.locationEvidence || null,
            isDemo: false,
          });
          commentsImported += 1;
        }
      }

      await store.addAuditLog(
        req.authUser!.id,
        req.authUser!.email,
        'INSPECT_PUBLIC_URL',
        'contents',
        item.externalId,
        { platformCode: adapter.code, commentsImported }
      );

      res.json({
        status: 'OK',
        reason: commentReason,
        content: item,
        commentsImported,
      });
    }
  );

  // ==================== INTEGRASI 4 PLATFORM, OAUTH, WEBHOOK, & HYBRID MANUAL CAPTURE ====================
  app.get('/api/integrations', requireAuth(), async (req, res) => {
    try {
      const [integrations, syncRuns, webhookEvents, manualSessions] = await Promise.all([
        buildPlatformIntegrationOverviews(req),
        store.listPlatformSyncRuns(30),
        store.listWebhookEvents(30),
        store.listManualCaptureSessions(30),
      ]);
      res.json({
        integrations,
        syncRuns,
        webhookEvents,
        manualSessions,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memuat status integrasi.' });
    }
  });

  app.get(
    '/api/integrations/:platform/oauth/url',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const platform = req.params.platform.toLowerCase();
      if (!isPlatformCode(platform)) {
        res.status(404).json({ error: 'Platform tidak dikenal.' });
        return;
      }
      if (platform === 'youtube') {
        res.status(400).json({
          error:
            'YouTube memakai Server API Key resmi (YOUTUBE_API_KEY) + Desktop Agent, bukan popup OAuth halaman.',
        });
        return;
      }

      const adapter = getIntegrationAdapter(platform)!;
      if (!adapter.isOAuthConfigured()) {
        res.status(503).json({
          code: 'NEEDS_CONFIGURATION',
          requiredEnvVars: adapter.requiredEnvVars,
          error: `Kredensial server belum dikonfigurasi (${adapter.requiredEnvVars.join(', ')}). Gunakan Hybrid Manual Capture atau lengkapi environment server.`,
        });
        return;
      }

      const redirectUri = `${resolvePublicBaseUrl(req)}/api/integrations/${platform}/oauth/callback`;
      const built = adapter.buildOAuthAuthorizeUrl({
        redirectUri,
        state: 'pending',
      });
      const signedState = signOAuthState({
        platformCode: platform,
        userId: req.authUser!.id,
        codeVerifier: built.codeVerifier,
      });
      const finalUrl = new URL(built.url);
      finalUrl.searchParams.set('state', signedState);

      res.json({
        authUrl: finalUrl.toString(),
        redirectUri,
        requiredScopes: adapter.requiredScopes,
      });
    }
  );

  app.get(
    ['/api/integrations/:platform/oauth/callback', '/api/integrations/:platform/oauth/callback/'],
    async (req, res) => {
      const platform = req.params.platform.toLowerCase();
      if (!isPlatformCode(platform) || platform === 'youtube') {
        res
          .status(404)
          .type('text/html')
          .send(
            renderOAuthCallbackHtml({
              ok: false,
              platformCode: platform,
              status: 'ERROR',
              message: 'Callback OAuth tidak tersedia untuk platform ini.',
            })
          );
        return;
      }

      const errorParam = typeof req.query.error === 'string' ? req.query.error : '';
      const errorDesc =
        typeof req.query.error_description === 'string' ? req.query.error_description : '';
      if (errorParam) {
        res
          .status(400)
          .type('text/html')
          .send(
            renderOAuthCallbackHtml({
              ok: false,
              platformCode: platform,
              status: 'DISCONNECTED',
              message: errorDesc || `Otorisasi OAuth dibatalkan atau ditolak (${errorParam}).`,
            })
          );
        return;
      }

      const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
      const stateStr = typeof req.query.state === 'string' ? req.query.state.trim() : '';
      const verifiedState = stateStr ? verifyOAuthState(stateStr, platform) : null;

      if (!code || !verifiedState) {
        res
          .status(400)
          .type('text/html')
          .send(
            renderOAuthCallbackHtml({
              ok: false,
              platformCode: platform,
              status: 'ERROR',
              message: 'Parameter state atau kode otorisasi OAuth tidak valid atau sudah kedaluwarsa.',
            })
          );
        return;
      }

      const adapter = getIntegrationAdapter(platform)!;
      try {
        const redirectUri = `${resolvePublicBaseUrl(req)}/api/integrations/${platform}/oauth/callback`;
        const exchange = await adapter.exchangeOAuthCode({
          code,
          redirectUri,
          codeVerifier: verifiedState.codeVerifier,
        });

        await store.upsertPlatformConnection({
          platformCode: platform,
          externalAccountId: exchange.externalAccountId,
          accountDisplayName: exchange.accountDisplayName,
          accountType: exchange.accountType,
          connectionStatus: exchange.connectionStatus,
          permissions: exchange.permissions,
          connectedAt: new Date().toISOString(),
          expiresAt: exchange.expiresAt,
          lastVerifiedAt: new Date().toISOString(),
          lastError: exchange.lastError,
          accessToken: exchange.accessToken,
          refreshToken: exchange.refreshToken,
        });

        await store.addAuditLog(
          verifiedState.userId,
          null,
          'OAUTH_CONNECT_PLATFORM',
          'platform_connections',
          platform,
          {
            connectionStatus: exchange.connectionStatus,
            accountDisplayName: exchange.accountDisplayName,
            permissions: exchange.permissions,
          }
        );

        res
          .status(200)
          .type('text/html')
          .send(
            renderOAuthCallbackHtml({
              ok: exchange.connectionStatus === 'CONNECTED',
              platformCode: platform,
              status: exchange.connectionStatus,
              message:
                exchange.lastError ||
                `Berhasil menghubungkan ${adapter.displayName} (${exchange.accountDisplayName || 'Akun terotorisasi'}).`,
            })
          );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Gagal menukar kode OAuth.';
        await store.upsertPlatformConnection({
          platformCode: platform,
          connectionStatus: 'ERROR',
          lastVerifiedAt: new Date().toISOString(),
          lastError: errMsg,
        });
        res
          .status(400)
          .type('text/html')
          .send(
            renderOAuthCallbackHtml({
              ok: false,
              platformCode: platform,
              status: 'ERROR',
              message: errMsg,
            })
          );
      }
    }
  );

  app.post(
    '/api/integrations/:platform/test',
    checkApiMutationLimit,
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const platform = req.params.platform.toLowerCase();
      if (!isPlatformCode(platform)) {
        res.status(404).json({ error: 'Platform tidak dikenal.' });
        return;
      }

      if (platform === 'youtube') {
        const result = await getYouTubeAdapter().testApiKeyConnection();
        const conn = await store.upsertPlatformConnection({
          platformCode: 'youtube',
          externalAccountId: result.externalAccountId,
          accountDisplayName: result.accountDisplayName,
          accountType: result.accountType,
          connectionStatus: result.connectionStatus,
          permissions: result.permissions,
          connectedAt: result.ok ? new Date().toISOString() : undefined,
          lastVerifiedAt: new Date().toISOString(),
          lastError: result.ok ? null : result.message,
        });
        await store.addAuditLog(
          req.authUser!.id,
          req.authUser!.email,
          'TEST_PLATFORM_CONNECTION',
          'platform_connections',
          'youtube',
          { ok: result.ok, status: result.connectionStatus }
        );
        res.json({ ok: result.ok, testResult: result, connection: conn });
        return;
      }

      const adapter = getIntegrationAdapter(platform)!;
      const cred = await store.getDecryptedPlatformCredential(platform);
      if (!cred) {
        const status = adapter.isOAuthConfigured() ? 'NOT_CONNECTED' : 'NEEDS_CONFIGURATION';
        const message = adapter.isOAuthConfigured()
          ? `OAuth server ${adapter.displayName} siap, tetapi akun belum dihubungkan. Klik "Hubungkan OAuth" atau gunakan Hybrid Manual Capture.`
          : `Variabel ${adapter.requiredEnvVars.join(', ')} belum dikonfigurasi di server.`;
        const conn = await store.upsertPlatformConnection({
          platformCode: platform,
          connectionStatus: status,
          lastVerifiedAt: new Date().toISOString(),
          lastError: message,
        });
        res.json({
          ok: false,
          testResult: {
            ok: false,
            connectionStatus: status,
            externalAccountId: conn.externalAccountId,
            accountDisplayName: conn.accountDisplayName,
            accountType: conn.accountType,
            permissions: conn.permissions,
            message,
          },
          connection: conn,
        });
        return;
      }

      const result = await adapter.testConnectionWithToken(cred.accessToken);
      const conn = await store.upsertPlatformConnection({
        platformCode: platform,
        externalAccountId: result.externalAccountId,
        accountDisplayName: result.accountDisplayName,
        accountType: result.accountType,
        connectionStatus: result.connectionStatus,
        permissions: result.permissions,
        lastVerifiedAt: new Date().toISOString(),
        lastError: result.ok ? null : result.message,
      });

      await store.addAuditLog(
        req.authUser!.id,
        req.authUser!.email,
        'TEST_PLATFORM_CONNECTION',
        'platform_connections',
        platform,
        { ok: result.ok, status: result.connectionStatus }
      );
      res.json({ ok: result.ok, testResult: result, connection: conn });
    }
  );

  app.post(
    '/api/integrations/:platform/disconnect',
    checkApiMutationLimit,
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const platform = req.params.platform.toLowerCase();
      if (!isPlatformCode(platform)) {
        res.status(404).json({ error: 'Platform tidak dikenal.' });
        return;
      }
      const conn = await store.disconnectPlatformConnection(platform, req.authUser!);
      res.json({ ok: true, connection: conn });
    }
  );

  app.post(
    '/api/integrations/:platform/sync',
    checkApiMutationLimit,
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const platform = req.params.platform.toLowerCase();
      if (!isPlatformCode(platform)) {
        res.status(404).json({ error: 'Platform tidak dikenal.' });
        return;
      }
      const { targetObjectId = '' } = (req.body ?? {}) as { targetObjectId?: string };
      const conn = await store.getPlatformConnection(platform);
      const syncRun = await store.createPlatformSyncRun({
        platformCode: platform,
        connectionId: conn?.id ?? null,
        syncMethod: platform === 'youtube' ? 'official_api' : 'oauth_graph_api',
      });

      const [cfg, locs] = await Promise.all([store.getSettings(), store.listLocations()]);

      if (platform === 'youtube') {
        const apiKey = process.env.YOUTUBE_API_KEY?.trim();
        if (!apiKey) {
          const finished = await store.finishPlatformSyncRun(syncRun.id, {
            status: 'failed',
            itemsReceived: 0,
            itemsSaved: 0,
            errorMessage: 'YOUTUBE_API_KEY belum disetel. Gunakan Desktop Agent atau Hybrid Manual Capture.',
          });
          res.status(503).json({
            error: 'YOUTUBE_API_KEY belum disetel di server.',
            syncRun: finished,
          });
          return;
        }

        const rawTarget = targetObjectId.trim();
        const videoId =
          extractYouTubeVideoId(rawTarget) ||
          (/^[a-zA-Z0-9_-]{6,20}$/.test(rawTarget) ? rawTarget : null);

        if (!videoId) {
          const finished = await store.finishPlatformSyncRun(syncRun.id, {
            status: 'failed',
            itemsReceived: 0,
            itemsSaved: 0,
            errorMessage: 'Masukkan URL atau ID video YouTube yang valid untuk sinkronisasi langsung.',
          });
          res.status(400).json({
            error: 'Masukkan URL atau ID video YouTube yang valid untuk sinkronisasi.',
            syncRun: finished,
          });
          return;
        }

        const ytAdapter = getYouTubeAdapter();
        const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
        const [metaRes, cmtRes] = await Promise.all([
          ytAdapter.inspectPublicUrl(videoUrl),
          ytAdapter.fetchAccessibleComments({
            contentExternalId: videoId,
            contentUrl: videoUrl,
            maxComments: cfg.maxCommentsPerVideo,
            windowDays: cfg.commentWindowDays,
          }),
        ]);

        const videoMeta = metaRes.items[0] ?? {
          externalId: videoId,
          url: videoUrl,
          title: videoUrl,
          caption: '',
          publishedAt: null,
        };

        let saved = 0;
        for (const c of cmtRes.comments) {
          const latestCfg = await store.getSettings();
          const budgetExceeded =
            latestCfg.estimatedSpendIdr >= latestCfg.monthlyBudgetCapIdr ||
            latestCfg.estimatedSpendIdr >= latestCfg.dailyBudgetCapIdr;
          const analyzed = await analyzeCommentWithGeminiOrFallback({
            text: c.text,
            contentTitle: videoMeta.title,
            publishedAt: c.publishedAt,
            locations: locs,
            weights: latestCfg.scoringWeights,
            greenThreshold: latestCfg.greenThreshold,
            modelVersion: latestCfg.aiModel,
            promptVersion: latestCfg.promptVersion,
            windowDays: latestCfg.commentWindowDays,
            budgetExceeded,
            lookupCache: (h) => store.lookupAiCache(h),
            saveCache: (h, r, cost, usage) => store.saveAiCache(h, r, cost, usage),
            onUsageRecorded: (cost) => store.recordAiUsage(cost),
          });
          await store.upsertAnalyzedCapture({
            platformCode: 'youtube',
            content: {
              externalId: videoMeta.externalId,
              url: videoMeta.url,
              title: videoMeta.title,
              caption: videoMeta.caption,
              publishedAt: videoMeta.publishedAt,
              relevanceStatus: 'relevant',
              relevanceReason: 'Disinkronkan melalui YouTube Data API v3.',
            },
            comment: {
              externalId: c.externalId,
              authorExternalId: c.authorExternalId,
              authorDisplayName: c.authorDisplayName,
              authorProfileUrl: c.authorProfileUrl,
              text: c.text,
              publishedAt: c.publishedAt,
              timestampStatus: c.publishedAt ? 'verified' : 'timestamp_unknown',
              captureStatus: cmtRes.captureStatus,
            },
            analysis: analyzed.result,
            explicitRegion: analyzed.result.locationEvidence || null,
            isDemo: false,
          });
          saved += 1;
        }

        const finished = await store.finishPlatformSyncRun(syncRun.id, {
          status: cmtRes.status === 'OK' ? 'completed' : cmtRes.status === 'PARTIAL' ? 'partial' : 'failed',
          itemsReceived: cmtRes.comments.length,
          itemsSaved: saved,
          errorMessage: cmtRes.status === 'UNAVAILABLE' ? cmtRes.reason : null,
        });
        res.json({ ok: cmtRes.status !== 'UNAVAILABLE', message: cmtRes.reason, syncRun: finished });
        return;
      }

      const adapter = getIntegrationAdapter(platform)!;
      const cred = await store.getDecryptedPlatformCredential(platform);
      if (!cred || !conn || conn.connectionStatus !== 'CONNECTED') {
        const msg = `${adapter.displayName} belum berstatus CONNECTED via OAuth. Hubungkan OAuth terlebih dahulu atau gunakan Hybrid Manual Capture.`;
        const finished = await store.finishPlatformSyncRun(syncRun.id, {
          status: 'failed',
          itemsReceived: 0,
          itemsSaved: 0,
          errorMessage: msg,
        });
        res.status(400).json({ error: msg, syncRun: finished });
        return;
      }

      if (!targetObjectId.trim()) {
        const msg = `Masukkan Target Object / Post / Media ID ${adapter.displayName} yang ingin disinkronkan.`;
        const finished = await store.finishPlatformSyncRun(syncRun.id, {
          status: 'failed',
          itemsReceived: 0,
          itemsSaved: 0,
          errorMessage: msg,
        });
        res.status(400).json({ error: msg, syncRun: finished });
        return;
      }

      const cmtRes = await adapter.fetchAuthorizedComments({
        accessToken: cred.accessToken,
        targetObjectId: targetObjectId.trim(),
        maxComments: cfg.maxCommentsPerVideo,
        windowDays: cfg.commentWindowDays,
      });

      let saved = 0;
      const contentUrl =
        platform === 'facebook'
          ? `https://www.facebook.com/${encodeURIComponent(targetObjectId.trim())}`
          : platform === 'instagram'
            ? `https://www.instagram.com/`
            : `https://www.tiktok.com/`;

      for (const c of cmtRes.comments) {
        const latestCfg = await store.getSettings();
        const budgetExceeded =
          latestCfg.estimatedSpendIdr >= latestCfg.monthlyBudgetCapIdr ||
          latestCfg.estimatedSpendIdr >= latestCfg.dailyBudgetCapIdr;
        const analyzed = await analyzeCommentWithGeminiOrFallback({
          text: c.text,
          contentTitle: `${adapter.displayName} Object ${targetObjectId.trim()}`,
          publishedAt: c.publishedAt,
          locations: locs,
          weights: latestCfg.scoringWeights,
          greenThreshold: latestCfg.greenThreshold,
          modelVersion: latestCfg.aiModel,
          promptVersion: latestCfg.promptVersion,
          windowDays: latestCfg.commentWindowDays,
          budgetExceeded,
          lookupCache: (h) => store.lookupAiCache(h),
          saveCache: (h, r, cost, usage) => store.saveAiCache(h, r, cost, usage),
          onUsageRecorded: (cost) => store.recordAiUsage(cost),
        });
        await store.upsertAnalyzedCapture({
          platformCode: platform,
          content: {
            externalId: targetObjectId.trim(),
            url: contentUrl,
            title: `${adapter.displayName} Post/Media ${targetObjectId.trim()}`,
            caption: '',
            publishedAt: null,
            relevanceStatus: 'relevant',
            relevanceReason: `Disinkronkan via OAuth Graph API ${adapter.displayName}.`,
          },
          comment: {
            externalId: c.externalId,
            authorExternalId: c.authorExternalId,
            authorDisplayName: c.authorDisplayName,
            authorProfileUrl: c.authorProfileUrl,
            text: c.text,
            publishedAt: c.publishedAt,
            timestampStatus: c.publishedAt ? 'verified' : 'timestamp_unknown',
            captureStatus: cmtRes.captureStatus,
          },
          analysis: analyzed.result,
          explicitRegion: analyzed.result.locationEvidence || null,
          isDemo: false,
        });
        saved += 1;
      }

      const syncStatus =
        cmtRes.status === 'OK' ? 'completed' : cmtRes.status === 'PARTIAL' ? 'partial' : 'failed';
      const finished = await store.finishPlatformSyncRun(syncRun.id, {
        status: syncStatus,
        itemsReceived: cmtRes.comments.length,
        itemsSaved: saved,
        errorMessage: syncStatus === 'failed' ? cmtRes.reason : null,
      });

      if (syncStatus === 'failed') {
        res.status(400).json({ error: cmtRes.reason, syncRun: finished });
        return;
      }

      res.json({ ok: true, message: cmtRes.reason, savedComments: saved, syncRun: finished });
    }
  );

  // Meta Webhook Verification Challenge (Facebook & Instagram)
  app.get('/api/webhooks/:platform', (req, res) => {
    const platform = req.params.platform.toLowerCase();
    if (platform !== 'facebook' && platform !== 'instagram') {
      res.status(404).json({ error: 'Endpoint challenge webhook hanya untuk Facebook/Instagram.' });
      return;
    }
    const configuredVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN?.trim() || '';
    if (!configuredVerifyToken) {
      res.status(503).json({ error: 'META_WEBHOOK_VERIFY_TOKEN belum dikonfigurasi di server.' });
      return;
    }
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : '';
    const verifyToken =
      typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : '';
    const challenge =
      typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : '';

    if (
      mode === 'subscribe' &&
      challenge &&
      timingSafeEqualStrings(verifyToken, configuredVerifyToken)
    ) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.status(403).json({ error: 'Verifikasi token webhook gagal.' });
  });

  // Webhook Event Ingestion dengan Verifikasi HMAC Signature
  app.post('/api/webhooks/:platform', async (req: AuthedRequest, res) => {
    const platform = req.params.platform.toLowerCase();
    if (platform !== 'facebook' && platform !== 'instagram' && platform !== 'tiktok') {
      res.status(404).json({ error: 'Webhook tidak tersedia untuk platform ini.' });
      return;
    }

    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const adapter = getIntegrationAdapter(platform)!;

    if (platform === 'facebook' || platform === 'instagram') {
      const secret =
        platform === 'instagram'
          ? process.env.INSTAGRAM_APP_SECRET?.trim() || process.env.META_APP_SECRET?.trim() || ''
          : process.env.META_APP_SECRET?.trim() || '';
      if (!secret) {
        res.status(503).json({ error: 'App secret webhook Meta belum disetel di server.' });
        return;
      }
      const sigHeader = req.header('x-hub-signature-256');
      if (!verifyMetaWebhookSignature(rawBody, sigHeader, secret)) {
        res.status(401).json({ error: 'Signature X-Hub-Signature-256 webhook tidak valid.' });
        return;
      }
    } else {
      const secret = process.env.TIKTOK_CLIENT_SECRET?.trim() || '';
      if (!secret) {
        res.status(503).json({ error: 'TIKTOK_CLIENT_SECRET belum disetel di server.' });
        return;
      }
      const sigHeader = req.header('tiktok-signature') || req.header('x-tiktok-signature');
      if (!verifyTikTokWebhookSignature(rawBody, sigHeader, secret)) {
        res.status(401).json({ error: 'Signature webhook TikTok tidak valid.' });
        return;
      }
    }

    const bodyObj =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const events = adapter.parseWebhookEvents(bodyObj);
    let insertedCount = 0;

    for (const ev of events) {
      const saved = await store.recordWebhookEvent({
        platformCode: platform,
        externalEventId: ev.externalEventId,
        eventType: ev.eventType,
        payload: ev.payload,
        processingStatus: 'processed',
      });
      if (saved.inserted) insertedCount += 1;
    }

    res.status(200).json({
      ok: true,
      received: events.length,
      inserted: insertedCount,
    });
  });

  // Hybrid Manual Capture Sessions (4 Platform: Preview + Explicit User Approval + Save)
  app.get('/api/manual-captures/sessions', requireAuth(), async (_req, res) => {
    res.json({ sessions: await store.listManualCaptureSessions(50) });
  });

  app.post(
    '/api/manual-captures/preview',
    checkApiMutationLimit,
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const { platformCode, sourceUrl, notes = '' } = (req.body ?? {}) as {
        platformCode?: string;
        sourceUrl?: string;
        notes?: string;
      };
      const cleanPlatform = (platformCode || '').toLowerCase();
      if (!isPlatformCode(cleanPlatform)) {
        res.status(400).json({ error: 'Platform tidak valid. Pilih youtube, facebook, instagram, atau tiktok.' });
        return;
      }
      if (!sourceUrl || typeof sourceUrl !== 'string') {
        res.status(400).json({ error: 'URL sumber wajib diisi.' });
        return;
      }

      const urlCheck = validatePublicPlatformUrl(
        sourceUrl,
        resolveAllowedHostsForPlatform(cleanPlatform)
      );
      if (!urlCheck.valid || !urlCheck.normalizedUrl) {
        res.status(400).json({ error: urlCheck.reason || 'URL tidak lolos validasi domain platform.' });
        return;
      }

      const adapter = getPlatformAdapter(cleanPlatform)!;
      const inspectRes = await adapter.inspectPublicUrl(urlCheck.normalizedUrl);
      const firstItem = inspectRes.status === 'OK' ? inspectRes.items[0] : undefined;

      const fallbackId = `${cleanPlatform}_${crypto
        .createHash('sha1')
        .update(urlCheck.normalizedUrl)
        .digest('hex')
        .slice(0, 14)}`;

      const session = await store.createManualCaptureSession({
        platformCode: cleanPlatform,
        sourceUrl: urlCheck.normalizedUrl,
        status: 'previewed',
        notes: String(notes || '').slice(0, 300),
      });

      const preview: ManualCapturePreview = {
        sessionId: session.id,
        platformCode: cleanPlatform,
        normalizedUrl: urlCheck.normalizedUrl,
        externalId: firstItem?.externalId || fallbackId,
        title:
          firstItem?.title ||
          `Sesi Capture Manual ${adapter.displayName} (${new URL(urlCheck.normalizedUrl).pathname.slice(0, 48) || '/'})`,
        caption: firstItem?.caption || '',
        authorHandle: null,
        publishedAt: firstItem?.publishedAt ?? null,
        previewMethod:
          firstItem !== undefined
            ? cleanPlatform === 'youtube' && process.env.YOUTUBE_API_KEY?.trim()
              ? 'official_api'
              : 'oembed_public'
            : 'domain_verified_manual',
        complianceNotice:
          inspectRes.status === 'OK'
            ? `${inspectRes.reason} Pastikan hanya komentar publik yang dianalisis dengan persetujuan Anda.`
            : `${inspectRes.reason} Sistem tidak melakukan login otomatis/bypass anti-bot; centang persetujuan sebelum menyimpan komentar.`,
        requiresManualEntry:
          cleanPlatform !== 'youtube' || !Boolean(process.env.YOUTUBE_API_KEY?.trim()),
      };

      res.json({ preview, session });
    }
  );

  app.post(
    '/api/manual-captures/sessions',
    checkApiMutationLimit,
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const body = (req.body ?? {}) as {
        sessionId?: string;
        platformCode?: string;
        sourceUrl?: string;
        externalId?: string;
        contentTitle?: string;
        contentCaption?: string;
        notes?: string;
        userApproved?: boolean;
        comments?: Array<{
          authorDisplayName?: string;
          authorProfileUrl?: string | null;
          text?: string;
          rawTimestampText?: string | null;
          publishedAt?: string | null;
        }>;
      };

      if (body.userApproved !== true) {
        res.status(400).json({
          error:
            'Persetujuan eksplisit pengguna wajib dicentang (userApproved=true) sebelum menyimpan sesi capture manual.',
        });
        return;
      }

      const cleanPlatform = (body.platformCode || '').toLowerCase();
      if (!isPlatformCode(cleanPlatform)) {
        res.status(400).json({ error: 'Platform tidak valid.' });
        return;
      }
      if (!body.sourceUrl || typeof body.sourceUrl !== 'string') {
        res.status(400).json({ error: 'URL sumber wajib diisi.' });
        return;
      }

      const urlCheck = validatePublicPlatformUrl(
        body.sourceUrl,
        resolveAllowedHostsForPlatform(cleanPlatform)
      );
      if (!urlCheck.valid || !urlCheck.normalizedUrl) {
        res.status(400).json({ error: urlCheck.reason || 'URL sumber ditolak validasi domain.' });
        return;
      }

      const rawComments = Array.isArray(body.comments) ? body.comments.slice(0, 50) : [];
      const cleanComments = rawComments.filter(
        (c) => c && typeof c.text === 'string' && c.text.trim().length > 0
      );
      if (cleanComments.length === 0) {
        res.status(400).json({ error: 'Minimal 1 teks komentar wajib diisi untuk dianalisis.' });
        return;
      }

      const [cfg, locs] = await Promise.all([store.getSettings(), store.listLocations()]);
      const contentExternalId =
        (body.externalId && body.externalId.trim().slice(0, 80)) ||
        `${cleanPlatform}_${crypto
          .createHash('sha1')
          .update(urlCheck.normalizedUrl)
          .digest('hex')
          .slice(0, 14)}`;

      const conn = await store.getPlatformConnection(cleanPlatform);
      const syncRun = await store.createPlatformSyncRun({
        platformCode: cleanPlatform,
        connectionId: conn?.id ?? null,
        syncMethod: 'manual_capture',
      });

      let savedComments = 0;
      for (const item of cleanComments) {
        const text = item.text!.trim();
        const publishedAt =
          item.publishedAt ||
          (item.rawTimestampText ? parseRelativeTimestampText(item.rawTimestampText) : null);

        const latestCfg = await store.getSettings();
        const budgetExceeded =
          latestCfg.estimatedSpendIdr >= latestCfg.monthlyBudgetCapIdr ||
          latestCfg.estimatedSpendIdr >= latestCfg.dailyBudgetCapIdr;

        const analyzed = await analyzeCommentWithGeminiOrFallback({
          text,
          contentTitle: body.contentTitle || urlCheck.normalizedUrl,
          publishedAt,
          locations: locs,
          weights: latestCfg.scoringWeights,
          greenThreshold: latestCfg.greenThreshold,
          modelVersion: latestCfg.aiModel,
          promptVersion: latestCfg.promptVersion,
          windowDays: latestCfg.commentWindowDays,
          budgetExceeded,
          lookupCache: (h) => store.lookupAiCache(h),
          saveCache: (h, r, cost, usage) => store.saveAiCache(h, r, cost, usage),
          onUsageRecorded: (cost) => store.recordAiUsage(cost),
        });

        const cleanAuthor = item.authorDisplayName?.trim() || null;
        const hashSuffix = crypto
          .createHash('sha1')
          .update(`${urlCheck.normalizedUrl}::${cleanAuthor || 'anon'}::${text.slice(0, 120)}`)
          .digest('hex')
          .slice(0, 16);

        let safeProfileUrl: string | null = null;
        if (item.authorProfileUrl && typeof item.authorProfileUrl === 'string' && item.authorProfileUrl.trim()) {
          const profCheck = validatePublicPlatformUrl(
            item.authorProfileUrl,
            resolveAllowedHostsForPlatform(cleanPlatform)
          );
          if (profCheck.valid && profCheck.normalizedUrl) {
            safeProfileUrl = profCheck.normalizedUrl;
          }
        }

        await store.upsertAnalyzedCapture({
          platformCode: cleanPlatform,
          content: {
            externalId: contentExternalId,
            url: urlCheck.normalizedUrl,
            title: String(body.contentTitle || urlCheck.normalizedUrl).slice(0, 300),
            caption: String(body.contentCaption || '').slice(0, 1000),
            publishedAt: null,
            relevanceStatus: 'relevant',
            relevanceReason: 'Disimpan via Hybrid Manual Capture dengan persetujuan operator.',
          },
          comment: {
            externalId: `manual_${cleanPlatform}_${hashSuffix}`,
            authorExternalId: safeProfileUrl
              ? `manual_prof_${crypto.createHash('sha1').update(safeProfileUrl).digest('hex').slice(0, 14)}`
              : cleanAuthor
                ? `manual_name_${crypto.createHash('sha1').update(cleanAuthor.toLowerCase()).digest('hex').slice(0, 14)}`
                : `manual_anon_${hashSuffix}`,
            authorDisplayName: cleanAuthor,
            authorProfileUrl: safeProfileUrl,
            text,
            publishedAt,
            timestampStatus: publishedAt ? 'verified' : 'timestamp_unknown',
            captureStatus: 'partial',
          },
          analysis: analyzed.result,
          explicitRegion: analyzed.result.locationEvidence || null,
          isDemo: false,
        });
        savedComments += 1;
      }

      let session;
      if (body.sessionId) {
        session = await store.updateManualCaptureSession(body.sessionId, {
          status: 'completed',
          commentsCaptured: savedComments,
          notes: body.notes,
          finished: true,
        });
      }
      if (!session) {
        const created = await store.createManualCaptureSession({
          platformCode: cleanPlatform,
          sourceUrl: urlCheck.normalizedUrl,
          status: 'completed',
          notes: body.notes || '',
        });
        session = await store.updateManualCaptureSession(created.id, {
          status: 'completed',
          commentsCaptured: savedComments,
          finished: true,
        });
      }

      await store.finishPlatformSyncRun(syncRun.id, {
        status: 'completed',
        itemsReceived: cleanComments.length,
        itemsSaved: savedComments,
      });

      await store.addAuditLog(
        req.authUser!.id,
        req.authUser!.email,
        'MANUAL_CAPTURE_SUBMITTED',
        'manual_capture_sessions',
        session?.id ?? null,
        { platformCode: cleanPlatform, sourceUrl: urlCheck.normalizedUrl, savedComments }
      );

      res.status(201).json({
        ok: true,
        session,
        savedComments,
      });
    }
  );

  // ==================== CONTENTS, COMMENTS & AI SCORING ====================
  app.get('/api/contents', requireAuth(), async (req, res) => {
    const page = parsePaginationQuery(req, 200);
    res.json({ contents: await store.listContents(page) });
  });

  app.get('/api/comments', requireAuth(), async (req, res) => {
    const page = parsePaginationQuery(req, 300);
    res.json({ comments: await store.listComments(page) });
  });

  app.post(
    '/api/ai/analyze-comment',
    checkApiMutationLimit,
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const {
        text,
        contentTitle = 'Simulasi Pengujian Komentar',
        publishedAt = new Date().toISOString(),
        saveAsDemoLead = false,
      } = req.body as {
        text?: string;
        contentTitle?: string;
        publishedAt?: string | null;
        saveAsDemoLead?: boolean;
      };
      if (!text || text.trim().length === 0) {
        res.status(400).json({ error: 'Teks komentar wajib diisi.' });
        return;
      }

      const [cfg, locs] = await Promise.all([store.getSettings(), store.listLocations()]);
      const budgetExceeded =
        cfg.estimatedSpendIdr >= cfg.monthlyBudgetCapIdr ||
        cfg.estimatedSpendIdr >= cfg.dailyBudgetCapIdr;

      const analyzed = await analyzeCommentWithGeminiOrFallback({
        text: text.trim(),
        contentTitle,
        publishedAt,
        locations: locs,
        weights: cfg.scoringWeights,
        greenThreshold: cfg.greenThreshold,
        modelVersion: cfg.aiModel,
        promptVersion: cfg.promptVersion,
        windowDays: cfg.commentWindowDays,
        budgetExceeded,
        lookupCache: (h) => store.lookupAiCache(h),
        saveCache: (h, r, cost, usage) => store.saveAiCache(h, r, cost, usage),
        onUsageRecorded: (cost) => store.recordAiUsage(cost),
      });

      const recency = calculateRecencyScore(publishedAt, new Date(), cfg.commentWindowDays);

      if (saveAsDemoLead) {
        await store.upsertAnalyzedCapture({
          platformCode: 'youtube',
          content: {
            externalId: 'DEMO_TEST_SANDBOX',
            url: 'https://www.youtube.com/watch?v=DEMO_TEST_SANDBOX',
            title: `[DEMO] ${contentTitle}`,
            caption: '',
            publishedAt: new Date().toISOString(),
            relevanceStatus: 'relevant',
            relevanceReason: 'Hasil uji sandbox admin (DEMO).',
          },
          comment: {
            externalId: `DEMO_SANDBOX_${Date.now()}`,
            authorExternalId: `DEMO_SANDBOX_USER_${Date.now()}`,
            authorDisplayName: 'Pengujian Admin [DEMO]',
            authorProfileUrl: null,
            text: text.trim(),
            publishedAt,
            timestampStatus: recency.timestampStatus,
            captureStatus: 'complete',
          },
          analysis: analyzed.result,
          explicitRegion: analyzed.result.locationEvidence || null,
          isDemo: true,
        });
      }

      res.json({
        analysis: analyzed.result,
        usedGemini: analyzed.usedGemini,
        estimatedCostIdr: analyzed.estimatedCostIdr,
        budgetExceeded,
      });
    }
  );

  // ==================== LEADS CRM & EXPORT ====================
  app.get('/api/leads', requireAuth(), async (req, res) => {
    const page = parsePaginationQuery(req, 200);
    res.json({ leads: await store.listLeads(page) });
  });

  app.patch(
    '/api/leads/:id',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const { lifecycleStatus, adminNotes } = req.body as {
        lifecycleStatus?: LeadLifecycleStatus;
        adminNotes?: string;
      };
      if (lifecycleStatus && !VALID_LIFECYCLE_STATUSES.has(lifecycleStatus)) {
        res.status(400).json({ error: 'Status tindak lanjut tidak valid.' });
        return;
      }
      const ok = await store.updateLead(
        req.params.id,
        { lifecycleStatus, adminNotes },
        req.authUser!
      );
      if (!ok) {
        res.status(404).json({ error: 'Prospek tidak ditemukan.' });
        return;
      }
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/leads/manual-link',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      try {
        const { targetLeadId, sourceLeadId } = req.body as {
          targetLeadId?: string;
          sourceLeadId?: string;
        };
        if (!targetLeadId || !sourceLeadId || targetLeadId === sourceLeadId) {
          res.status(400).json({ error: 'Pilih dua profil prospek yang berbeda untuk digabungkan.' });
          return;
        }
        const ok = await store.manualLinkLeadIdentity(targetLeadId, sourceLeadId, req.authUser!);
        if (!ok) {
          res.status(404).json({ error: 'Profil prospek tidak ditemukan.' });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menautkan profil.' });
      }
    }
  );

  app.get('/api/leads/export', checkApiMutationLimit, requireAuth(), async (req: AuthedRequest, res) => {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const minScore = Number(req.query.minScore ?? -1);
    const leads = (await store.listLeads()).filter((l) =>
      minScore >= 0 ? (l.latestScore ?? -1) >= minScore : true
    );

    await store.addAuditLog(req.authUser!.id, req.authUser!.email, 'EXPORT_LEADS', 'lead_profiles', null, {
      format,
      count: leads.length,
    });

    if (format === 'csv') {
      const headers = [
        'Nama Akun Publik',
        'Platform',
        'Link Profil',
        'Komentar Terakhir',
        'Tanggal Komentar (WIB)',
        'Konten Asal',
        'Tautan Konten',
        'Wilayah Eksplisit',
        'Skor',
        'Label Skor',
        'Confidence',
        'Status Tindak Lanjut',
        'Total Komentar',
        'Label Data',
        'Catatan Admin',
      ];
      const rows = leads.map((l) =>
        [
          l.displayLabel,
          l.platformName,
          l.profileUrl ?? '',
          l.latestCommentText,
          formatJakartaDateTime(l.latestCommentAt),
          l.latestContentTitle,
          l.latestContentUrl,
          l.explicitRegion ?? 'Unknown',
          l.latestScore ?? 'Belum dapat dinilai',
          l.scoreLabel,
          l.confidence.toFixed(2),
          l.lifecycleStatus,
          l.commentCount,
          l.isDemo ? 'DEMO' : 'AKTUAL',
          l.adminNotes,
        ]
          .map(sanitizeCsvCell)
          .join(',')
      );
      const csvContent = '\uFEFF' + [headers.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="lead-hunter-prospek.csv"');
      res.send(csvContent);
      return;
    }

    const headerRow: Row = [
      { value: 'Nama Akun Publik', fontWeight: 'bold' },
      { value: 'Platform', fontWeight: 'bold' },
      { value: 'Link Profil', fontWeight: 'bold' },
      { value: 'Komentar Terakhir', fontWeight: 'bold' },
      { value: 'Tanggal Komentar (WIB)', fontWeight: 'bold' },
      { value: 'Konten Asal', fontWeight: 'bold' },
      { value: 'Wilayah Eksplisit', fontWeight: 'bold' },
      { value: 'Skor', fontWeight: 'bold' },
      { value: 'Label Skor', fontWeight: 'bold' },
      { value: 'Status Tindak Lanjut', fontWeight: 'bold' },
      { value: 'Total Komentar', fontWeight: 'bold' },
      { value: 'Sumber', fontWeight: 'bold' },
      { value: 'Catatan Admin', fontWeight: 'bold' },
    ];
    const dataRows: Row[] = leads.map((l) => [
      { type: String, value: l.displayLabel },
      { type: String, value: l.platformName },
      { type: String, value: l.profileUrl ?? '' },
      { type: String, value: l.latestCommentText },
      { type: String, value: formatJakartaDateTime(l.latestCommentAt) },
      { type: String, value: l.latestContentTitle },
      { type: String, value: l.explicitRegion ?? 'Unknown' },
      typeof l.latestScore === 'number'
        ? { type: Number, value: l.latestScore }
        : { type: String, value: 'N/A' },
      { type: String, value: l.scoreLabel },
      { type: String, value: l.lifecycleStatus },
      { type: Number, value: l.commentCount },
      { type: String, value: l.isDemo ? 'DEMO' : 'AKTUAL' },
      { type: String, value: l.adminNotes },
    ]);
    const buf = await writeXlsxFile([headerRow, ...dataRows], {
      sheet: 'Data Prospek',
      columns: [
        { width: 24 },
        { width: 14 },
        { width: 32 },
        { width: 48 },
        { width: 22 },
        { width: 36 },
        { width: 18 },
        { width: 10 },
        { width: 24 },
        { width: 18 },
        { width: 14 },
        { width: 10 },
        { width: 32 },
      ],
    }).toBuffer();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="lead-hunter-prospek.xlsx"');
    res.send(buf);
  });

  // ==================== WORKERS, TASKS & BOT CONTROL ====================
  app.get('/api/workers', requireAuth(), async (_req, res) => {
    const [workers, tasks, taskEvents, settings] = await Promise.all([
      store.listWorkers(),
      store.listTasks(),
      store.listTaskEvents(40),
      store.getSettings(),
    ]);
    res.json({
      workers,
      tasks,
      taskEvents,
      botState: settings.botState,
      activeWorkerMode: settings.activeWorkerMode,
    });
  });

  app.post(
    '/api/workers/pair-code',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const mode = req.body?.mode === 'vps' ? 'vps' : 'local';
      const pair = await store.createWorkerPairingCode(mode, req.authUser!);
      res.status(201).json(pair);
    }
  );

  app.post(
    '/api/workers/:id/revoke',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const ok = await store.revokeWorker(req.params.id, req.authUser!);
      if (!ok) {
        res.status(404).json({ error: 'Worker tidak ditemukan.' });
        return;
      }
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/bot/control',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      try {
        const action = req.body?.action;
        if (
          action !== 'START' &&
          action !== 'PAUSE' &&
          action !== 'RESUME' &&
          action !== 'STOP' &&
          action !== 'EMERGENCY_STOP'
        ) {
          res.status(400).json({ error: 'Aksi kontrol bot tidak valid.' });
          return;
        }
        const result = await store.controlBot(action, req.authUser!);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengontrol bot' });
      }
    }
  );

  // Worker Device Endpoints
  app.post('/api/workers/register', checkAuthRateLimit, async (req, res) => {
    const { pairingCode, deviceName, agentVersion = '1.0.0', browserInfo = 'Playwright Chromium' } =
      req.body as {
        pairingCode?: string;
        deviceName?: string;
        agentVersion?: string;
        browserInfo?: string;
      };
    if (!pairingCode || !deviceName) {
      res.status(400).json({ error: 'pairingCode dan deviceName wajib diisi.' });
      return;
    }
    const result = await store.registerWorkerWithPairing({
      pairingCode,
      deviceName,
      agentVersion,
      browserInfo,
    });
    if (!result) {
      res.status(401).json({ error: 'Pairing code tidak valid atau sudah kedaluwarsa.' });
      return;
    }
    res.status(201).json(result);
  });

  app.post('/api/workers/heartbeat', requireWorker, async (req: AuthedRequest, res) => {
    const status =
      req.body?.status === 'busy' || req.body?.status === 'paused' ? req.body.status : 'online';
    await store.heartbeatWorker(req.authWorker!.id, status);
    const settings = await store.getSettings();
    res.json({ ok: true, botState: settings.botState, activeWorkerMode: settings.activeWorkerMode });
  });

  app.post('/api/tasks/lease', requireWorker, async (req: AuthedRequest, res) => {
    const task = await store.leaseNextTask(req.authWorker!.id, 120);
    res.json({ task });
  });

  app.post('/api/tasks/:id/checkpoint', requireWorker, async (req: AuthedRequest, res) => {
    const updated = await store.saveTaskCheckpoint(
      req.params.id,
      req.authWorker!.id,
      (req.body?.checkpoint as Record<string, unknown>) ?? {}
    );
    if (!updated) {
      res.status(409).json({ error: 'Lease task sudah tidak aktif atau dihentikan.' });
      return;
    }
    res.json({ task: updated });
  });

  app.post('/api/tasks/:id/captures', requireWorker, async (req: AuthedRequest, res) => {
    try {
      const tasks = await store.listTasks();
      const ownsTask = tasks.some(
        (t) =>
          t.id === req.params.id &&
          t.leaseOwner === req.authWorker!.id &&
          (t.status === 'leased' || t.status === 'running')
      );
      if (!ownsTask) {
        res.status(409).json({ error: 'Lease task tidak aktif atau bukan milik worker ini.' });
        return;
      }

      const { captures, checkpoint } = req.body as {
        captures?: WorkerCapturePayload[];
        checkpoint?: Record<string, unknown>;
      };
      const savedComments = Array.isArray(captures) ? await ingestWorkerCaptures(captures) : 0;
      if (checkpoint && typeof checkpoint === 'object') {
        await store.saveTaskCheckpoint(req.params.id, req.authWorker!.id, checkpoint);
      }
      res.json({ ok: true, savedComments });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memproses capture.' });
    }
  });

  app.post('/api/tasks/:id/complete', requireWorker, async (req: AuthedRequest, res) => {
    try {
      const { status = 'completed', errorCode, message, retryable, captures } = req.body as {
        status?: 'completed' | 'failed';
        errorCode?: string;
        message?: string;
        retryable?: boolean;
        captures?: WorkerCapturePayload[];
      };

      const tasks = await store.listTasks();
      const owned = tasks.find((t) => t.id === req.params.id && t.leaseOwner === req.authWorker!.id);
      if (!owned) {
        res.status(409).json({ error: 'Task tidak ditemukan atau lease sudah berakhir.' });
        return;
      }

      const savedComments = Array.isArray(captures) ? await ingestWorkerCaptures(captures) : 0;

      const updated = await store.completeTask(req.params.id, req.authWorker!.id, {
        status: status === 'failed' ? 'failed' : 'completed',
        errorCode,
        message,
        retryable: Boolean(retryable),
      });
      if (!updated) {
        res.status(409).json({ error: 'Task tidak ditemukan atau lease sudah berakhir.' });
        return;
      }
      res.json({ task: updated, savedComments });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal menyelesaikan task.' });
    }
  });

  // ==================== CLOUDINARY EVIDENCE ASSETS ====================
  app.get('/api/evidence', requireAuth(), async (req, res) => {
    const leadProfileId =
      typeof req.query.leadProfileId === 'string' && req.query.leadProfileId.trim()
        ? req.query.leadProfileId.trim()
        : undefined;
    const assets = await store.listEvidenceAssets(leadProfileId);
    res.json({
      assets,
      cloudinaryConfigured: isCloudinaryConfigured(),
    });
  });

  app.post(
    '/api/evidence/upload',
    checkApiMutationLimit,
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      try {
        if (!isCloudinaryConfigured()) {
          res.status(503).json({
            error:
              'Cloudinary belum dikonfigurasi. Isi CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, dan CLOUDINARY_API_SECRET di environment server.',
          });
          return;
        }
        const { leadProfileId = null, commentId = null, dataUrl, caption = '' } = req.body as {
          leadProfileId?: string | null;
          commentId?: string | null;
          dataUrl?: string;
          caption?: string;
        };

        const check = validateEvidenceUploadInput({ dataUrl, caption });
        if (!check.valid || !check.buffer || !check.mime) {
          res.status(400).json({ error: check.error || 'Input bukti tidak valid.' });
          return;
        }

        const uploaded = await uploadEvidenceToCloudinary({
          buffer: check.buffer,
          mime: check.mime,
        });

        const asset = await store.createEvidenceAsset(
          {
            leadProfileId: leadProfileId || null,
            commentId: commentId || null,
            cloudinaryPublicId: uploaded.publicId,
            secureUrl: uploaded.secureUrl,
            resourceType: uploaded.resourceType,
            format: uploaded.format,
            bytes: uploaded.bytes,
            caption: check.cleanCaption ?? '',
          },
          req.authUser!
        );

        res.status(201).json({ asset });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengunggah bukti.' });
      }
    }
  );

  app.delete(
    '/api/evidence/:id',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const removed = await store.deleteEvidenceAsset(req.params.id, req.authUser!);
      if (!removed) {
        res.status(404).json({ error: 'Aset bukti tidak ditemukan.' });
        return;
      }
      await deleteEvidenceFromCloudinary(removed.cloudinaryPublicId, removed.resourceType);
      res.json({ ok: true });
    }
  );

  // ==================== SETTINGS, NOTIFICATIONS & AUDIT LOGS ====================
  app.get('/api/settings', requireAuth(), async (_req, res) => {
    res.json({ settings: await store.getSettings() });
  });

  app.put(
    '/api/settings',
    requireAuth(['super_admin', 'operator']),
    async (req: AuthedRequest, res) => {
      const raw = req.body as Partial<BotSettingsConfig>;
      const patch: Partial<BotSettingsConfig> = {};

      if (raw.aiModel !== undefined) {
        patch.aiModel = resolveSafeGeminiModel(raw.aiModel);
      }
      if (typeof raw.promptVersion === 'string' && raw.promptVersion.trim()) {
        patch.promptVersion = raw.promptVersion.trim().slice(0, 48);
      }
      if (raw.scoringWeights) {
        const c = Number(raw.scoringWeights.content);
        const l = Number(raw.scoringWeights.location);
        const r = Number(raw.scoringWeights.recency);
        const sum = c + l + r;
        if (!Number.isFinite(c) || !Number.isFinite(l) || !Number.isFinite(r) || c < 0 || l < 0 || r < 0 || Math.abs(sum - 1) > 0.02) {
          res.status(400).json({
            error: 'Total bobot scoring (Konten + Wilayah + Kebaruan) harus tepat 100%.',
          });
          return;
        }
        patch.scoringWeights = { content: c, location: l, recency: r };
      }
      if (raw.greenThreshold !== undefined) {
        const gt = Number(raw.greenThreshold);
        if (!Number.isFinite(gt) || gt < 50 || gt > 95) {
          res.status(400).json({ error: 'Ambang skor hijau harus antara 50 sampai 95.' });
          return;
        }
        patch.greenThreshold = Math.round(gt);
      }
      if (raw.monthlyBudgetCapIdr !== undefined) {
        patch.monthlyBudgetCapIdr = Math.max(0, Math.round(Number(raw.monthlyBudgetCapIdr) || 0));
      }
      if (raw.dailyBudgetCapIdr !== undefined) {
        patch.dailyBudgetCapIdr = Math.max(0, Math.round(Number(raw.dailyBudgetCapIdr) || 0));
      }
      if (raw.commentWindowDays !== undefined) {
        patch.commentWindowDays = Math.max(1, Math.min(90, Math.round(Number(raw.commentWindowDays) || 10)));
      }
      if (raw.maxVideosPerRun !== undefined) {
        patch.maxVideosPerRun = Math.max(1, Math.min(100, Math.round(Number(raw.maxVideosPerRun) || 15)));
      }
      if (raw.maxCommentsPerVideo !== undefined) {
        patch.maxCommentsPerVideo = Math.max(5, Math.min(500, Math.round(Number(raw.maxCommentsPerVideo) || 50)));
      }
      if (raw.scheduleIntervalMinutes !== undefined) {
        patch.scheduleIntervalMinutes = Math.max(15, Math.min(1440, Math.round(Number(raw.scheduleIntervalMinutes) || 60)));
      }
      if (raw.activeWorkerMode === 'local' || raw.activeWorkerMode === 'vps') {
        patch.activeWorkerMode = raw.activeWorkerMode;
      }
      if (
        raw.deduplicationPolicy === 'strict_same_platform' ||
        raw.deduplicationPolicy === 'manual_review_required'
      ) {
        patch.deduplicationPolicy = raw.deduplicationPolicy;
      }
      if (raw.notificationPrefs && typeof raw.notificationPrefs === 'object') {
        patch.notificationPrefs = {
          notifyOnGreenLead: Boolean(raw.notificationPrefs.notifyOnGreenLead),
          notifyOnWorkerOffline: Boolean(raw.notificationPrefs.notifyOnWorkerOffline),
        };
      }

      const updated = await store.updateSettings(patch, req.authUser!);
      res.json({ settings: updated });
    }
  );

  app.get('/api/notifications', requireAuth(), async (_req, res) => {
    res.json({ notifications: await store.listNotifications() });
  });

  app.post('/api/notifications/:id/read', requireAuth(), async (req, res) => {
    await store.markNotificationRead(req.params.id);
    res.json({ ok: true });
  });

  app.get('/api/audit-logs', requireAuth(), async (req, res) => {
    const page = parsePaginationQuery(req, 150);
    res.json({ logs: await store.listAuditLogs(page) });
  });

  // Global safe error handler agar stack trace atau error JSON mentah tidak bocor ke klien
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const isSyntaxErr =
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400;
    if (isSyntaxErr) {
      res.status(400).json({ error: 'Format JSON permintaan tidak valid.' });
      return;
    }
    res.status(500).json({ error: 'Terjadi kesalahan internal pada server.' });
  });

  return app;
}

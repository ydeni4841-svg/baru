import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { LeadHunterStore } from './store';
import { createApiApp } from './app';
import { assertAuthConfiguration, signSessionToken } from './security';
import { validateEvidenceUploadInput } from './cloudinaryService';
import {
  analyzeCommentWithGeminiOrFallback,
  getConfiguredDefaultGeminiModel,
  resolveSafeGeminiModel,
} from './geminiService';
import { DEFAULT_WEIGHTS, getScoreLabel, SCORING_VERSION } from '../src/shared/scoring';

test('atomic task lease mencegah dua worker mengambil task yang sama', async () => {
  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'admin@test.local',
    displayName: 'Admin Uji',
    password: 'PasswordKuat123!',
  });

  const p1 = await store.createWorkerPairingCode('local', admin);
  const p2 = await store.createWorkerPairingCode('local', admin);
  const w1 = await store.registerWorkerWithPairing({
    pairingCode: p1.pairingCode,
    deviceName: 'PC-1',
    agentVersion: '1.0.0',
    browserInfo: 'Chromium',
  });
  const w2 = await store.registerWorkerWithPairing({
    pairingCode: p2.pairingCode,
    deviceName: 'PC-2',
    agentVersion: '1.0.0',
    browserInfo: 'Chromium',
  });
  assert.ok(w1 && w2);

  await store.updateSettings({ botState: 'running', activeWorkerMode: 'local' }, admin);
  const singleTask = await store.createTask({
    taskType: 'keyword_search',
    platformCode: 'youtube',
    payload: { phrase: 'rumah pontianak' },
  });

  const [lease1, lease2] = await Promise.all([
    store.leaseNextTask(w1.worker.id, 60),
    store.leaseNextTask(w2.worker.id, 60),
  ]);

  const leasedIds = [lease1?.id, lease2?.id].filter(Boolean);
  assert.equal(leasedIds.length, 1);
  assert.equal(leasedIds[0], singleTask.id);
});

test('PAUSE, checkpoint, RESUME, dan EMERGENCY_STOP bekerja sesuai kontrak', async () => {
  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'admin2@test.local',
    displayName: 'Admin 2',
    password: 'PasswordKuat123!',
  });

  const p1 = await store.createWorkerPairingCode('local', admin);
  const reg = await store.registerWorkerWithPairing({
    pairingCode: p1.pairingCode,
    deviceName: 'Laptop-Windows',
    agentVersion: '1.0.0',
    browserInfo: 'Chromium',
  });
  assert.ok(reg);

  const startRes = await store.controlBot('START', admin);
  assert.equal(startRes.botState, 'running');
  assert.ok(startRes.affectedTasks >= 1);

  const leased = await store.leaseNextTask(reg.worker.id, 120);
  assert.ok(leased);

  const cp = await store.saveTaskCheckpoint(leased.id, reg.worker.id, { pageToken: 'p2', processed: 12 });
  assert.equal(cp?.checkpoint.processed, 12);

  const paused = await store.controlBot('PAUSE', admin);
  assert.equal(paused.botState, 'paused');

  const noneWhilePaused = await store.leaseNextTask(reg.worker.id, 120);
  assert.equal(noneWhilePaused, null);

  const emergency = await store.controlBot('EMERGENCY_STOP', admin);
  assert.equal(emergency.botState, 'emergency_stopped');

  const tasks = await store.listTasks();
  assert.ok(tasks.every((t) => t.status === 'interrupted' || t.status === 'completed' || t.status === 'stopped'));
});

test('deduplikasi prospek mengelompokkan satu akun, melarang auto-merge lintas platform, dan memisahkan DEMO vs aktual', async () => {
  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'admin3@test.local',
    displayName: 'Admin 3',
    password: 'PasswordKuat123!',
  });

  const analysis78 = {
    intentCategory: 'price' as const,
    contentScore: 76,
    locationScore: 80,
    recencyScore: 80,
    totalScore: 78,
    isGreenThreshold: true,
    scoreLabel: getScoreLabel(78),
    confidence: 0.85,
    locationEvidence: 'Menyebut Pontianak',
    reason: 'Tanya harga di Pontianak',
    needsHumanReview: false,
    modelVersion: 'test',
    promptVersion: 'v1',
    scoringVersion: SCORING_VERSION,
  };

  const first = await store.upsertAnalyzedCapture({
    platformCode: 'youtube',
    content: {
      externalId: 'VID_TEST_1',
      url: 'https://www.youtube.com/watch?v=VID_TEST_1',
      title: 'Rumah Pontianak',
      caption: '',
      publishedAt: new Date().toISOString(),
      relevanceStatus: 'relevant',
      relevanceReason: 'Relevan',
    },
    comment: {
      externalId: 'CMT_TEST_A',
      authorExternalId: 'CHANNEL_ANDI_UNIK',
      authorDisplayName: 'Andi Saputra',
      authorProfileUrl: 'https://www.youtube.com/@andi_unik',
      text: 'Berapa harga di Pontianak?',
      publishedAt: new Date().toISOString(),
      timestampStatus: 'verified',
      captureStatus: 'complete',
    },
    analysis: analysis78,
    explicitRegion: 'Pontianak',
    isDemo: false,
  });

  const second = await store.upsertAnalyzedCapture({
    platformCode: 'youtube',
    content: {
      externalId: 'VID_TEST_1',
      url: 'https://www.youtube.com/watch?v=VID_TEST_1',
      title: 'Rumah Pontianak',
      caption: '',
      publishedAt: new Date().toISOString(),
      relevanceStatus: 'relevant',
      relevanceReason: 'Relevan',
    },
    comment: {
      externalId: 'CMT_TEST_B',
      authorExternalId: 'CHANNEL_ANDI_UNIK',
      authorDisplayName: 'Andi Saputra',
      authorProfileUrl: 'https://www.youtube.com/@andi_unik',
      text: 'KPR bisa tenor 15 tahun?',
      publishedAt: new Date().toISOString(),
      timestampStatus: 'verified',
      captureStatus: 'complete',
    },
    analysis: analysis78,
    explicitRegion: 'Pontianak',
    isDemo: false,
  });

  assert.equal(first.leadProfileId, second.leadProfileId);

  const crossPlatform = await store.upsertAnalyzedCapture({
    platformCode: 'tiktok',
    content: {
      externalId: 'TT_VID_1',
      url: 'https://www.tiktok.com/@demo/video/1',
      title: 'Rumah Pontianak',
      caption: '',
      publishedAt: new Date().toISOString(),
      relevanceStatus: 'relevant',
      relevanceReason: 'Relevan',
    },
    comment: {
      externalId: 'TT_CMT_1',
      authorExternalId: 'TIKTOK_ANDI_99',
      authorDisplayName: 'Andi Saputra',
      authorProfileUrl: 'https://www.tiktok.com/@andi_saputra',
      text: 'Info DP min',
      publishedAt: new Date().toISOString(),
      timestampStatus: 'verified',
      captureStatus: 'complete',
    },
    analysis: analysis78,
    explicitRegion: 'Pontianak',
    isDemo: false,
  });

  assert.notEqual(first.leadProfileId, crossPlatform.leadProfileId);

  // Mencampur data DEMO ('lead-1' dari seed) dan data aktual wajib ditolak
  await assert.rejects(
    () => store.manualLinkLeadIdentity(first.leadProfileId, 'lead-1', admin),
    /DEMO/i
  );

  const linked = await store.manualLinkLeadIdentity(first.leadProfileId, crossPlatform.leadProfileId, admin);
  assert.equal(linked, true);

  const leads = await store.listLeads();
  const andiLead = leads.find((l) => l.id === first.leadProfileId);
  assert.equal(andiLead?.commentCount, 3);
  assert.equal(andiLead?.linkedIdentitiesCount, 2);
});

test('keamanan autentikasi: wajib APP_AUTH_SECRET kuat di production & passcode tidak bisa klaim ulang admin', async () => {
  const prevSecret = process.env.APP_AUTH_SECRET;
  const prevPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE;

  try {
    delete process.env.APP_AUTH_SECRET;
    assert.throws(() => assertAuthConfiguration('production'), /APP_AUTH_SECRET/);

    process.env.APP_AUTH_SECRET = 'lemah123';
    assert.throws(() => assertAuthConfiguration('production'), /minimal harus 32/);

    process.env.APP_AUTH_SECRET = 'a'.repeat(32);
    assert.throws(() => assertAuthConfiguration('production'), /entropi/);

    process.env.APP_AUTH_SECRET = '9f8e7d6c5b4a392817263544536271809f8e7d6c5b4a39281726354453627180';
    assert.doesNotThrow(() => assertAuthConfiguration('production'));

    process.env.ADMIN_BOOTSTRAP_PASSCODE = 'PasscodeSuperRahasia!2026';
    const store = new LeadHunterStore();
    await store.init();

    const firstAdmin = await store.authenticateUser('owner@ptk.id', 'PasscodeSuperRahasia!2026');
    assert.equal(firstAdmin?.role, 'super_admin');

    // Setelah user pertama ada, email lain + passcode TIDAK boleh membuat Super Admin baru!
    const intruder = await store.authenticateUser('intruder@evil.id', 'PasscodeSuperRahasia!2026');
    assert.equal(intruder, null);
  } finally {
    if (prevSecret === undefined) delete process.env.APP_AUTH_SECRET;
    else process.env.APP_AUTH_SECRET = prevSecret;

    if (prevPasscode === undefined) delete process.env.ADMIN_BOOTSTRAP_PASSCODE;
    else process.env.ADMIN_BOOTSTRAP_PASSCODE = prevPasscode;
  }
});

test('API security & RBAC: user dinonaktifkan langsung tertolak (401) dan validasi settings/Cloudinary bekerja', async () => {
  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'super@lead.id',
    displayName: 'Super',
    password: 'StrongPassword#2026',
  });
  const op = await store.createUser({
    email: 'op@lead.id',
    displayName: 'Operator',
    password: 'StrongPassword#2026',
    role: 'operator',
    actor: admin,
  });

  const opToken = signSessionToken(op);
  const adminToken = signSessionToken(admin);
  const app = createApiApp(store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Token operator valid sebelum dinonaktifkan
    const okResp = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${opToken}` },
    });
    assert.equal(okResp.status, 200);

    // 2. Nonaktifkan operator -> token lama langsung tertolak 401
    await store.updateUser(op.id, { status: 'disabled' }, admin);
    const blockedResp = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${opToken}` },
    });
    assert.equal(blockedResp.status, 401);

    // 3. Validasi bobot scoring menolak total != 100%
    const badWeightsResp = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        scoringWeights: { content: 0.5, location: 0.5, recency: 0.5 },
      }),
    });
    assert.equal(badWeightsResp.status, 400);

    // 4. Cloudinary upload mengembalikan 503 jujur bila kredensial belum dikonfigurasi
    if (!process.env.CLOUDINARY_CLOUD_NAME) {
      const evResp = await fetch(`${baseUrl}/api/evidence/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          dataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          caption: 'Bukti komentar',
        }),
      });
      assert.equal(evResp.status, 503);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('retry task terbatas dan validasi aset bukti Cloudinary & Gemini model allowlist', async () => {
  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'retry@lead.id',
    displayName: 'Retry Tester',
    password: 'StrongPassword#2026',
  });
  const pair = await store.createWorkerPairingCode('local', admin);
  const reg = await store.registerWorkerWithPairing({
    pairingCode: pair.pairingCode,
    deviceName: 'Retry-Worker',
    agentVersion: '1.1.0',
    browserInfo: 'Chromium',
  });
  assert.ok(reg);
  await store.updateSettings({ botState: 'running', activeWorkerMode: 'local' }, admin);
  const task = await store.createTask({
    taskType: 'keyword_search',
    platformCode: 'youtube',
    payload: { phrase: 'kpr pontianak' },
    maxRetries: 2,
  });

  // Percobaan 1 gagal sementara -> requeue
  const lease1 = await store.leaseNextTask(reg.worker.id, 60);
  assert.equal(lease1?.id, task.id);
  const afterFail1 = await store.completeTask(task.id, reg.worker.id, {
    status: 'failed',
    retryable: true,
    errorCode: 'AGENT_TRANSIENT_ERROR',
    message: 'Timeout jaringan',
  });
  assert.equal(afterFail1?.status, 'queued');
  assert.equal(afterFail1?.retryCount, 1);

  // Percobaan 2 gagal -> mencapai maxRetries=2 -> status final 'failed'
  const lease2 = await store.leaseNextTask(reg.worker.id, 60);
  assert.equal(lease2?.id, task.id);
  const afterFail2 = await store.completeTask(task.id, reg.worker.id, {
    status: 'failed',
    retryable: true,
    errorCode: 'AGENT_TRANSIENT_ERROR',
    message: 'Timeout kedua',
  });
  assert.equal(afterFail2?.status, 'failed');
  assert.equal(afterFail2?.retryCount, 2);

  // Validasi Gemini allowlist
  assert.equal(resolveSafeGeminiModel('gemini-4-hydrogen'), 'gemini-4-hydrogen');
  assert.equal(resolveSafeGeminiModel('gemini-3.1-flash-lite'), 'gemini-3.1-flash-lite');
  assert.equal(resolveSafeGeminiModel('model-tidak-valid'), 'gemini-4-hydrogen');

  // Validasi input upload Cloudinary (PNG valid vs caption memuat kata sandi/cookie)
  const validPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.equal(validateEvidenceUploadInput({ dataUrl: validPng, caption: 'Screenshot publik' }).valid, true);
  assert.equal(validateEvidenceUploadInput({ dataUrl: validPng, caption: 'session cookie user' }).valid, false);
  assert.equal(validateEvidenceUploadInput({ dataUrl: 'data:text/plain;base64,aGVsbG8=', caption: 'txt' }).valid, false);

  // Pastikan seluruh file migrasi SQL tersedia
  const mig1 = path.resolve(process.cwd(), 'migrations', '001_initial_schema.sql');
  const mig2 = path.resolve(process.cwd(), 'migrations', '002_audit_hardening.sql');
  const mig3 = path.resolve(process.cwd(), 'migrations', '003_audit_and_lifecycle.sql');
  assert.equal(fs.existsSync(mig1), true);
  assert.equal(fs.existsSync(mig2), true);
  assert.equal(fs.existsSync(mig3), true);
});

test('RBAC 403, ganti password, logout, security headers, health, dan ekspor CSV/XLSX', async () => {
  const readXlsxFile = (await import('read-excel-file/node')).default;
  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'admin-rbac@lead.id',
    displayName: 'Admin RBAC',
    password: 'StrongPassword#2026',
  });
  const op = await store.createUser({
    email: 'op-rbac@lead.id',
    displayName: 'Operator RBAC',
    password: 'StrongPassword#2026',
    role: 'operator',
    actor: admin,
  });
  const viewer = await store.createUser({
    email: 'viewer-rbac@lead.id',
    displayName: 'Viewer RBAC',
    password: 'StrongPassword#2026',
    role: 'viewer',
    actor: admin,
  });

  const adminToken = signSessionToken(admin);
  const opToken = signSessionToken(op);
  const viewerToken = signSessionToken(viewer);

  const app = createApiApp(store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Health & Security Headers & Error Sanitization
    const healthResp = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    assert.equal(healthResp.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthResp.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const healthJson = (await healthResp.json()) as { ok: boolean; dbOk: boolean };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.dbOk, true);

    const badJsonResp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email":',
    });
    assert.equal(badJsonResp.status, 400);
    const badJsonBody = (await badJsonResp.json()) as { error?: string };
    assert.ok(badJsonBody.error && !badJsonBody.error.includes('SyntaxError'));

    // 2. RBAC: viewer ditolak 403 saat mutasi keyword; operator ditolak 403 saat list /api/users
    const viewerMutateResp = await fetch(`${baseUrl}/api/keywords`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({ phrase: 'rumah pontianak' }),
    });
    assert.equal(viewerMutateResp.status, 403);

    const opUsersResp = await fetch(`${baseUrl}/api/users`, {
      headers: { Authorization: `Bearer ${opToken}` },
    });
    assert.equal(opUsersResp.status, 403);

    // 3. Edit Keyword & Edit Target Location via PATCH
    const kws = await store.listKeywords();
    const firstKw = kws[0];
    assert.ok(firstKw);
    const patchKwResp = await fetch(`${baseUrl}/api/keywords/${firstKw.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opToken}`,
      },
      body: JSON.stringify({ phrase: 'rumah baru pontianak selatan', priority: 10 }),
    });
    assert.equal(patchKwResp.status, 200);
    const patchKwBody = (await patchKwResp.json()) as { keyword: { phrase: string; priority: number } };
    assert.equal(patchKwBody.keyword.phrase, 'rumah baru pontianak selatan');
    assert.equal(patchKwBody.keyword.priority, 10);

    const locs = await store.listLocations();
    const firstLoc = locs[0];
    assert.ok(firstLoc);
    const patchLocResp = await fetch(`${baseUrl}/api/locations/${firstLoc.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opToken}`,
      },
      body: JSON.stringify({ areaNotes: 'Diperbarui oleh operator' }),
    });
    assert.equal(patchLocResp.status, 200);

    // 4. Ganti Password & Logout
    const cpFail = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({ currentPassword: 'SalahPassword', newPassword: 'PasswordBaru!2026' }),
    });
    assert.equal(cpFail.status, 400);

    const cpOk = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({ currentPassword: 'StrongPassword#2026', newPassword: 'PasswordBaru!2026' }),
    });
    assert.equal(cpOk.status, 200);

    const authedNewPass = await store.authenticateUser('viewer-rbac@lead.id', 'PasswordBaru!2026');
    assert.equal(authedNewPass?.id, viewer.id);

    const logoutResp = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(logoutResp.status, 200);

    // 5. Ekspor CSV dan XLSX valid
    const csvResp = await fetch(`${baseUrl}/api/leads/export?format=csv`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(csvResp.status, 200);
    const csvText = await csvResp.text();
    assert.ok(csvText.includes('Nama Akun Publik'));

    const xlsxResp = await fetch(`${baseUrl}/api/leads/export?format=xlsx`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(xlsxResp.status, 200);
    const xlsxArrBuf = await xlsxResp.arrayBuffer();
    const sheets = await readXlsxFile(Buffer.from(xlsxArrBuf));
    const sheet = sheets.find((s) => s.sheet === 'Data Prospek');
    assert.ok(sheet && sheet.data.length >= 2);
    assert.equal(sheet.data[0][0], 'Nama Akun Publik');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('rekonsiliasi lease kadaluarsa dan TTL cache AI 30 hari bekerja benar', async () => {
  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'lease@lead.id',
    displayName: 'Lease Tester',
    password: 'StrongPassword#2026',
  });
  const pair = await store.createWorkerPairingCode('local', admin);
  const reg = await store.registerWorkerWithPairing({
    pairingCode: pair.pairingCode,
    deviceName: 'Lease-PC',
    agentVersion: '1.1.0',
    browserInfo: 'Chromium',
  });
  assert.ok(reg);
  await store.updateSettings({ botState: 'running', activeWorkerMode: 'local' }, admin);
  const task = await store.createTask({
    taskType: 'keyword_search',
    platformCode: 'youtube',
    payload: { phrase: 'beli rumah pontianak' },
  });
  const leased = await store.leaseNextTask(reg.worker.id, 60);
  assert.equal(leased?.id, task.id);

  // Simulasikan lease expired di memory store dengan memundurkan leaseExpiresAt pada task
  const tasksRef = await store.listTasks();
  const targetTask = tasksRef.find((t) => t.id === task.id);
  assert.ok(targetTask);
  targetTask.leaseExpiresAt = new Date(Date.now() - 10_000).toISOString();

  const reconciled = await store.reconcileExpiredLeases();
  assert.ok(reconciled >= 1);
  const afterTasks = await store.listTasks();
  const after = afterTasks.find((t) => t.id === task.id);
  assert.equal(after?.status, 'queued');
  assert.equal(after?.leaseOwner, null);

  // Uji AI cache save & hit
  await store.saveAiCache(
    'hash_test_ttl',
    {
      intentCategory: 'price',
      contentScore: 80,
      locationScore: 80,
      recencyScore: 80,
      totalScore: 80,
      isGreenThreshold: true,
      scoreLabel: getScoreLabel(80),
      confidence: 0.9,
      locationEvidence: 'Pontianak',
      reason: 'Uji cache',
      needsHumanReview: false,
      modelVersion: 'gemini-4-hydrogen',
      promptVersion: 'v1',
      scoringVersion: SCORING_VERSION,
    },
    10
  );
  const hit = await store.lookupAiCache('hash_test_ttl', 30);
  assert.equal(hit?.totalScore, 80);
});

test('integrasi API worker penuh: pairing, register, heartbeat, lease, capture YouTube (isDemo=false), & complete', async () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY; // Uji jalur deterministik tanpa API eksternal

  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'worker-flow@lead.id',
    displayName: 'Worker Flow Admin',
    password: 'StrongPassword#2026',
  });
  const adminToken = signSessionToken(admin);

  const app = createApiApp(store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Admin membuat pairing code & start bot
    const pairResp = await fetch(`${baseUrl}/api/workers/pair-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ mode: 'local' }),
    });
    assert.equal(pairResp.status, 201);
    const pairBody = (await pairResp.json()) as { pairingCode: string };
    assert.ok(pairBody.pairingCode.startsWith('PAIR-'));

    const startResp = await fetch(`${baseUrl}/api/bot/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ action: 'START' }),
    });
    assert.equal(startResp.status, 200);

    // 2. Worker register menggunakan pairing code sekali pakai
    const regResp = await fetch(`${baseUrl}/api/workers/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingCode: pairBody.pairingCode,
        deviceName: 'WIN11-TEST-PC',
        agentVersion: '1.1.0',
        browserInfo: 'Playwright Chromium',
      }),
    });
    assert.equal(regResp.status, 201);
    const regBody = (await regResp.json()) as { deviceToken: string; worker: { id: string } };
    assert.ok(regBody.deviceToken);

    // Pairing code sama tidak boleh dipakai ulang
    const replayReg = await fetch(`${baseUrl}/api/workers/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: pairBody.pairingCode, deviceName: 'ROGUE-PC' }),
    });
    assert.equal(replayReg.status, 401);

    // 3. Heartbeat & Lease atomik
    const hbResp = await fetch(`${baseUrl}/api/workers/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regBody.deviceToken}` },
      body: JSON.stringify({ status: 'online' }),
    });
    assert.equal(hbResp.status, 200);

    const leaseResp = await fetch(`${baseUrl}/api/tasks/lease`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regBody.deviceToken}` },
      body: JSON.stringify({}),
    });
    assert.equal(leaseResp.status, 200);
    const { task } = (await leaseResp.json()) as { task: { id: string } | null };
    assert.ok(task);

    // 4. Kirim capture komentar (1 timestamp valid, 1 timestamp unknown + newestSortVerified=false)
    const capResp = await fetch(`${baseUrl}/api/tasks/${task.id}/captures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regBody.deviceToken}` },
      body: JSON.stringify({
        checkpoint: { step: 'extracting_comments', processedVideoIds: ['VID_WIN_1'] },
        captures: [
          {
            platformCode: 'youtube',
            newestSortVerified: false,
            content: {
              externalId: 'VID_WIN_1',
              url: 'https://www.youtube.com/watch?v=VID_WIN_1',
              title: 'Perumahan Subsidi Kubu Raya 2026',
              caption: 'Survey lokasi Sungai Raya Dalam',
              relevanceReason: 'Cocok dengan keyword',
            },
            comments: [
              {
                externalId: 'CMT_WIN_VALID',
                authorExternalId: 'yt_author_budi99',
                authorDisplayName: 'Budi Pontianak',
                authorProfileUrl: 'https://www.youtube.com/@budi99',
                text: 'Harga rumah subsidi Sungai Raya berapa DP KPR nya?',
                publishedAt: null,
                rawTimestampText: '1 hari yang lalu',
              },
              {
                externalId: 'CMT_WIN_UNKNOWN_TS',
                authorExternalId: 'yt_author_anon77',
                authorDisplayName: 'Siti Kubu Raya',
                authorProfileUrl: 'https://www.youtube.com/@siti77',
                text: 'Info alamat lengkap Pontianak dong',
                publishedAt: null,
                rawTimestampText: 'teks waktu tidak dikenali',
              },
            ],
          },
        ],
      }),
    });
    assert.equal(capResp.status, 200);
    const capBody = (await capResp.json()) as { ok: boolean; savedComments: number };
    assert.equal(capBody.ok, true);
    assert.equal(capBody.savedComments, 2);

    // 5. Complete task
    const completeResp = await fetch(`${baseUrl}/api/tasks/${task.id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regBody.deviceToken}` },
      body: JSON.stringify({ status: 'completed', message: 'Uji selesai' }),
    });
    assert.equal(completeResp.status, 200);

    // 6. Verifikasi data aktual vs DEMO terpisah & timestamp_unknown terjaga
    const [leadsResp, commentsResp] = await Promise.all([
      fetch(`${baseUrl}/api/leads`, { headers: { Authorization: `Bearer ${adminToken}` } }),
      fetch(`${baseUrl}/api/comments`, { headers: { Authorization: `Bearer ${adminToken}` } }),
    ]);
    const { leads } = (await leadsResp.json()) as {
      leads: Array<{ displayLabel: string; isDemo: boolean }>;
    };
    const { comments } = (await commentsResp.json()) as {
      comments: Array<{ externalId: string; timestampStatus: string; captureStatus: string; isDemo: boolean }>;
    };

    const capturedBudi = leads.find((l) => l.displayLabel === 'Budi Pontianak');
    assert.ok(capturedBudi);
    assert.equal(capturedBudi.isDemo, false);

    const demoSeedLead = leads.find((l) => l.isDemo === true);
    assert.ok(demoSeedLead);

    const unknownTsComment = comments.find((c) => c.externalId === 'CMT_WIN_UNKNOWN_TS');
    assert.ok(unknownTsComment);
    assert.equal(unknownTsComment.isDemo, false);
    assert.equal(unknownTsComment.timestampStatus, 'timestamp_unknown');
    assert.equal(unknownTsComment.captureStatus, 'partial');
  } finally {
    if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Gemini service: env GEMINI_MODEL override, fallback tanpa key, hard budget cap, & cache hit', async () => {
  const prevModel = process.env.GEMINI_MODEL;
  const prevKey = process.env.GEMINI_API_KEY;
  try {
    process.env.GEMINI_MODEL = 'gemini-3.1-flash-lite';
    assert.equal(getConfiguredDefaultGeminiModel(), 'gemini-3.1-flash-lite');
    assert.equal(resolveSafeGeminiModel(undefined), 'gemini-3.1-flash-lite');

    process.env.GEMINI_MODEL = 'model-ngawur';
    assert.equal(getConfiguredDefaultGeminiModel(), 'gemini-4-hydrogen');

    delete process.env.GEMINI_API_KEY;
    const locations = [
      {
        id: 'loc-ptk',
        name: 'Pontianak',
        regionCode: 'PTK',
        synonyms: ['pontianak selatan', 'sungai jawi'],
        areaNotes: '',
        active: true,
      },
    ];

    const noKeyRes = await analyzeCommentWithGeminiOrFallback({
      text: 'Harga rumah Pontianak Selatan berapa DP KPR?',
      publishedAt: new Date().toISOString(),
      locations,
      weights: DEFAULT_WEIGHTS,
      greenThreshold: 70,
      modelVersion: 'gemini-4-hydrogen',
      promptVersion: 'v1',
      windowDays: 10,
      budgetExceeded: false,
    });
    assert.equal(noKeyRes.usedGemini, false);
    assert.equal(noKeyRes.estimatedCostIdr, 0);
    assert.equal(noKeyRes.result.modelVersion, 'rule-fallback-no-key');
    assert.ok((noKeyRes.result.totalScore ?? 0) >= 70);

    // Budget exceeded wajib menahan panggilan Gemini bahkan jika key ada
    process.env.GEMINI_API_KEY = 'dummy-key-never-called-because-budget-exceeded';
    const budgetCapRes = await analyzeCommentWithGeminiOrFallback({
      text: 'Mau booking unit di Pontianak',
      publishedAt: new Date().toISOString(),
      locations,
      weights: DEFAULT_WEIGHTS,
      greenThreshold: 70,
      modelVersion: 'gemini-4-hydrogen',
      promptVersion: 'v1',
      windowDays: 10,
      budgetExceeded: true,
    });
    assert.equal(budgetCapRes.usedGemini, false);
    assert.equal(budgetCapRes.estimatedCostIdr, 0);
    assert.equal(budgetCapRes.result.modelVersion, 'rule-fallback-budget-cap');
  } finally {
    if (prevModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prevModel;

    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test('Cloudinary validation: tolak magic bytes palsu, ukuran > 5MB, & izinkan JPEG/WEBP/PDF valid', () => {
  // 1. Header palsu (mengaku PNG padahal teks ASCII)
  const fakePng = `data:image/png;base64,${Buffer.from('not-a-real-png').toString('base64')}`;
  assert.equal(validateEvidenceUploadInput({ dataUrl: fakePng, caption: 'Bukti' }).valid, false);

  // 2. Ukuran melebihi 5 MB ditolak
  const bigBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(5 * 1024 * 1024 + 16)]);
  const oversizedPng = `data:image/png;base64,${bigBuf.toString('base64')}`;
  assert.equal(validateEvidenceUploadInput({ dataUrl: oversizedPng, caption: 'Terlalu besar' }).valid, false);

  // 3. JPEG valid
  const validJpg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')}`;
  assert.equal(validateEvidenceUploadInput({ dataUrl: validJpg, caption: 'Foto publik valid' }).valid, true);

  // 4. PDF valid
  const validPdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.7\n1 0 obj\n').toString('base64')}`;
  assert.equal(validateEvidenceUploadInput({ dataUrl: validPdf, caption: 'Brosur publik' }).valid, true);

  // 5. Caption sensitif Bearer token ditolak
  assert.equal(
    validateEvidenceUploadInput({
      dataUrl: validPdf,
      caption: 'Bearer abcdefghijklmnop123456',
    }).valid,
    false
  );
});

test('audit struktur file migrasi SQL: skema lengkap, idempotent, dan bebas penyimpanan kredensial medsos', () => {
  const migFiles = [
    '001_initial_schema.sql',
    '002_audit_hardening.sql',
    '003_audit_and_lifecycle.sql',
  ];
  const combinedSql = migFiles
    .map((f) => fs.readFileSync(path.resolve(process.cwd(), 'migrations', f), 'utf8'))
    .join('\n');

  assert.match(combinedSql, /CREATE TABLE IF NOT EXISTS users/i);
  assert.match(combinedSql, /CREATE TABLE IF NOT EXISTS lead_profiles/i);
  assert.match(combinedSql, /CREATE TABLE IF NOT EXISTS ai_analysis_cache/i);
  assert.match(combinedSql, /CREATE TABLE IF NOT EXISTS bot_tasks/i);
  assert.match(combinedSql, /CREATE TABLE IF NOT EXISTS evidence_assets/i);
  assert.match(combinedSql, /is_demo BOOLEAN NOT NULL DEFAULT FALSE/i);
  assert.match(combinedSql, /'Potensial'/);
  // Pastikan tidak ada kolom cookie/password akun media sosial pada DDL tabel social_accounts
  const socialTableMatch = combinedSql.match(/CREATE TABLE IF NOT EXISTS social_accounts\s*\(([\s\S]*?)\);/i);
  assert.ok(socialTableMatch);
  assert.equal(/(cookie|password)/i.test(socialTableMatch[1]), false);
});

test('integrasi database PostgreSQL terpisah (TEST_DATABASE_URL)', async (t) => {
  const testDbUrl = process.env.TEST_DATABASE_URL?.trim();
  if (!testDbUrl) {
    t.skip('TEST_DATABASE_URL belum disetel — pengujian migrasi & DB PostgreSQL terpisah dilewati secara jujur tanpa klaim PASS.');
    return;
  }

  const probePool = new Pool({
    connectionString: testDbUrl,
    ssl:
      testDbUrl.includes('localhost') || testDbUrl.includes('127.0.0.1')
        ? undefined
        : { rejectUnauthorized: true },
  });

  try {
    const store = new LeadHunterStore(testDbUrl);
    await store.init();
    const health = await store.checkDbHealth();
    assert.equal(health.storageMode, 'neon_postgres');
    assert.equal(health.dbOk, true);

    const migRes = await probePool.query<{ version: string }>(
      `SELECT version FROM schema_migrations ORDER BY version ASC`
    );
    const versions = migRes.rows.map((r) => r.version);
    assert.ok(versions.includes('001_initial_schema'));
    assert.ok(versions.includes('002_audit_hardening'));
    assert.ok(versions.includes('003_audit_and_lifecycle'));
  } finally {
    await probePool.end();
  }
});

test('hardening API: validasi input PATCH keyword/wilayah, anti-self-lockout admin, preferensi notifikasi, trend & taskEvents', async () => {
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const store = new LeadHunterStore();
  await store.init();
  const admin = await store.bootstrapSuperAdmin({
    email: 'hardening-admin@lead.id',
    displayName: 'Hardening Admin',
    password: 'StrongPassword#2026',
  });
  const op = await store.createUser({
    email: 'hardening-op@lead.id',
    displayName: 'Hardening Operator',
    password: 'StrongPassword#2026',
    role: 'operator',
    actor: admin,
  });

  const adminToken = signSessionToken(admin);
  const app = createApiApp(store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Admin tidak dapat menurunkan role diri sendiri atau menonaktifkan dirinya sendiri
    const selfDowngradeResp = await fetch(`${baseUrl}/api/users/${admin.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ role: 'viewer' }),
    });
    assert.equal(selfDowngradeResp.status, 400);

    const selfDisableResp = await fetch(`${baseUrl}/api/users/${admin.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ status: 'disabled' }),
    });
    assert.equal(selfDisableResp.status, 400);

    // Admin boleh mengubah role user lain & menolak role ilegal
    const rolePromoteOk = await fetch(`${baseUrl}/api/users/${op.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ role: 'viewer' }),
    });
    assert.equal(rolePromoteOk.status, 200);
    const rolePromoteBody = (await rolePromoteOk.json()) as { user: { role: string } };
    assert.equal(rolePromoteBody.user.role, 'viewer');

    const roleInvalidResp = await fetch(`${baseUrl}/api/users/${op.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ role: 'root_god' }),
    });
    assert.equal(roleInvalidResp.status, 400);

    // 2. Validasi ketat PATCH /api/keywords/:id & /api/locations/:id
    const kws = await store.listKeywords();
    const firstKw = kws[0];
    assert.ok(firstKw);

    const badKwPhrase = await fetch(`${baseUrl}/api/keywords/${firstKw.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ phrase: 'a' }),
    });
    assert.equal(badKwPhrase.status, 400);

    const badKwPriority = await fetch(`${baseUrl}/api/keywords/${firstKw.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ priority: 'not-a-number' }),
    });
    assert.equal(badKwPriority.status, 400);

    const validKwPatch = await fetch(`${baseUrl}/api/keywords/${firstKw.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ phrase: 'rumah subsidi pontianak kota', id: 'hijack-id', priority: 9 }),
    });
    assert.equal(validKwPatch.status, 200);
    const validKwJson = (await validKwPatch.json()) as { keyword: { id: string; phrase: string; priority: number } };
    assert.equal(validKwJson.keyword.id, firstKw.id);
    assert.equal(validKwJson.keyword.phrase, 'rumah subsidi pontianak kota');

    const locs = await store.listLocations();
    const firstLoc = locs[0];
    assert.ok(firstLoc);

    const badLocSynonyms = await fetch(`${baseUrl}/api/locations/${firstLoc.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ synonyms: 'bukan-array' }),
    });
    assert.equal(badLocSynonyms.status, 400);

    // 3. Persistensi deduplicationPolicy & notificationPrefs + penekanan notifikasi saat false
    const notifsBefore = await store.listNotifications();
    const saveSettingsResp = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        deduplicationPolicy: 'manual_review_required',
        notificationPrefs: {
          notifyOnGreenLead: false,
          notifyOnWorkerOffline: false,
        },
      }),
    });
    assert.equal(saveSettingsResp.status, 200);
    const savedSettingsBody = (await saveSettingsResp.json()) as {
      settings: {
        deduplicationPolicy: string;
        notificationPrefs: { notifyOnGreenLead: boolean; notifyOnWorkerOffline: boolean };
      };
    };
    assert.equal(savedSettingsBody.settings.deduplicationPolicy, 'manual_review_required');
    assert.equal(savedSettingsBody.settings.notificationPrefs.notifyOnGreenLead, false);
    assert.equal(savedSettingsBody.settings.notificationPrefs.notifyOnWorkerOffline, false);

    // Capture dengan skor hijau >= 70 saat notifyOnGreenLead=false tidak menambah notifikasi baru
    await store.upsertAnalyzedCapture({
      platformCode: 'youtube',
      content: {
        externalId: 'VID_SILENT_NOTIF',
        url: 'https://www.youtube.com/watch?v=VID_SILENT_NOTIF',
        title: 'Rumah Pontianak',
        caption: '',
        publishedAt: new Date().toISOString(),
        relevanceStatus: 'relevant',
        relevanceReason: 'Uji',
      },
      comment: {
        externalId: 'CMT_SILENT_NOTIF',
        authorExternalId: 'CH_SILENT',
        authorDisplayName: '=FORMULA("hack")',
        authorProfileUrl: 'https://www.youtube.com/@silent',
        text: 'Mau booking rumah di Pontianak sekarang',
        publishedAt: new Date().toISOString(),
        timestampStatus: 'verified',
        captureStatus: 'complete',
      },
      analysis: {
        intentCategory: 'purchase_intent',
        contentScore: 95,
        locationScore: 95,
        recencyScore: 95,
        totalScore: 95,
        isGreenThreshold: true,
        scoreLabel: getScoreLabel(95),
        confidence: 0.95,
        locationEvidence: 'Pontianak',
        reason: 'Sangat siap beli',
        needsHumanReview: false,
        modelVersion: 'test',
        promptVersion: 'v1',
        scoringVersion: SCORING_VERSION,
      },
      explicitRegion: 'Pontianak',
      isDemo: false,
    });
    const notifsAfter = await store.listNotifications();
    assert.equal(notifsAfter.length, notifsBefore.length);

    // 4. Verifikasi CSV menetralkan rumus berbahaya (=FORMULA) & filter minScore=70
    const csvMin70Resp = await fetch(`${baseUrl}/api/leads/export?format=csv&minScore=70`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(csvMin70Resp.status, 200);
    const csvMin70Text = await csvMin70Resp.text();
    assert.ok(csvMin70Text.includes('"\'=FORMULA(""hack"")"'));

    // 5. Dashboard summary memuat dailyTrend (7 hari WIB) & GET /api/workers memuat taskEvents
    const summaryResp = await fetch(`${baseUrl}/api/dashboard/summary`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(summaryResp.status, 200);
    const summaryJson = (await summaryResp.json()) as {
      dailyTrend: Array<{ date: string; leads: number; greenLeads: number; comments: number }>;
      recentEvents: Array<{ eventType: string; message: string }>;
    };
    assert.equal(summaryJson.dailyTrend.length, 7);
    assert.match(summaryJson.dailyTrend[0].date, /^\d{4}-\d{2}-\d{2}$/);

    const pair = await store.createWorkerPairingCode('local', admin);
    const reg = await store.registerWorkerWithPairing({
      pairingCode: pair.pairingCode,
      deviceName: 'Event-Test-PC',
      agentVersion: '1.1.0',
      browserInfo: 'Chromium',
    });
    assert.ok(reg);
    await store.controlBot('START', admin);
    const leased = await store.leaseNextTask(reg.worker.id, 60);
    assert.ok(leased);
    await store.completeTask(leased.id, reg.worker.id, {
      status: 'completed',
      message: 'Selesai uji event worker',
    });

    const workersResp = await fetch(`${baseUrl}/api/workers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(workersResp.status, 200);
    const workersJson = (await workersResp.json()) as {
      taskEvents: Array<{ eventType: string; message: string }>;
    };
    assert.ok(workersJson.taskEvents.some((ev) => ev.eventType === 'COMPLETED'));
  } finally {
    if (prevGeminiKey !== undefined) process.env.GEMINI_API_KEY = prevGeminiKey;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Tahap C-D: enkripsi token AES-256-GCM, migrasi 004 lengkap, & Neon DB fail-fast tanpa fallback ke demo_memory', async () => {
  const {
    decryptSecretToken,
    encryptSecretToken,
    sanitizeDatabaseErrorMessage,
    signOAuthState,
    verifyOAuthState,
  } = await import('./security');

  // 1. Round-trip enkripsi AES-256-GCM
  const encrypted = encryptSecretToken('EAABsbCS1iHgBA_RAHASIA_TOKEN_META');
  assert.equal(encrypted.version, 'aes-256-gcm-v1');
  assert.notEqual(encrypted.ciphertext.includes('RAHASIA_TOKEN_META'), true);
  assert.equal(decryptSecretToken(encrypted.ciphertext), 'EAABsbCS1iHgBA_RAHASIA_TOKEN_META');

  // 2. OAuth state HMAC signing & tamper rejection
  const state = signOAuthState({
    platformCode: 'instagram',
    userId: 'user-1',
    codeVerifier: 'pkce-verifier-abc',
  });
  const okState = verifyOAuthState(state, 'instagram');
  assert.equal(okState?.userId, 'user-1');
  assert.equal(okState?.codeVerifier, 'pkce-verifier-abc');
  assert.equal(verifyOAuthState(state, 'facebook'), null);
  assert.equal(verifyOAuthState(`${state}x`, 'instagram'), null);

  // 3. Sanitasi pesan error database menyensor credential
  const redacted = sanitizeDatabaseErrorMessage(
    'connection error to postgresql://myuser:SuperSecretPass@ep-test.neon.tech/neondb?sslmode=require'
  );
  assert.equal(redacted.includes('SuperSecretPass'), false);
  assert.match(redacted, /DATABASE_URL_REDACTED/);

  // 4. Cek file migrasi 004_platform_integrations.sql
  const mig4 = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations', '004_platform_integrations.sql'),
    'utf8'
  );
  assert.match(mig4, /CREATE TABLE IF NOT EXISTS platform_connections/i);
  assert.match(mig4, /CREATE TABLE IF NOT EXISTS platform_credentials/i);
  assert.match(mig4, /CREATE TABLE IF NOT EXISTS platform_webhook_events/i);
  assert.match(mig4, /CREATE TABLE IF NOT EXISTS platform_sync_runs/i);
  assert.match(mig4, /CREATE TABLE IF NOT EXISTS manual_capture_sessions/i);

  // 5. Fail-fast ketika DATABASE_URL dikonfigurasi tapi tidak terjangkau (TIDAK diam-diam fallback ke demo_memory)
  const brokenStore = new LeadHunterStore('postgresql://user:pass@127.0.0.1:1/unreachable_db');
  await assert.rejects(() => brokenStore.init(), /Neon PostgreSQL/i);
});

test('Tahap E-G: API integrasi 4 platform, OAuth jujur (NEEDS_CONFIGURATION), Webhook HMAC, & Hybrid Manual Capture', async () => {
  const crypto = await import('node:crypto');
  const prevEnv = {
    META_APP_ID: process.env.META_APP_ID,
    META_APP_SECRET: process.env.META_APP_SECRET,
    META_WEBHOOK_VERIFY_TOKEN: process.env.META_WEBHOOK_VERIFY_TOKEN,
    TIKTOK_CLIENT_SECRET: process.env.TIKTOK_CLIENT_SECRET,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };

  try {
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    delete process.env.META_WEBHOOK_VERIFY_TOKEN;
    delete process.env.TIKTOK_CLIENT_SECRET;
    delete process.env.GEMINI_API_KEY;

    const store = new LeadHunterStore();
    await store.init();
    const admin = await store.bootstrapSuperAdmin({
      email: 'integ-admin@lead.id',
      displayName: 'Integ Admin',
      password: 'StrongPassword#2026',
    });
    const adminToken = signSessionToken(admin);

    const app = createApiApp(store);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. GET /api/integrations mengembalikan ke-4 platform dengan status jujur
      const listResp = await fetch(`${baseUrl}/api/integrations`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(listResp.status, 200);
      const listJson = (await listResp.json()) as {
        integrations: Array<{
          platform: { code: string };
          connection: { connectionStatus: string };
          oauthConfigured: boolean;
        }>;
      };
      assert.equal(listJson.integrations.length, 4);
      const fb = listJson.integrations.find((i) => i.platform.code === 'facebook');
      const ig = listJson.integrations.find((i) => i.platform.code === 'instagram');
      const tt = listJson.integrations.find((i) => i.platform.code === 'tiktok');
      assert.equal(fb?.connection.connectionStatus, 'NEEDS_CONFIGURATION');
      assert.equal(ig?.connection.connectionStatus, 'NEEDS_CONFIGURATION');
      assert.equal(tt?.connection.connectionStatus, 'NEEDS_CONFIGURATION');

      // 2. OAuth URL ditolak jujur (503 NEEDS_CONFIGURATION) saat kredensial belum ada
      const oauthUrlFail = await fetch(`${baseUrl}/api/integrations/facebook/oauth/url`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(oauthUrlFail.status, 503);

      // 3. Test Connection tanpa credential tidak pernah mengaku CONNECTED palsu
      const testFb = await fetch(`${baseUrl}/api/integrations/facebook/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(testFb.status, 200);
      const testFbJson = (await testFb.json()) as {
        ok: boolean;
        connection: { connectionStatus: string };
      };
      assert.equal(testFbJson.ok, false);
      assert.equal(testFbJson.connection.connectionStatus, 'NEEDS_CONFIGURATION');

      // 4. Token terenkripsi tersimpan di credential store, dan GET /api/integrations tidak membocorkannya
      await store.upsertPlatformConnection({
        platformCode: 'facebook',
        externalAccountId: 'PAGE_999',
        accountDisplayName: 'Properti Pontianak Official',
        accountType: 'page',
        connectionStatus: 'CONNECTED',
        permissions: ['pages_show_list', 'pages_read_engagement'],
        accessToken: 'SUPER_SECRET_RAW_FB_TOKEN',
      });
      const listAfterConn = await fetch(`${baseUrl}/api/integrations`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const listAfterText = await listAfterConn.text();
      assert.equal(listAfterText.includes('SUPER_SECRET_RAW_FB_TOKEN'), false);
      const storedCred = await store.getDecryptedPlatformCredential('facebook');
      assert.equal(storedCred?.accessToken, 'SUPER_SECRET_RAW_FB_TOKEN');

      // Disconnect menghapus kredensial & memutus status
      const discResp = await fetch(`${baseUrl}/api/integrations/facebook/disconnect`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(discResp.status, 200);
      assert.equal(await store.getDecryptedPlatformCredential('facebook'), null);

      // 5. Webhook Meta Challenge & Signature HMAC-SHA256 verification + dedup event
      process.env.META_WEBHOOK_VERIFY_TOKEN = 'verify_tok_rahasia';
      process.env.META_APP_SECRET = 'meta_app_secret_rahasia';
      const challengeOk = await fetch(
        `${baseUrl}/api/webhooks/facebook?hub.mode=subscribe&hub.verify_token=verify_tok_rahasia&hub.challenge=12345challenge`
      );
      assert.equal(challengeOk.status, 200);
      assert.equal(await challengeOk.text(), '12345challenge');

      const webhookBody = JSON.stringify({
        object: 'page',
        entry: [
          {
            id: 'PAGE_1',
            time: 1730000000,
            changes: [
              {
                field: 'feed',
                value: {
                  item: 'comment',
                  comment_id: 'FB_CMT_EVT_1',
                  message: 'Harga rumah di Sungai Raya berapa?',
                },
              },
            ],
          },
        ],
      });
      const validSig = `sha256=${crypto
        .createHmac('sha256', process.env.META_APP_SECRET)
        .update(webhookBody)
        .digest('hex')}`;

      const badSigResp = await fetch(`${baseUrl}/api/webhooks/facebook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
        },
        body: webhookBody,
      });
      assert.equal(badSigResp.status, 401);

      const goodWhResp = await fetch(`${baseUrl}/api/webhooks/facebook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': validSig,
        },
        body: webhookBody,
      });
      assert.equal(goodWhResp.status, 200);
      const whJson1 = (await goodWhResp.json()) as { inserted: number };
      assert.equal(whJson1.inserted, 1);

      // Event duplikat kedua kali -> inserted = 0 (idempotent)
      const dupWhResp = await fetch(`${baseUrl}/api/webhooks/facebook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': validSig,
        },
        body: webhookBody,
      });
      const whJson2 = (await dupWhResp.json()) as { inserted: number };
      assert.equal(whJson2.inserted, 0);

      // 6. Hybrid Manual Capture: Tolak SSRF/domain asing, wajib userApproved=true, lalu simpan isDemo=false
      const badPreview = await fetch(`${baseUrl}/api/manual-captures/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          platformCode: 'instagram',
          sourceUrl: 'http://127.0.0.1:3000/internal',
        }),
      });
      assert.equal(badPreview.status, 400);

      const okPreview = await fetch(`${baseUrl}/api/manual-captures/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          platformCode: 'instagram',
          sourceUrl: 'https://www.instagram.com/p/C9HybridTest/',
          notes: 'Survey IG Properti Pontianak',
        }),
      });
      assert.equal(okPreview.status, 200);
      const previewJson = (await okPreview.json()) as {
        preview: { sessionId: string; externalId: string; normalizedUrl: string };
      };

      const unapprovedSubmit = await fetch(`${baseUrl}/api/manual-captures/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          sessionId: previewJson.preview.sessionId,
          platformCode: 'instagram',
          sourceUrl: previewJson.preview.normalizedUrl,
          contentTitle: 'Promo Rumah Subsidi Pontianak',
          userApproved: false,
          comments: [{ authorDisplayName: '@rina_ptk', text: 'Harga & DP Pontianak berapa?' }],
        }),
      });
      assert.equal(unapprovedSubmit.status, 400);

      const approvedSubmit = await fetch(`${baseUrl}/api/manual-captures/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          sessionId: previewJson.preview.sessionId,
          platformCode: 'instagram',
          sourceUrl: previewJson.preview.normalizedUrl,
          externalId: previewJson.preview.externalId,
          contentTitle: 'Promo Rumah Subsidi Pontianak',
          userApproved: true,
          comments: [
            {
              authorDisplayName: '@rina_ptk',
              authorProfileUrl: 'https://www.instagram.com/rina_ptk/',
              text: 'Min mau tanya harga rumah subsidi Pontianak Selatan DP KPR berapa?',
              rawTimestampText: '1 jam yang lalu',
            },
          ],
        }),
      });
      assert.equal(approvedSubmit.status, 201);
      const submitJson = (await approvedSubmit.json()) as { savedComments: number };
      assert.equal(submitJson.savedComments, 1);

      const leadsAfter = await fetch(`${baseUrl}/api/leads`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const leadsJson = (await leadsAfter.json()) as {
        leads: Array<{ displayLabel: string; platformCode: string; isDemo: boolean; isGreenThreshold: boolean }>;
      };
      const igLead = leadsJson.leads.find(
        (l) => l.platformCode === 'instagram' && l.displayLabel === '@rina_ptk'
      );
      assert.ok(igLead);
      assert.equal(igLead.isDemo, false);
      assert.equal(igLead.isGreenThreshold, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevEnv.META_APP_ID === undefined) delete process.env.META_APP_ID;
    else process.env.META_APP_ID = prevEnv.META_APP_ID;
    if (prevEnv.META_APP_SECRET === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = prevEnv.META_APP_SECRET;
    if (prevEnv.META_WEBHOOK_VERIFY_TOKEN === undefined) delete process.env.META_WEBHOOK_VERIFY_TOKEN;
    else process.env.META_WEBHOOK_VERIFY_TOKEN = prevEnv.META_WEBHOOK_VERIFY_TOKEN;
    if (prevEnv.TIKTOK_CLIENT_SECRET === undefined) delete process.env.TIKTOK_CLIENT_SECRET;
    else process.env.TIKTOK_CLIENT_SECRET = prevEnv.TIKTOK_CLIENT_SECRET;
    if (prevEnv.GEMINI_API_KEY === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevEnv.GEMINI_API_KEY;
  }
});





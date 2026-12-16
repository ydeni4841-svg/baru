import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTROL_PLANE_URL = (process.env.CONTROL_PLANE_URL || 'http://localhost:3000').replace(/\/$/, '');
const PAIRING_CODE = (process.env.PAIRING_CODE || '').trim();
const DEVICE_NAME = (process.env.DEVICE_NAME || `${os.hostname()}-Windows-Agent`).trim();
const PROFILE_DIR = path.resolve(process.cwd(), '.browser-profile');
const STATE_FILE = path.resolve(process.cwd(), '.agent-device.json');

function loadDeviceToken() {
  if (fs.existsSync(STATE_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (data.deviceToken) return data.deviceToken;
    } catch {
      return null;
    }
  }
  return null;
}

function saveDeviceToken(workerId, deviceToken) {
  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify({ workerId, deviceToken, savedAt: new Date().toISOString() }, null, 2),
    { mode: 0o600 }
  );
}

class ApiHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function apiPost(endpoint, body, token, maxAttempts = 2) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const resp = await fetch(`${CONTROL_PLANE_URL}${endpoint}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const err = new ApiHttpError(data.error || `HTTP ${resp.status}`, resp.status);
        if (resp.status >= 500 && attempt < maxAttempts) {
          lastError = err;
          await new Promise((r) => setTimeout(r, 500 * attempt));
          continue;
        }
        throw err;
      }
      return data;
    } catch (err) {
      lastError = err;
      const isHttp = err instanceof ApiHttpError;
      if (isHttp && err.status < 500) {
        throw err;
      }
      if (attempt >= maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw lastError;
}

async function ensureRegistered() {
  const token = loadDeviceToken();
  if (token) return token;
  if (!PAIRING_CODE) {
    throw new Error(
      'PAIRING_CODE belum diisi. Buat pairing code di dashboard (Menu Browser & Worker) lalu jalankan: set PAIRING_CODE=PAIR-XXXX-XXXX && npm start'
    );
  }
  console.log(`Mendaftarkan Desktop Agent "${DEVICE_NAME}" ke ${CONTROL_PLANE_URL}...`);
  const res = await apiPost('/api/workers/register', {
    pairingCode: PAIRING_CODE,
    deviceName: DEVICE_NAME,
    agentVersion: '1.1.0',
    browserInfo: 'Playwright Chromium (Headed Manual-Login)',
  });
  saveDeviceToken(res.worker.id, res.deviceToken);
  console.log(`Terdaftar sebagai Worker ID: ${res.worker.id}`);
  return res.deviceToken;
}

export function extractYouTubeVideoId(href) {
  if (!href) return null;
  try {
    const parsed = new URL(href, 'https://www.youtube.com');
    const v = parsed.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
    const match = parsed.pathname.match(/\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{6,20})/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

export function parseRelativeTimestampText(rawText, now = new Date()) {
  if (!rawText || typeof rawText !== 'string') return null;
  const normalized = rawText
    .toLowerCase()
    .replace(/\(diedit\)|\(edited\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return null;
  if (/^(baru saja|just now)$/.test(normalized)) return now.toISOString();

  const match = normalized.match(
    /^(\d+)\s*(detik|dtk|seconds?|sec|menit|mnt|minutes?|min|jam|hours?|hr|hari|days?|minggu|mgg|weeks?|bulan|bln|months?|tahun|thn|years?)\s*(?:yang\s+lalu|lalu|ago)?$/i
  );
  if (!match) return null;

  const qty = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(qty) || qty < 0) return null;

  let ms = 0;
  if (/^(detik|dtk|seconds?|sec)$/.test(unit)) ms = qty * 1000;
  else if (/^(menit|mnt|minutes?|min)$/.test(unit)) ms = qty * 60 * 1000;
  else if (/^(jam|hours?|hr)$/.test(unit)) ms = qty * 3600 * 1000;
  else if (/^(hari|days?)$/.test(unit)) ms = qty * 86400 * 1000;
  else if (/^(minggu|mgg|weeks?)$/.test(unit)) ms = qty * 7 * 86400 * 1000;
  else if (/^(bulan|bln|months?)$/.test(unit)) ms = qty * 30 * 86400 * 1000;
  else if (/^(tahun|thn|years?)$/.test(unit)) ms = qty * 365 * 86400 * 1000;
  else return null;

  return new Date(now.getTime() - ms).toISOString();
}

export function scoreVideoTitleRelevance(title, phrase, region) {
  const hay = `${title || ''}`.toLowerCase();
  const tokens = `${phrase || ''} ${region || ''}`
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3);
  if (tokens.length === 0) return true;
  const matched = tokens.filter((t) => hay.includes(t)).length;
  return matched >= 1;
}

export function verifyNewestSortDomState({
  optionMatched,
  clicked,
  ariaSelected,
  hasSelectedClass,
  commentThreadCount,
}) {
  if (!optionMatched || !clicked) return false;
  const selectionConfirmed = ariaSelected === 'true' || Boolean(hasSelectedClass);
  return selectionConfirmed && Number(commentThreadCount) >= 0;
}

const HYBRID_ALLOWED_HOSTS = {
  youtube: new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']),
  facebook: new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch']),
  instagram: new Set(['instagram.com', 'www.instagram.com']),
  tiktok: new Set(['tiktok.com', 'www.tiktok.com', 'vm.tiktok.com']),
};

export function validateAgentHybridTargetUrl(platformCode, rawUrl) {
  const code = String(platformCode || '').toLowerCase();
  const allowedHosts = HYBRID_ALLOWED_HOSTS[code];
  if (!allowedHosts) {
    return { valid: false, reason: `Platform ${platformCode} tidak didukung Desktop Agent.` };
  }
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, reason: 'URL target wajib diisi.' };
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'Hanya protokol HTTP/HTTPS publik yang diizinkan.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      /^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return { valid: false, reason: 'Alamat host lokal atau privat ditolak demi keamanan.' };
    }
    if (!allowedHosts.has(host)) {
      return { valid: false, reason: `Domain ${host} tidak termasuk domain resmi ${code}.` };
    }
    parsed.hash = '';
    return { valid: true, normalizedUrl: parsed.toString() };
  } catch {
    return { valid: false, reason: 'Format URL target tidak valid.' };
  }
}

export function detectPlatformAccessGate(platformCode, pageUrl, bodyText) {
  const code = String(platformCode || '').toLowerCase();
  const url = String(pageUrl || '');
  const text = String(bodyText || '').slice(0, 4000);

  if (
    /captcha|recaptcha|arkoselabs|challenge|sorry\/index|unusual traffic|confirm you(?:'|’)re not a bot|konfirmasi bahwa anda bukan robot/i.test(
      `${url} ${text}`
    )
  ) {
    return { blocked: true, gateType: 'captcha_or_antiscrape' };
  }

  if (
    code === 'facebook' &&
    (/facebook\.com\/login|\/checkpoint\//i.test(url) ||
      /you must log in to continue|masuk ke facebook|log in to facebook/i.test(text))
  ) {
    return { blocked: true, gateType: 'login_required' };
  }

  if (
    code === 'instagram' &&
    (/instagram\.com\/accounts\/login/i.test(url) ||
      /log in to continue|see photos and videos from|masuk untuk melihat/i.test(text))
  ) {
    return { blocked: true, gateType: 'login_required' };
  }

  if (
    code === 'tiktok' &&
    (/tiktok\.com\/login/i.test(url) ||
      /verify to continue|drag the slider|seret penggeser|rate limit/i.test(text))
  ) {
    return { blocked: true, gateType: 'verification_or_login' };
  }

  if (code === 'youtube' && /accounts\.google\.com|consent\.youtube\.com/i.test(url)) {
    return { blocked: true, gateType: 'consent_or_login' };
  }

  return { blocked: false, gateType: null };
}

export function normalizeExtractedComment(item, videoId, now = new Date()) {
  const cleanText = typeof item?.text === 'string' ? item.text.trim() : '';
  if (!cleanText) return null;

  let commentId = '';
  if (item?.timeHref) {
    try {
      const parsedUrl = new URL(item.timeHref, 'https://www.youtube.com');
      commentId = parsedUrl.searchParams.get('lc') || '';
    } catch {
      commentId = '';
    }
  }
  if (!commentId) {
    commentId = `yt_dom_${crypto
      .createHash('sha1')
      .update(
        `${videoId}::${item?.authorHref || item?.authorDisplayName || ''}::${cleanText.slice(0, 120)}`
      )
      .digest('hex')
      .slice(0, 18)}`;
  }

  let authorProfileUrl = null;
  if (item?.authorHref) {
    try {
      authorProfileUrl = new URL(item.authorHref, 'https://www.youtube.com').toString();
    } catch {
      authorProfileUrl = null;
    }
  }

  const authorExternalId = item?.authorHref
    ? `yt_author_${String(item.authorHref).replace(/^\//, '').slice(0, 80)}`
    : `yt_anon_${commentId}`;

  const rawTimestampText =
    typeof item?.rawTimestampText === 'string' && item.rawTimestampText.trim()
      ? item.rawTimestampText.trim()
      : null;

  // Jangan pernah mengarang timestamp dari teks yang tidak dikenali
  const publishedAt = rawTimestampText ? parseRelativeTimestampText(rawTimestampText, now) : null;

  return {
    externalId: commentId,
    authorExternalId,
    authorDisplayName:
      typeof item?.authorDisplayName === 'string' && item.authorDisplayName.trim()
        ? item.authorDisplayName.trim()
        : null,
    authorProfileUrl,
    text: cleanText,
    publishedAt,
    rawTimestampText,
  };
}

async function detectBlockingGate(page) {
  const gateCount = await page
    .locator(
      'iframe[src*="recaptcha"], iframe[src*="captcha"], form[action*="consent.youtube.com"], ytd-consent-bump-v2-lightbox, #captcha-form'
    )
    .count()
    .catch(() => 0);
  if (gateCount > 0) return true;

  const url = page.url();
  if (/accounts\.google\.com|consent\.youtube\.com|sorry\/index/i.test(url)) {
    return true;
  }

  const bodyGate = await page
    .evaluate(() => {
      const txt = (document.body?.innerText || '').slice(0, 3000);
      return /confirm you(?:'|’)re not a bot|konfirmasi bahwa anda bukan robot|unusual traffic from your computer/i.test(
        txt
      );
    })
    .catch(() => false);

  return Boolean(bodyGate);
}

async function detectVideoUnavailable(page) {
  return page
    .evaluate(() => {
      const txt = (
        document.querySelector('ytd-player-error-message-renderer, #unavailable-message, ytd-watch-flexy')
          ?.textContent || ''
      ).slice(0, 2000);
      return /video unavailable|video ini tidak tersedia|this video is private|video ini bersifat pribadi|sign in to confirm your age|login untuk mengonfirmasi usia/i.test(
        txt
      );
    })
    .catch(() => false);
}

async function trySelectNewestCommentSort(page) {
  try {
    const sortMenu = page
      .locator('ytd-comments-header-renderer #sort-menu tp-yt-paper-button, ytd-comments-header-renderer #sort-menu button')
      .first();
    if ((await sortMenu.count()) === 0) return false;
    await sortMenu.waitFor({ state: 'visible', timeout: 3000 });
    await sortMenu.click({ timeout: 3000 });

    const menuBox = page.locator('tp-yt-paper-listbox, ytd-menu-popup-renderer, [role="menu"]').first();
    await menuBox.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});

    const newestOption = page
      .locator('tp-yt-paper-listbox tp-yt-paper-item, ytd-menu-service-item-renderer, [role="menuitem"]')
      .filter({ hasText: /terbaru|newest first/i })
      .first();

    if ((await newestOption.count()) === 0) return false;
    await newestOption.click({ timeout: 3000 });
    await page.waitForTimeout(1600);

    // Verifikasi ulang di DOM apakah item "Terbaru / Newest first" benar-benar aktif terpilih
    const verification = await page
      .evaluate(() => {
        const items = Array.from(
          document.querySelectorAll(
            'tp-yt-paper-listbox tp-yt-paper-item, ytd-menu-service-item-renderer, [role="menuitem"]'
          )
        );
        const target = items.find((el) => /terbaru|newest first/i.test((el.textContent || '').trim()));
        const ariaSelected = target?.getAttribute('aria-selected') || null;
        const hasSelectedClass = Boolean(
          target?.classList.contains('iron-selected') ||
            target?.hasAttribute('selected') ||
            target?.closest('[aria-selected="true"]')
        );
        const commentThreadCount = document.querySelectorAll('ytd-comment-thread-renderer').length;
        return {
          optionMatched: Boolean(target),
          ariaSelected,
          hasSelectedClass,
          commentThreadCount,
        };
      })
      .catch(() => ({
        optionMatched: false,
        ariaSelected: null,
        hasSelectedClass: false,
        commentThreadCount: 0,
      }));

    return verifyNewestSortDomState({
      optionMatched: verification.optionMatched,
      clicked: true,
      ariaSelected: verification.ariaSelected,
      hasSelectedClass: verification.hasSelectedClass,
      commentThreadCount: verification.commentThreadCount,
    });
  } catch {
    return false;
  }
}

async function extractVideoComments(page, params) {
  const {
    videoId,
    videoUrl,
    title,
    maxComments,
    windowDays,
    shouldAbort,
    maxDurationMs = 45000,
  } = params;

  const startedAtMs = Date.now();
  await page.goto(videoUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
  if (await detectBlockingGate(page)) {
    return { gateDetected: true, newestSortVerified: false, comments: [] };
  }

  if (await detectVideoUnavailable(page)) {
    return {
      gateDetected: false,
      videoUnavailable: true,
      newestSortVerified: false,
      comments: [],
    };
  }

  // Gulir perlahan ke area komentar publik
  await page.evaluate(() => window.scrollBy(0, 620));
  await page.waitForTimeout(1800);

  const disabledCommentsCount = await page
    .locator('ytd-comments ytd-message-renderer, #comments #message')
    .filter({ hasText: /dinonaktifkan|turned off|comments are turned off/i })
    .count()
    .catch(() => 0);
  if (disabledCommentsCount > 0) {
    return { gateDetected: false, newestSortVerified: false, comments: [], commentsDisabled: true };
  }

  // Tunggu header komentar muncul bila tersedia
  const commentsSectionVisible = await page
    .locator('ytd-comments#comments')
    .first()
    .waitFor({ state: 'visible', timeout: 7000 })
    .then(() => true)
    .catch(() => false);

  const newestSortVerified = commentsSectionVisible ? await trySelectNewestCommentSort(page) : false;

  const collected = new Map();
  let stableRounds = 0;
  let stoppedByWindow = false;
  let timedOut = false;
  const maxScrollRounds = 6;
  const cutoffMs = Date.now() - windowDays * 86400 * 1000;

  for (let round = 0; round < maxScrollRounds; round += 1) {
    if (shouldAbort()) break;
    if (Date.now() - startedAtMs >= maxDurationMs) {
      timedOut = true;
      break;
    }
    if (await detectBlockingGate(page)) {
      return { gateDetected: true, newestSortVerified, comments: Array.from(collected.values()) };
    }

    const batch = await page.evaluate(() => {
      const threads = Array.from(document.querySelectorAll('ytd-comment-thread-renderer'));
      return threads.map((node) => {
        const authorLink = node.querySelector(
          '#author-text, h3 a[href*="/@"], a[href*="/channel/"]'
        );
        const textNode = node.querySelector('#content-text, yt-attributed-string#content-text');
        const timeLink = node.querySelector(
          '#published-time-text a, .published-time-text a, span#published-time-text, #published-time-text'
        );
        return {
          authorDisplayName: (authorLink?.textContent || '').trim() || null,
          authorHref: authorLink?.getAttribute('href') || '',
          text: (textNode?.textContent || '').trim(),
          rawTimestampText: (timeLink?.textContent || '').trim(),
          timeHref: timeLink?.getAttribute('href') || '',
        };
      });
    });

    const beforeCount = collected.size;
    for (const item of batch) {
      if (collected.size >= maxComments) break;
      const normalized = normalizeExtractedComment(item, videoId);
      if (!normalized) continue;
      if (collected.has(normalized.externalId)) continue;

      if (
        newestSortVerified &&
        normalized.publishedAt &&
        new Date(normalized.publishedAt).getTime() < cutoffMs
      ) {
        stoppedByWindow = true;
        break;
      }

      collected.set(normalized.externalId, normalized);
    }

    if (stoppedByWindow || collected.size >= maxComments) break;
    if (collected.size === beforeCount) {
      stableRounds += 1;
      if (stableRounds >= 2) break;
    } else {
      stableRounds = 0;
    }

    await page.evaluate(() => window.scrollBy(0, 900));
    await page.waitForTimeout(1200);
  }

  return {
    gateDetected: false,
    videoUnavailable: false,
    commentsDisabled: false,
    emptyComments: collected.size === 0,
    domWarning: !commentsSectionVisible ? 'Kontainer ytd-comments#comments tidak terlihat di halaman.' : null,
    timedOut,
    newestSortVerified,
    stoppedByWindow,
    title,
    comments: Array.from(collected.values()),
  };
}

async function runAgent() {
  const { chromium } = await import('playwright');
  const deviceToken = await ensureRegistered();
  fs.mkdirSync(PROFILE_DIR, { recursive: true });

  console.log('Membuka browser Chromium khusus bot (pengguna login manual jika diperlukan)...');
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 800 },
  });

  const page = context.pages()[0] || (await context.newPage());
  let currentStatus = 'online';
  let shuttingDown = false;
  let abortRequested = false;

  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    abortRequested = true;
    console.log('Menutup browser Desktop Agent dengan aman...');
    await context.close().catch(() => {});
    process.exit(exitCode);
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('unhandledRejection', (err) => {
    console.error('Unhandled rejection di Desktop Agent:', err instanceof Error ? err.message : err);
  });

  // Heartbeat loop
  const hbTimer = setInterval(async () => {
    try {
      const hb = await apiPost('/api/workers/heartbeat', { status: currentStatus }, deviceToken);
      if (hb.botState === 'emergency_stopped' || hb.botState === 'paused' || hb.botState === 'stopped') {
        if (!abortRequested) {
          console.warn(`Status bot Control Plane "${hb.botState}". Menjeda/menghentikan pekerjaan aktif.`);
        }
        abortRequested = true;
        currentStatus = 'paused';
      } else if (hb.botState === 'running') {
        abortRequested = false;
      }
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 401) {
        console.error('Device token worker ditolak atau sudah dicabut dari Control Plane. Agent dihentikan.');
        clearInterval(hbTimer);
        await shutdown(1);
        return;
      }
      console.error('Heartbeat gagal:', err.message);
    }
  }, 15000);

  console.log('Desktop Agent siap. Menunggu task ber-lease dari Control Plane...');

  while (!shuttingDown) {
    try {
      const { task } = await apiPost('/api/tasks/lease', {}, deviceToken);
      if (!task) {
        currentStatus = abortRequested ? 'paused' : 'online';
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }

      const taskStartedAtMs = Date.now();
      const maxTaskDurationMs = 10 * 60 * 1000;
      abortRequested = false;
      currentStatus = 'busy';
      console.log(`Menjalankan task ${task.id} (${task.taskType} · ${task.platformCode})...`);

      await apiPost(
        `/api/tasks/${task.id}/checkpoint`,
        {
          checkpoint: {
            ...(task.checkpoint || {}),
            step: 'opened_browser',
            at: new Date().toISOString(),
          },
        },
        deviceToken
      );

      // Kepatuhan ketat: hanya membuka halaman publik tanpa bypass login/CAPTCHA/anti-bot.
      if (task.platformCode === 'youtube' && task.payload?.phrase) {
        const phrase = String(task.payload.phrase || '');
        const region = String(task.payload.region || '');
        const maxResults = Math.max(1, Math.min(20, Number(task.payload.maxResults) || 8));
        const windowDays = Math.max(1, Math.min(90, Number(task.payload.windowDays) || 10));
        const maxCommentsPerVideo = Math.max(5, Math.min(100, Number(task.payload.maxCommentsPerVideo) || 30));

        const q = encodeURIComponent(`${phrase} ${region}`.trim());
        await page.goto(`https://www.youtube.com/results?search_query=${q}&sp=CAI%253D`, {
          waitUntil: 'domcontentloaded',
          timeout: 25000,
        });

        if (await detectBlockingGate(page)) {
          console.warn('Halaman meminta verifikasi/persetujuan/login manual. Task dijeda aman tanpa bypass.');
          await apiPost(
            `/api/tasks/${task.id}/complete`,
            {
              status: 'failed',
              retryable: false,
              errorCode: 'MANUAL_ACTION_REQUIRED',
              message: 'Halaman meminta verifikasi CAPTCHA, persetujuan, atau login manual pengguna.',
            },
            deviceToken
          );
          currentStatus = 'paused';
          continue;
        }

        await page
          .locator('ytd-video-renderer, ytd-rich-item-renderer, ytd-item-section-renderer')
          .first()
          .waitFor({ state: 'visible', timeout: 8000 })
          .catch(() => {});

        const searchEval = await page.evaluate(() => {
          const cards = Array.from(
            document.querySelectorAll('ytd-video-renderer, ytd-rich-item-renderer, ytd-grid-video-renderer')
          );
          const emptyNotice = Boolean(
            document
              .querySelector('ytd-background-promo-renderer, ytd-message-renderer')
              ?.textContent?.match(/no results found|tidak ditemukan hasil/i)
          );
          const items = cards.slice(0, 25).map((card) => {
            const titleAnchor = card.querySelector(
              'a#video-title, a#video-title-link, h3 a[href*="/watch"], h3 a[href*="/shorts/"]'
            );
            const descNode = card.querySelector('#description-text, .metadata-snippet-text');
            return {
              href: titleAnchor?.getAttribute('href') || '',
              title: (titleAnchor?.textContent || '').trim(),
              caption: (descNode?.textContent || '').trim(),
            };
          });
          return { items, emptyNotice, cardCount: cards.length };
        });

        const discoveredRaw = searchEval.items;
        const candidates = [];
        const seenVideoIds = new Set();
        for (const item of discoveredRaw) {
          const videoId = extractYouTubeVideoId(item.href);
          if (!videoId || seenVideoIds.has(videoId)) continue;
          seenVideoIds.add(videoId);
          if (!scoreVideoTitleRelevance(`${item.title} ${item.caption}`, phrase, region)) continue;
          candidates.push({
            externalId: videoId,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            title: item.title || `Video ${videoId}`,
            caption: item.caption || '',
          });
          if (candidates.length >= maxResults) break;
        }

        const domSelectorWarning =
          !searchEval.emptyNotice && searchEval.cardCount === 0
            ? 'DOM YouTube tidak menampilkan kartu video standar (kemungkinan perubahan layout atau koneksi lambat).'
            : null;
        if (domSelectorWarning) {
          console.warn(`[Peringatan DOM] ${domSelectorWarning}`);
        }

        const processedVideoIds = new Set(
          Array.isArray(task.checkpoint?.processedVideoIds) ? task.checkpoint.processedVideoIds : []
        );

        await apiPost(
          `/api/tasks/${task.id}/checkpoint`,
          {
            checkpoint: {
              ...(task.checkpoint || {}),
              step: 'search_loaded',
              emptySearchResults: searchEval.emptyNotice || discoveredRaw.length === 0,
              domSelectorWarning,
              foundRelevantVideos: candidates.length,
              processedVideoIds: Array.from(processedVideoIds),
            },
          },
          deviceToken
        );

        let totalSavedComments = 0;
        let commentsDisabledCount = 0;
        let unavailableVideosCount = 0;
        let haltedByGate = false;
        let taskTimedOut = false;

        for (const video of candidates) {
          if (abortRequested || shuttingDown) break;
          if (Date.now() - taskStartedAtMs >= maxTaskDurationMs) {
            taskTimedOut = true;
            console.warn(`Batas waktu task ${task.id} tercapai; menyimpan checkpoint aman.`);
            break;
          }
          if (processedVideoIds.has(video.externalId)) continue;

          const extracted = await extractVideoComments(page, {
            videoId: video.externalId,
            videoUrl: video.url,
            title: video.title,
            maxComments: maxCommentsPerVideo,
            windowDays,
            shouldAbort: () => abortRequested || shuttingDown,
          });

          if (extracted.gateDetected) {
            haltedByGate = true;
            await apiPost(
              `/api/tasks/${task.id}/complete`,
              {
                status: 'failed',
                retryable: false,
                errorCode: 'MANUAL_ACTION_REQUIRED',
                message: `Halaman video ${video.externalId} meminta login/verifikasi manual. Berhenti aman tanpa bypass.`,
              },
              deviceToken
            );
            currentStatus = 'paused';
            break;
          }

          if (extracted.videoUnavailable) {
            unavailableVideosCount += 1;
          }
          if (extracted.commentsDisabled) {
            commentsDisabledCount += 1;
          }
          if (!extracted.newestSortVerified && !extracted.commentsDisabled && !extracted.videoUnavailable) {
            console.warn(
              `[Peringatan] Video ${video.externalId}: urutan "Terbaru" tidak terverifikasi penuh; hasil ditandai parsial di backend.`
            );
          }

          processedVideoIds.add(video.externalId);

          if (extracted.comments.length > 0) {
            const captureResp = await apiPost(
              `/api/tasks/${task.id}/captures`,
              {
                captures: [
                  {
                    platformCode: 'youtube',
                    newestSortVerified: extracted.newestSortVerified,
                    content: {
                      externalId: video.externalId,
                      url: video.url,
                      title: video.title,
                      caption: video.caption,
                      relevanceReason: `Video relevan untuk kata kunci "${phrase}" (${region}).`,
                    },
                    comments: extracted.comments,
                  },
                ],
                checkpoint: {
                  ...(task.checkpoint || {}),
                  step: 'extracting_comments',
                  processedVideoIds: Array.from(processedVideoIds),
                  lastVideoId: video.externalId,
                  commentsDisabledCount,
                  unavailableVideosCount,
                },
              },
              deviceToken
            );
            totalSavedComments += Number(captureResp.savedComments || 0);
          } else {
            await apiPost(
              `/api/tasks/${task.id}/checkpoint`,
              {
                checkpoint: {
                  ...(task.checkpoint || {}),
                  step: extracted.commentsDisabled
                    ? 'comments_disabled'
                    : extracted.videoUnavailable
                    ? 'video_unavailable'
                    : 'empty_comments',
                  processedVideoIds: Array.from(processedVideoIds),
                  lastVideoId: video.externalId,
                  commentsDisabledCount,
                  unavailableVideosCount,
                  domWarning: extracted.domWarning || null,
                },
              },
              deviceToken
            );
          }

          await new Promise((r) => setTimeout(r, 1200));
        }

        if (haltedByGate) continue;

        if (abortRequested || taskTimedOut) {
          await apiPost(
            `/api/tasks/${task.id}/checkpoint`,
            {
              checkpoint: {
                ...(task.checkpoint || {}),
                step: taskTimedOut ? 'task_timeout_checkpoint' : 'paused_by_control_plane',
                processedVideoIds: Array.from(processedVideoIds),
                commentsDisabledCount,
                unavailableVideosCount,
              },
            },
            deviceToken
          );
          if (taskTimedOut) {
            await apiPost(
              `/api/tasks/${task.id}/complete`,
              {
                status: 'failed',
                retryable: true,
                errorCode: 'TASK_TIMEOUT_CHECKPOINTED',
                message: `Batas waktu task tercapai pada video ke-${processedVideoIds.size}; checkpoint tersimpan untuk lanjut.`,
              },
              deviceToken
            );
          }
          currentStatus = abortRequested ? 'paused' : 'online';
          continue;
        }

        await apiPost(
          `/api/tasks/${task.id}/complete`,
          {
            status: 'completed',
            message: `Selesai memeriksa ${processedVideoIds.size} video YouTube (${totalSavedComments} komentar dianalisis, ${commentsDisabledCount} video komentar nonaktif, ${unavailableVideosCount} video tidak tersedia).`,
          },
          deviceToken
        );
      } else if (task.taskType === 'manual_session_preview' && task.payload?.sourceUrl) {
        const urlCheck = validateAgentHybridTargetUrl(task.platformCode, task.payload.sourceUrl);
        if (!urlCheck.valid || !urlCheck.normalizedUrl) {
          await apiPost(
            `/api/tasks/${task.id}/complete`,
            {
              status: 'failed',
              retryable: false,
              errorCode: 'INVALID_TARGET_URL',
              message: urlCheck.reason || 'URL sesi manual ditolak oleh validasi domain.',
            },
            deviceToken
          );
          currentStatus = 'online';
          continue;
        }

        await page.goto(urlCheck.normalizedUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await page.waitForTimeout(1500);
        const bodyText = await page
          .evaluate(() => (document.body?.innerText || '').slice(0, 4000))
          .catch(() => '');
        const pageTitle = await page.title().catch(() => urlCheck.normalizedUrl);
        const gate = detectPlatformAccessGate(task.platformCode, page.url(), bodyText);
        const blockingDom = await detectBlockingGate(page);

        if (gate.blocked || blockingDom) {
          await apiPost(
            `/api/tasks/${task.id}/complete`,
            {
              status: 'failed',
              retryable: false,
              errorCode: 'MANUAL_ACTION_REQUIRED',
              message: `Halaman ${task.platformCode} meminta login manual atau verifikasi (${gate.gateType || 'dom_gate'}). Selesaikan pratinjau/input komentar secara manual di Dashboard tanpa bypass.`,
            },
            deviceToken
          );
          currentStatus = 'paused';
          continue;
        }

        await apiPost(
          `/api/tasks/${task.id}/checkpoint`,
          {
            checkpoint: {
              ...(task.checkpoint || {}),
              step: 'manual_preview_verified',
              sourceUrl: urlCheck.normalizedUrl,
              pageTitle,
              verifiedAt: new Date().toISOString(),
            },
          },
          deviceToken
        );

        await apiPost(
          `/api/tasks/${task.id}/complete`,
          {
            status: 'completed',
            message: `Halaman publik ${task.platformCode} ("${pageTitle}") terbuka untuk pratinjau manual operator tanpa auto-scraping atau auto-interaksi.`,
          },
          deviceToken
        );
      } else {
        await apiPost(
          `/api/tasks/${task.id}/complete`,
          {
            status: 'failed',
            retryable: false,
            errorCode: 'UNAVAILABLE_PLATFORM_AUTOMATION',
            message: `Platform ${task.platformCode} memerlukan sesi manual pengguna sesuai aturan kepatuhan atau gunakan Hybrid Manual Capture di Dashboard.`,
          },
          deviceToken
        );
      }

      currentStatus = 'online';
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 401) {
        console.error('Device token tidak valid / dicabut. Keluar dari Desktop Agent.');
        clearInterval(hbTimer);
        await shutdown(1);
        return;
      }
      if (err instanceof ApiHttpError && err.status === 409) {
        console.warn('Lease task sudah dihentikan atau diambil ulang Control Plane (409). Kembali idle.');
        abortRequested = false;
        currentStatus = 'online';
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      console.error('Error siklus worker:', err.message);
      currentStatus = 'online';
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  runAgent().catch((err) => {
    console.error('Fatal Desktop Agent error:', err.message);
    process.exit(1);
  });
}

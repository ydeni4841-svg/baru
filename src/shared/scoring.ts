import type { IntentCategory, LeadLifecycleStatus, TargetLocationRecord } from './types';

export interface ScoringWeights {
  content: number;
  location: number;
  recency: number;
}

export const DEFAULT_WEIGHTS: ScoringWeights = {
  content: 0.4,
  location: 0.35,
  recency: 0.25,
};

export const DEFAULT_GREEN_THRESHOLD = 70;
export const SCORING_VERSION = 'v1.0-40-35-25';

export const ALLOWED_INTENTS: ReadonlySet<IntentCategory> = new Set([
  'price',
  'down_payment',
  'location',
  'financing',
  'availability',
  'purchase_intent',
  'general',
  'spam',
  'unknown',
]);

export function clampScore(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function getScoreLabel(totalScore: number | null): string {
  if (totalScore === null) return 'Belum dapat dinilai';
  if (totalScore >= 80) return 'Sangat potensial';
  if (totalScore >= 70) return 'Potensial / memenuhi ambang';
  if (totalScore >= 60) return 'Perlu ditinjau';
  if (totalScore >= 40) return 'Minat belum jelas';
  return 'Rendah / tidak relevan';
}

export function calculateLeadScore(params: {
  intentCategory: IntentCategory;
  contentScore: number | null;
  locationScore: number | null;
  recencyScore: number | null;
  weights?: ScoringWeights;
  threshold?: number;
}): {
  totalScore: number | null;
  isGreenThreshold: boolean;
  scoreLabel: string;
  insufficientData: boolean;
} {
  const weights = params.weights ?? DEFAULT_WEIGHTS;
  const threshold = params.threshold ?? DEFAULT_GREEN_THRESHOLD;

  // Unknown atau tidak ada data isi sama sekali tidak boleh diberi skor palsu
  if (
    params.contentScore === null ||
    (params.intentCategory === 'unknown' &&
      params.contentScore === 0 &&
      (params.locationScore === null || params.locationScore === 0))
  ) {
    return {
      totalScore: null,
      isGreenThreshold: false,
      scoreLabel: getScoreLabel(null),
      insufficientData: true,
    };
  }

  // Unknown komponen tidak boleh dianggap bukti positif (nilainya 0 dalam penjumlahan berbobot)
  const c = params.contentScore ?? 0;
  const l = params.locationScore ?? 0;
  const r = params.recencyScore ?? 0;

  const weightSum = weights.content + weights.location + weights.recency || 1;
  const rawTotal =
    (c * weights.content + l * weights.location + r * weights.recency) / weightSum;
  const totalScore = Math.max(0, Math.min(100, Math.round(rawTotal)));
  const isGreenThreshold = totalScore >= threshold;

  return {
    totalScore,
    isGreenThreshold,
    scoreLabel: getScoreLabel(totalScore),
    insufficientData: false,
  };
}

export function calculateRecencyScore(
  publishedAtInput: string | Date | null | undefined,
  capturedAtInput: string | Date = new Date(),
  windowDays = 10
): {
  recencyScore: number | null;
  timestampStatus: 'verified' | 'timestamp_unknown';
  withinWindow: boolean;
  ageDays: number | null;
} {
  if (!publishedAtInput) {
    return {
      recencyScore: null,
      timestampStatus: 'timestamp_unknown',
      withinWindow: false,
      ageDays: null,
    };
  }

  const publishedAt =
    publishedAtInput instanceof Date ? publishedAtInput : new Date(publishedAtInput);
  const capturedAt =
    capturedAtInput instanceof Date ? capturedAtInput : new Date(capturedAtInput);

  if (Number.isNaN(publishedAt.getTime()) || Number.isNaN(capturedAt.getTime())) {
    return {
      recencyScore: null,
      timestampStatus: 'timestamp_unknown',
      withinWindow: false,
      ageDays: null,
    };
  }

  const diffMs = Math.max(0, capturedAt.getTime() - publishedAt.getTime());
  const ageDays = diffMs / (1000 * 60 * 60 * 24);
  const safeWindow = Math.max(1, windowDays);

  if (ageDays <= safeWindow) {
    const score = Math.round(100 - (ageDays / safeWindow) * 50);
    return {
      recencyScore: Math.max(50, Math.min(100, score)),
      timestampStatus: 'verified',
      withinWindow: true,
      ageDays: Number(ageDays.toFixed(2)),
    };
  }

  const extraDays = ageDays - safeWindow;
  const score = Math.max(0, Math.round(30 - extraDays * 3));
  return {
    recencyScore: score,
    timestampStatus: 'verified',
    withinWindow: false,
    ageDays: Number(ageDays.toFixed(2)),
  };
}

export function detectExplicitLocation(
  text: string,
  locations: TargetLocationRecord[]
): { matchedRegion: string | null; evidence: string; locationScore: number } {
  const lower = text.toLowerCase();
  for (const loc of locations) {
    if (!loc.active) continue;
    const candidates = [loc.name, ...loc.synonyms]
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);
    for (const candidate of candidates) {
      if (lower.includes(candidate.toLowerCase())) {
        return {
          matchedRegion: loc.name,
          evidence: `Menyebut "${candidate}"`,
          locationScore: 95,
        };
      }
    }
  }
  return {
    matchedRegion: null,
    evidence: '',
    locationScore: 0,
  };
}

export function ruleBasedCommentFallback(params: {
  text: string;
  locations: TargetLocationRecord[];
  publishedAt?: string | null;
  capturedAt?: string | null;
  windowDays?: number;
  weights?: ScoringWeights;
  threshold?: number;
}): {
  intentCategory: IntentCategory;
  contentScore: number | null;
  locationScore: number;
  recencyScore: number | null;
  totalScore: number | null;
  isGreenThreshold: boolean;
  scoreLabel: string;
  confidence: number;
  locationEvidence: string;
  reason: string;
  needsHumanReview: boolean;
} {
  const cleanText = params.text.trim();
  const lower = cleanText.toLowerCase();
  const recency = calculateRecencyScore(
    params.publishedAt,
    params.capturedAt ? new Date(params.capturedAt) : new Date(),
    params.windowDays ?? 10
  );
  const loc = detectExplicitLocation(cleanText, params.locations);

  if (cleanText.length < 3) {
    const scored = calculateLeadScore({
      intentCategory: 'unknown',
      contentScore: null,
      locationScore: loc.locationScore,
      recencyScore: recency.recencyScore,
      weights: params.weights,
      threshold: params.threshold,
    });
    return {
      intentCategory: 'unknown',
      contentScore: null,
      locationScore: loc.locationScore,
      recencyScore: recency.recencyScore,
      ...scored,
      confidence: 0.2,
      locationEvidence: loc.evidence,
      reason: 'Komentar terlalu singkat sehingga belum dapat dinilai.',
      needsHumanReview: true,
    };
  }

  let intentCategory: IntentCategory = 'general';
  let contentScore = 25;
  let reason = 'Reaksi umum tanpa sinyal pembelian eksplisit.';

  if (/(http|wa\.me|promo|judi|slot|pinjol|open bo|jual akun)/i.test(lower)) {
    intentCategory = 'spam';
    contentScore = 5;
    reason = 'Terdeteksi indikasi spam atau promosi di luar topik.';
  } else if (/(mau beli|ingin beli|minat ambil|rencana ambil|booking|siap akad)/i.test(lower)) {
    intentCategory = 'purchase_intent';
    contentScore = 95;
    reason = 'Menyatakan niat membeli atau melanjutkan proses unit secara langsung.';
  } else if (/(dp|uang muka|kpr|cicilan|angsuran|tenor|subsidi|bi checking|slik)/i.test(lower)) {
    intentCategory = 'financing';
    contentScore = 88;
    reason = 'Menanyakan pembiayaan, DP, atau skema KPR.';
  } else if (/(masih ada|ready|tersedia|survei|survey|cek lokasi|kapan buka|sisa unit)/i.test(lower)) {
    intentCategory = 'availability';
    contentScore = 85;
    reason = 'Menanyakan ketersediaan unit atau jadwal survei lokasi.';
  } else if (/(harga|brp|berapa|pricelist|cash|tunai)/i.test(lower)) {
    intentCategory = 'price';
    contentScore = 76;
    reason = 'Menanyakan informasi harga atau daftar harga.';
  } else if (/(dimana|di mana|lokasi|alamat|daerah|dekat|arah)/i.test(lower)) {
    intentCategory = 'location';
    contentScore = 72;
    reason = 'Menanyakan lokasi atau akses wilayah properti.';
  }

  const scored = calculateLeadScore({
    intentCategory,
    contentScore,
    locationScore: loc.locationScore,
    recencyScore: recency.recencyScore,
    weights: params.weights,
    threshold: params.threshold,
  });

  return {
    intentCategory,
    contentScore,
    locationScore: loc.locationScore,
    recencyScore: recency.recencyScore,
    ...scored,
    confidence: intentCategory === 'general' ? 0.55 : 0.78,
    locationEvidence: loc.evidence,
    reason,
    needsHumanReview:
      scored.totalScore === null || (scored.totalScore >= 60 && scored.totalScore < 75),
  };
}

export interface RawAiPayload {
  intent_category?: string;
  content_score?: number | null;
  location_score?: number | null;
  recency_score?: number | null;
  total_score?: number | null;
  confidence?: number;
  location_evidence?: string;
  reason?: string;
  needs_human_review?: boolean;
}

export function validateAiPayload(
  rawText: string,
  params: {
    recencyScore: number | null;
    weights?: ScoringWeights;
    threshold?: number;
  }
): {
  valid: boolean;
  error?: string;
  parsed?: {
    intentCategory: IntentCategory;
    contentScore: number | null;
    locationScore: number | null;
    recencyScore: number | null;
    totalScore: number | null;
    isGreenThreshold: boolean;
    scoreLabel: string;
    confidence: number;
    locationEvidence: string;
    reason: string;
    needsHumanReview: boolean;
  };
} {
  let obj: RawAiPayload;
  try {
    const cleaned = rawText
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    obj = JSON.parse(cleaned) as RawAiPayload;
  } catch {
    return { valid: false, error: 'INVALID_JSON' };
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { valid: false, error: 'NOT_AN_OBJECT' };
  }

  const intentRaw = String(obj.intent_category ?? 'unknown').trim() as IntentCategory;
  const intentCategory: IntentCategory = ALLOWED_INTENTS.has(intentRaw) ? intentRaw : 'unknown';

  const contentScore = clampScore(obj.content_score);
  const locationScore = clampScore(obj.location_score);
  // Recency selalu dihitung secara deterministik dari timestamp terverifikasi bila tersedia
  const recencyScore =
    params.recencyScore !== null ? params.recencyScore : clampScore(obj.recency_score);

  const locationEvidence = String(obj.location_evidence ?? '').trim().slice(0, 300);
  // Jika location_evidence kosong, jangan izinkan AI memberi locationScore tinggi tanpa bukti
  const safeLocationScore =
    locationEvidence.length === 0 && (locationScore ?? 0) > 20 ? 0 : locationScore;

  const scored = calculateLeadScore({
    intentCategory,
    contentScore,
    locationScore: safeLocationScore,
    recencyScore,
    weights: params.weights,
    threshold: params.threshold,
  });

  const confidenceNum = Number(obj.confidence ?? 0);
  const confidence = Number.isFinite(confidenceNum)
    ? Math.max(0, Math.min(1, Number(confidenceNum.toFixed(3))))
    : 0;

  return {
    valid: true,
    parsed: {
      intentCategory,
      contentScore,
      locationScore: safeLocationScore,
      recencyScore,
      totalScore: scored.totalScore,
      isGreenThreshold: scored.isGreenThreshold,
      scoreLabel: scored.scoreLabel,
      confidence,
      locationEvidence,
      reason: String(obj.reason ?? 'Hasil klasifikasi AI').trim().slice(0, 500),
      needsHumanReview: Boolean(obj.needs_human_review ?? scored.insufficientData),
    },
  };
}

export interface WindowCommentInput {
  externalId: string;
  text: string;
  publishedAt: string | null;
}

export function evaluateCommentWindowStop(params: {
  comments: WindowCommentInput[];
  newestSortVerified: boolean;
  windowDays: number;
  maxComments: number;
  capturedAt?: Date;
}): {
  accepted: WindowCommentInput[];
  captureStatus: 'complete' | 'partial';
  stoppedByWindow: boolean;
} {
  const capturedAt = params.capturedAt ?? new Date();
  const accepted: WindowCommentInput[] = [];
  const seen = new Set<string>();
  let stoppedByWindow = false;
  let truncatedByLimit = false;

  for (const item of params.comments) {
    if (seen.has(item.externalId)) continue;
    seen.add(item.externalId);

    if (accepted.length >= params.maxComments) {
      truncatedByLimit = true;
      break;
    }

    const recency = calculateRecencyScore(item.publishedAt, capturedAt, params.windowDays);

    if (params.newestSortVerified) {
      // Berhenti saat melewati batas jendela 10 hari hanya jika urutan terbaru terverifikasi
      if (recency.timestampStatus === 'verified' && !recency.withinWindow) {
        stoppedByWindow = true;
        break;
      }
      accepted.push(item);
    } else {
      // Jika urutan terbaru TIDAK terverifikasi, jangan berhenti dini pada komentar lama;
      // proses hingga maxComments lalu tandai partial.
      accepted.push(item);
    }
  }

  const captureStatus: 'complete' | 'partial' =
    !params.newestSortVerified || truncatedByLimit ? 'partial' : 'complete';

  return { accepted, captureStatus, stoppedByWindow };
}

export function sanitizeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

const PRIVATE_HOST_REGEX =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i;

export function validatePublicPlatformUrl(
  rawUrl: string,
  allowedDomains: string[]
): { valid: boolean; reason?: string; normalizedUrl?: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'Hanya protokol http/https yang diizinkan.' };
    }
    const hostname = parsed.hostname.toLowerCase();
    if (PRIVATE_HOST_REGEX.test(hostname)) {
      return { valid: false, reason: 'Alamat jaringan lokal/internal tidak diizinkan.' };
    }
    if (allowedDomains.length > 0) {
      const matched = allowedDomains.some(
        (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
      );
      if (!matched) {
        return { valid: false, reason: `Domain ${hostname} tidak masuk allowlist platform.` };
      }
    }
    return { valid: true, normalizedUrl: parsed.toString() };
  } catch {
    return { valid: false, reason: 'Format URL tidak valid.' };
  }
}

export function formatJakartaDateTime(isoString: string | null | undefined): string {
  if (!isoString) return 'Tanggal tidak diketahui';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'Tanggal tidak diketahui';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date) + ' WIB';
}

export function parseRelativeTimestampText(
  rawText: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!rawText) return null;
  const cleaned = rawText
    .toLowerCase()
    .replace(/\((edited|diedit)\)/gi, '')
    .replace(/\b(edited|diedit)\b/gi, '')
    .trim();
  if (!cleaned) return null;

  // Jika sudah ISO / tanggal standar
  if (/^\d{4}-\d{2}-\d{2}/.test(cleaned)) {
    const direct = new Date(cleaned);
    return Number.isNaN(direct.getTime()) ? null : direct.toISOString();
  }

  if (/(baru saja|just now|sekarang)/i.test(cleaned)) {
    return now.toISOString();
  }

  const m = cleaned.match(
    /(\d+)\s*(detik|second|seconds|menit|minute|minutes|jam|hour|hours|hari|day|days|minggu|week|weeks|bulan|month|months|tahun|year|years)/i
  );
  if (!m) return null;

  const amount = Number(m[1]);
  const unit = m[2];
  if (!Number.isFinite(amount) || amount < 0) return null;

  const msPerSec = 1000;
  let deltaMs = 0;
  if (/^(detik|second)/.test(unit)) deltaMs = amount * msPerSec;
  else if (/^(menit|minute)/.test(unit)) deltaMs = amount * 60 * msPerSec;
  else if (/^(jam|hour)/.test(unit)) deltaMs = amount * 3600 * msPerSec;
  else if (/^(hari|day)/.test(unit)) deltaMs = amount * 86400 * msPerSec;
  else if (/^(minggu|week)/.test(unit)) deltaMs = amount * 7 * 86400 * msPerSec;
  else if (/^(bulan|month)/.test(unit)) deltaMs = amount * 30 * 86400 * msPerSec;
  else if (/^(tahun|year)/.test(unit)) deltaMs = amount * 365 * 86400 * msPerSec;
  else return null;

  return new Date(now.getTime() - deltaMs).toISOString();
}

const LIFECYCLE_LABELS: Record<LeadLifecycleStatus, string> = {
  Baru: 'Baru (New)',
  Ditinjau: 'Ditinjau (Admin Reviewed)',
  'Dihubungi Manual': 'Dihubungi Manual (Contacted)',
  Potensial: 'Potensial (Potential)',
  Tertarik: 'Tertarik (Interested)',
  'Tidak Tertarik': 'Tidak Tertarik (Not Interested)',
  Konversi: 'Konversi (Converted)',
};

export function formatLifecycleStatusLabel(status: LeadLifecycleStatus): string {
  return LIFECYCLE_LABELS[status] ?? status;
}



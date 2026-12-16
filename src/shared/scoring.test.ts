import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateLeadScore,
  calculateRecencyScore,
  evaluateCommentWindowStop,
  formatLifecycleStatusLabel,
  parseRelativeTimestampText,
  ruleBasedCommentFallback,
  sanitizeCsvCell,
  validateAiPayload,
  validatePublicPlatformUrl,
} from './scoring';
import type { TargetLocationRecord } from './types';

const SAMPLE_LOCATIONS: TargetLocationRecord[] = [
  {
    id: 'loc-1',
    name: 'Pontianak',
    regionCode: 'PTK',
    synonyms: ['pontianak kota', 'sungai jawi', 'sungai kakap', 'kubu raya', 'pontianak tenggara'],
    areaNotes: 'Target utama',
    active: true,
  },
];

test('aturan ambang 70%: skor 70 hijau, skor 69 tidak hijau, null abu-abu', () => {
  const s70 = calculateLeadScore({
    intentCategory: 'price',
    contentScore: 70,
    locationScore: 70,
    recencyScore: 70,
  });
  assert.equal(s70.totalScore, 70);
  assert.equal(s70.isGreenThreshold, true);
  assert.equal(s70.scoreLabel, 'Potensial / memenuhi ambang');

  const s69 = calculateLeadScore({
    intentCategory: 'price',
    contentScore: 70,
    locationScore: 68,
    recencyScore: 69,
  });
  assert.equal(s69.totalScore, 69);
  assert.equal(s69.isGreenThreshold, false);
  assert.equal(s69.scoreLabel, 'Perlu ditinjau');

  const s85 = calculateLeadScore({
    intentCategory: 'purchase_intent',
    contentScore: 95,
    locationScore: 90,
    recencyScore: 80,
  });
  assert.equal(s85.isGreenThreshold, true);
  assert.equal(s85.scoreLabel, 'Sangat potensial');

  const sUnknown = calculateLeadScore({
    intentCategory: 'unknown',
    contentScore: null,
    locationScore: null,
    recencyScore: null,
  });
  assert.equal(sUnknown.totalScore, null);
  assert.equal(sUnknown.isGreenThreshold, false);
  assert.equal(sUnknown.scoreLabel, 'Belum dapat dinilai');
});

test('unknown komponen tidak diberi nilai positif palsu', () => {
  const res = calculateLeadScore({
    intentCategory: 'price',
    contentScore: 80,
    locationScore: null,
    recencyScore: null,
  });
  // 80 * 0.40 + 0 * 0.35 + 0 * 0.25 = 32
  assert.equal(res.totalScore, 32);
  assert.equal(res.isGreenThreshold, false);
});

test('perhitungan kedekatan waktu (recency) dan timestamp_unknown', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const twoDaysAgo = new Date('2026-12-06T12:00:00Z');
  const fifteenDaysAgo = new Date('2026-11-23T12:00:00Z');

  const fresh = calculateRecencyScore(twoDaysAgo, now, 10);
  assert.equal(fresh.timestampStatus, 'verified');
  assert.equal(fresh.withinWindow, true);
  assert.equal(fresh.recencyScore, 90);

  const old = calculateRecencyScore(fifteenDaysAgo, now, 10);
  assert.equal(old.timestampStatus, 'verified');
  assert.equal(old.withinWindow, false);
  assert.ok((old.recencyScore ?? 0) <= 30);

  const missing = calculateRecencyScore(null, now, 10);
  assert.equal(missing.timestampStatus, 'timestamp_unknown');
  assert.equal(missing.recencyScore, null);
  assert.equal(missing.withinWindow, false);
});

test('aturan jendela 10 hari: stop dini hanya jika urutan terbaru terverifikasi', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const comments = [
    { externalId: 'c1', text: 'Baru', publishedAt: '2026-12-07T12:00:00Z' },
    { externalId: 'c2', text: 'Lama', publishedAt: '2026-11-01T12:00:00Z' },
    { externalId: 'c3', text: 'Baru lagi', publishedAt: '2026-12-08T10:00:00Z' },
  ];

  const verifiedRes = evaluateCommentWindowStop({
    comments,
    newestSortVerified: true,
    windowDays: 10,
    maxComments: 50,
    capturedAt: now,
  });
  assert.equal(verifiedRes.accepted.length, 1);
  assert.equal(verifiedRes.stoppedByWindow, true);
  assert.equal(verifiedRes.captureStatus, 'complete');

  const unverifiedRes = evaluateCommentWindowStop({
    comments,
    newestSortVerified: false,
    windowDays: 10,
    maxComments: 50,
    capturedAt: now,
  });
  assert.equal(unverifiedRes.accepted.length, 3);
  assert.equal(unverifiedRes.stoppedByWindow, false);
  assert.equal(unverifiedRes.captureStatus, 'partial');
});

test('validasi JSON AI menolak JSON rusak dan mencegah nilai lokasi tanpa bukti', () => {
  const bad = validateAiPayload('bukan json', { recencyScore: 90 });
  assert.equal(bad.valid, false);

  const noEvidence = validateAiPayload(
    JSON.stringify({
      intent_category: 'financing',
      content_score: 85,
      location_score: 90,
      location_evidence: '',
      confidence: 0.9,
      reason: 'Tanya DP KPR',
      needs_human_review: false,
    }),
    { recencyScore: 100 }
  );
  assert.equal(noEvidence.valid, true);
  // Karena location_evidence kosong, locationScore dipaksa 0: (85*0.4)+(0*0.35)+(100*0.25) = 59
  assert.equal(noEvidence.parsed?.locationScore, 0);
  assert.equal(noEvidence.parsed?.totalScore, 59);
  assert.equal(noEvidence.parsed?.isGreenThreshold, false);
});

test('fallback aturan lokal mendeteksi intent dan lokasi Pontianak secara akurat', () => {
  const now = '2026-12-08T12:00:00Z';
  const res = ruleBasedCommentFallback({
    text: 'Min, rumah subsidi daerah Sungai Kakap DP berapa ya? Masih ada unit?',
    locations: SAMPLE_LOCATIONS,
    publishedAt: '2026-12-07T12:00:00Z',
    capturedAt: now,
  });
  assert.equal(res.intentCategory, 'financing');
  assert.ok((res.totalScore ?? 0) >= 70);
  assert.equal(res.isGreenThreshold, true);
  assert.ok(res.locationEvidence.toLowerCase().includes('sungai kakap'));
});

test('keamanan: sanitasi CSV formula injection dan validasi URL anti-SSRF', () => {
  assert.equal(sanitizeCsvCell('=CMD("calc")'), '"\'=CMD(""calc"")"');
  assert.equal(sanitizeCsvCell('Pontianak'), '"Pontianak"');

  const ok = validatePublicPlatformUrl('https://www.youtube.com/watch?v=abc123', ['youtube.com', 'youtu.be']);
  assert.equal(ok.valid, true);

  const ssrf = validatePublicPlatformUrl('http://127.0.0.1:3000/admin', ['youtube.com']);
  assert.equal(ssrf.valid, false);

  const xssScheme = validatePublicPlatformUrl('javascript:alert(1)', ['youtube.com']);
  assert.equal(xssScheme.valid, false);
});

test('parser timestamp relatif YouTube (Bahasa Indonesia & Inggris)', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  assert.equal(parseRelativeTimestampText('baru saja', now), now.toISOString());
  assert.equal(parseRelativeTimestampText('2 hari yang lalu (diedit)', now), '2026-12-06T12:00:00.000Z');
  assert.equal(parseRelativeTimestampText('3 hours ago', now), '2026-12-08T09:00:00.000Z');
  assert.equal(parseRelativeTimestampText('teks tidak dikenal', now), null);
  assert.equal(parseRelativeTimestampText(null, now), null);
});

test('formatLifecycleStatusLabel menjaga enum DB dan menampilkan label bilingual jelas', () => {
  assert.equal(formatLifecycleStatusLabel('Baru'), 'Baru (New)');
  assert.equal(formatLifecycleStatusLabel('Ditinjau'), 'Ditinjau (Admin Reviewed)');
  assert.equal(formatLifecycleStatusLabel('Dihubungi Manual'), 'Dihubungi Manual (Contacted)');
  assert.equal(formatLifecycleStatusLabel('Potensial'), 'Potensial (Potential)');
  assert.equal(formatLifecycleStatusLabel('Tertarik'), 'Tertarik (Interested)');
  assert.equal(formatLifecycleStatusLabel('Tidak Tertarik'), 'Tidak Tertarik (Not Interested)');
  assert.equal(formatLifecycleStatusLabel('Konversi'), 'Konversi (Converted)');
});

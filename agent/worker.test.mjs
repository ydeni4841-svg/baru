import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectPlatformAccessGate,
  extractYouTubeVideoId,
  normalizeExtractedComment,
  parseRelativeTimestampText,
  scoreVideoTitleRelevance,
  validateAgentHybridTargetUrl,
  verifyNewestSortDomState,
} from './worker.mjs';

test('Desktop Agent: extractYouTubeVideoId menangani watch, shorts, live, embed, dan menolak URL invalid', () => {
  assert.equal(extractYouTubeVideoId('/watch?v=dQw4w9WgXcQ&t=12s'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/AbCdEf12345'), 'AbCdEf12345');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/live/XyZ98765432'), 'XyZ98765432');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=short'), null);
  assert.equal(extractYouTubeVideoId(''), null);
});

test('Desktop Agent: parseRelativeTimestampText tidak pernah mengarang timestamp dari teks tak dikenali', () => {
  const now = new Date('2026-12-09T08:00:00.000Z');
  assert.equal(parseRelativeTimestampText('baru saja', now), '2026-12-09T08:00:00.000Z');
  assert.equal(parseRelativeTimestampText('just now', now), '2026-12-09T08:00:00.000Z');
  assert.equal(parseRelativeTimestampText('3 hari yang lalu (diedit)', now), '2026-12-06T08:00:00.000Z');
  assert.equal(parseRelativeTimestampText('2 weeks ago', now), '2026-11-25T08:00:00.000Z');

  // Teks ambigu / tidak standar wajib menghasilkan null (timestamp_unknown)
  assert.equal(parseRelativeTimestampText('Disematkan oleh Pemilik', now), null);
  assert.equal(parseRelativeTimestampText('kemarin sore', now), null);
  assert.equal(parseRelativeTimestampText('edited', now), null);
  assert.equal(parseRelativeTimestampText('unknown date', now), null);
  assert.equal(parseRelativeTimestampText('', now), null);
  assert.equal(parseRelativeTimestampText(null, now), null);
});

test('Desktop Agent: verifyNewestSortDomState hanya true jika DOM benar-benar terkonfirmasi terpilih', () => {
  assert.equal(
    verifyNewestSortDomState({
      optionMatched: true,
      clicked: true,
      ariaSelected: 'true',
      hasSelectedClass: false,
      commentThreadCount: 5,
    }),
    true
  );
  assert.equal(
    verifyNewestSortDomState({
      optionMatched: true,
      clicked: true,
      ariaSelected: 'false',
      hasSelectedClass: true,
      commentThreadCount: 0,
    }),
    true
  );
  // Jika DOM tidak mengonfirmasi terpilih, wajib false
  assert.equal(
    verifyNewestSortDomState({
      optionMatched: true,
      clicked: true,
      ariaSelected: 'false',
      hasSelectedClass: false,
      commentThreadCount: 10,
    }),
    false
  );
  assert.equal(
    verifyNewestSortDomState({
      optionMatched: false,
      clicked: false,
      ariaSelected: null,
      hasSelectedClass: false,
      commentThreadCount: 10,
    }),
    false
  );
});

test('Desktop Agent: normalizeExtractedComment menjaga timestamp_unknown & URL rusak tanpa crash', () => {
  const now = new Date('2026-12-09T08:00:00.000Z');
  const valid = normalizeExtractedComment(
    {
      authorDisplayName: 'Budi Pontianak',
      authorHref: '/@budi_ptk',
      text: 'Harga rumah subsidi Sungai Raya berapa ya?',
      rawTimestampText: '1 hari yang lalu',
      timeHref: '/watch?v=VID123456&lc=UgxValidCommentId',
    },
    'VID123456',
    now
  );
  assert.ok(valid);
  assert.equal(valid.externalId, 'UgxValidCommentId');
  assert.equal(valid.authorProfileUrl, 'https://www.youtube.com/@budi_ptk');
  assert.equal(valid.publishedAt, '2026-12-08T08:00:00.000Z');

  // Teks timestamp tidak dikenal -> publishedAt wajib null (bukan now)
  const unknownTs = normalizeExtractedComment(
    {
      authorDisplayName: 'Anon',
      authorHref: 'http://[::1', // malformed host
      text: 'Info lokasi min',
      rawTimestampText: 'teks acak tidak standar',
      timeHref: '',
    },
    'VID123456',
    now
  );
  assert.ok(unknownTs);
  assert.equal(unknownTs.publishedAt, null);
  assert.equal(unknownTs.authorProfileUrl, null);
  assert.ok(unknownTs.externalId.startsWith('yt_dom_'));

  // Komentar kosong diabaikan
  assert.equal(normalizeExtractedComment({ text: '   ' }, 'VID123456', now), null);
});

test('Desktop Agent: scoreVideoTitleRelevance menyaring judul video sesuai keyword dan wilayah', () => {
  assert.equal(scoreVideoTitleRelevance('Review Perumahan Subsidi Sungai Raya Pontianak', 'rumah subsidi', 'Pontianak'), true);
  assert.equal(scoreVideoTitleRelevance('Resep Masak Rendang Padang', 'rumah subsidi', 'Pontianak'), false);
});

test('Desktop Agent: validateAgentHybridTargetUrl & detectPlatformAccessGate patuh pada 4 platform', () => {
  assert.equal(validateAgentHybridTargetUrl('facebook', 'https://www.facebook.com/groups/properti/posts/123').valid, true);
  assert.equal(validateAgentHybridTargetUrl('instagram', 'https://www.instagram.com/p/C8xyz123/').valid, true);
  assert.equal(validateAgentHybridTargetUrl('tiktok', 'https://www.tiktok.com/@agen/video/7390001').valid, true);

  // Tolak SSRF / lintas domain
  assert.equal(validateAgentHybridTargetUrl('facebook', 'http://127.0.0.1:3000/secret').valid, false);
  assert.equal(validateAgentHybridTargetUrl('instagram', 'https://evil.example.com/phish').valid, false);

  // Deteksi login/CAPTCHA gate tanpa bypass
  assert.equal(
    detectPlatformAccessGate('instagram', 'https://www.instagram.com/accounts/login/', '').blocked,
    true
  );
  assert.equal(
    detectPlatformAccessGate('tiktok', 'https://www.tiktok.com/@demo/video/1', 'Drag the slider to verify').blocked,
    true
  );
  assert.equal(
    detectPlatformAccessGate('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Komentar publik').blocked,
    false
  );
});


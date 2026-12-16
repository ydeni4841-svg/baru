import { evaluateCommentWindowStop, validatePublicPlatformUrl } from '../../src/shared/scoring';
import type {
  PlatformCode,
  PlatformConnectionStatus,
  PlatformRecord,
  PlatformSupportStatus,
} from '../../src/shared/types';
import { FacebookAdapter } from './facebookAdapter';
import { InstagramAdapter } from './instagramAdapter';
import { TikTokAdapter } from './tiktokAdapter';

export interface DiscoveredContentItem {
  externalId: string;
  url: string;
  title: string;
  caption: string;
  publishedAt: string | null;
}

export interface FetchedCommentItem {
  externalId: string;
  authorExternalId: string;
  authorDisplayName: string | null;
  authorProfileUrl: string | null;
  text: string;
  publishedAt: string | null;
}

export interface AdapterSearchResult {
  status: 'OK' | 'UNAVAILABLE' | 'NOT_SUPPORTED';
  reason: string;
  items: DiscoveredContentItem[];
}

export interface AdapterCommentsResult {
  status: 'OK' | 'PARTIAL' | 'UNAVAILABLE' | 'NOT_SUPPORTED';
  reason: string;
  newestSortVerified: boolean;
  captureStatus: 'complete' | 'partial' | 'restricted' | 'unavailable';
  comments: FetchedCommentItem[];
}

export interface ConnectionTestResult {
  ok: boolean;
  connectionStatus: PlatformConnectionStatus;
  externalAccountId: string | null;
  accountDisplayName: string | null;
  accountType: string;
  permissions: string[];
  message: string;
}

export interface OAuthExchangeResult {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  externalAccountId: string | null;
  accountDisplayName: string | null;
  accountType: string;
  permissions: string[];
  connectionStatus: PlatformConnectionStatus;
  lastError: string | null;
}

export interface ParsedWebhookEvent {
  externalEventId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

export interface PlatformAdapter {
  readonly code: string;
  readonly displayName: string;
  readonly supportStatus: PlatformSupportStatus;
  getCapability(): PlatformRecord['capability'];
  searchPublicContent(params: {
    keyword: string;
    region: string;
    maxResults: number;
  }): Promise<AdapterSearchResult>;
  inspectPublicUrl(url: string): Promise<AdapterSearchResult>;
  fetchAccessibleComments(params: {
    contentExternalId: string;
    contentUrl: string;
    maxComments: number;
    windowDays: number;
  }): Promise<AdapterCommentsResult>;
}

export interface IntegrationAdapter extends PlatformAdapter {
  readonly code: Exclude<PlatformCode, 'youtube'>;
  readonly requiredEnvVars: string[];
  readonly requiredScopes: string[];
  isOAuthConfigured(): boolean;
  isWebhookConfigured(): boolean;
  buildOAuthAuthorizeUrl(params: { redirectUri: string; state: string }): {
    url: string;
    codeVerifier?: string;
  };
  exchangeOAuthCode(params: {
    code: string;
    redirectUri: string;
    codeVerifier?: string;
  }): Promise<OAuthExchangeResult>;
  testConnectionWithToken(accessToken: string): Promise<ConnectionTestResult>;
  fetchAuthorizedComments(params: {
    accessToken: string;
    targetObjectId: string;
    maxComments: number;
    windowDays: number;
  }): Promise<AdapterCommentsResult>;
  parseWebhookEvents(body: Record<string, unknown>): ParsedWebhookEvent[];
}

const YOUTUBE_ALLOWED_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'];

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === 'youtu.be') {
      const id = parsed.pathname.replace('/', '').trim();
      return /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{6,20}$/.test(vParam)) {
      return vParam;
    }
    const shortsMatch = parsed.pathname.match(/\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{6,20})/);
    return shortsMatch?.[1] ?? null;
  } catch {
    return null;
  }
}

export class YouTubeAdapter implements PlatformAdapter {
  readonly code = 'youtube';
  readonly displayName = 'YouTube';
  readonly supportStatus: PlatformSupportStatus = 'AVAILABLE';

  getCapability(): PlatformRecord['capability'] {
    const hasKey = Boolean(process.env.YOUTUBE_API_KEY?.trim());
    return {
      searchSupported: hasKey,
      commentsSupported: hasKey,
      newestSortVerified: hasKey,
      requiresManualLogin: !hasKey,
      officialApiAvailable: true,
      quotaNote: hasKey
        ? 'YouTube Data API v3 aktif (kuota default 10.000 unit/hari gratis; commentThreads.list = 1 unit).'
        : 'YOUTUBE_API_KEY belum disetel; pencarian API nonaktif, inspeksi link publik oEmbed & Desktop Agent manual tetap tersedia.',
      reason:
        'Platform pertama tervalidasi: mendukung akses publik resmi via YouTube Data API v3 dengan urutan komentar terbaru-ke-terlama (order=time) terverifikasi.',
    };
  }

  async testApiKeyConnection(): Promise<ConnectionTestResult> {
    const apiKey = process.env.YOUTUBE_API_KEY?.trim();
    if (!apiKey) {
      return {
        ok: false,
        connectionStatus: 'NEEDS_CONFIGURATION',
        externalAccountId: null,
        accountDisplayName: 'YouTube oEmbed & Desktop Agent',
        accountType: 'api_key',
        permissions: ['public_oembed', 'desktop_agent'],
        message:
          'YOUTUBE_API_KEY belum disetel. Pencarian API resmi nonaktif, namun oEmbed & Desktop Agent tetap berfungsi normal.',
      };
    }

    try {
      const testUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
      testUrl.searchParams.set('part', 'id');
      testUrl.searchParams.set('id', 'dQw4w9WgXcQ');
      testUrl.searchParams.set('key', apiKey);
      const resp = await fetch(testUrl.toString(), { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) {
        return {
          ok: false,
          connectionStatus: 'ERROR',
          externalAccountId: null,
          accountDisplayName: 'YouTube Data API v3',
          accountType: 'api_key',
          permissions: [],
          message: `YouTube Data API v3 menolak kunci API (HTTP ${resp.status}).`,
        };
      }
      return {
        ok: true,
        connectionStatus: 'CONNECTED',
        externalAccountId: 'youtube-data-api-v3',
        accountDisplayName: 'YouTube Data API v3 (Server Key)',
        accountType: 'api_key',
        permissions: ['youtube.readonly', 'commentThreads.list', 'search.list'],
        message: 'Koneksi YouTube Data API v3 terverifikasi aktif.',
      };
    } catch (err) {
      return {
        ok: false,
        connectionStatus: 'ERROR',
        externalAccountId: null,
        accountDisplayName: 'YouTube Data API v3',
        accountType: 'api_key',
        permissions: [],
        message: `Gagal menguji YouTube Data API v3: ${err instanceof Error ? err.message : 'Timeout'}`,
      };
    }
  }

  async searchPublicContent(params: {
    keyword: string;
    region: string;
    maxResults: number;
  }): Promise<AdapterSearchResult> {
    const apiKey = process.env.YOUTUBE_API_KEY?.trim();
    if (!apiKey) {
      return {
        status: 'UNAVAILABLE',
        reason:
          'YOUTUBE_API_KEY belum dikonfigurasi di server. Gunakan Desktop Agent lokal atau lengkapi kunci API resmi YouTube Data v3.',
        items: [],
      };
    }

    const q = `${params.keyword} ${params.region}`.trim();
    const max = Math.max(1, Math.min(25, params.maxResults));
    const url = new URL('https://www.googleapis.com/youtube/v3/search');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('type', 'video');
    url.searchParams.set('order', 'date');
    url.searchParams.set('regionCode', 'ID');
    url.searchParams.set('relevanceLanguage', 'id');
    url.searchParams.set('maxResults', String(max));
    url.searchParams.set('q', q);
    url.searchParams.set('key', apiKey);

    try {
      const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
      if (!resp.ok) {
        return {
          status: 'UNAVAILABLE',
          reason: `YouTube API merespons status ${resp.status}. Hormati batas kuota/retry-after.`,
          items: [],
        };
      }
      const data = (await resp.json()) as {
        items?: Array<{
          id?: { videoId?: string };
          snippet?: { title?: string; description?: string; publishedAt?: string };
        }>;
      };
      const items: DiscoveredContentItem[] = (data.items ?? [])
        .filter((it) => it.id?.videoId)
        .map((it) => {
          const videoId = it.id!.videoId!;
          return {
            externalId: videoId,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            title: it.snippet?.title ?? 'Video YouTube',
            caption: it.snippet?.description ?? '',
            publishedAt: it.snippet?.publishedAt ?? null,
          };
        });
      return {
        status: 'OK',
        reason: `Berhasil mengambil ${items.length} video publik dari YouTube Data API v3.`,
        items,
      };
    } catch (err) {
      return {
        status: 'UNAVAILABLE',
        reason: `Gagal menghubungi YouTube Data API: ${err instanceof Error ? err.message : 'Timeout'}`,
        items: [],
      };
    }
  }

  async inspectPublicUrl(rawUrl: string): Promise<AdapterSearchResult> {
    const urlCheck = validatePublicPlatformUrl(rawUrl, YOUTUBE_ALLOWED_HOSTS);
    if (!urlCheck.valid || !urlCheck.normalizedUrl) {
      return {
        status: 'NOT_SUPPORTED',
        reason: urlCheck.reason ?? 'URL YouTube tidak valid.',
        items: [],
      };
    }
    const videoId = extractYouTubeVideoId(urlCheck.normalizedUrl);
    if (!videoId) {
      return {
        status: 'NOT_SUPPORTED',
        reason: 'ID video YouTube tidak ditemukan pada tautan tersebut.',
        items: [],
      };
    }

    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const apiKey = process.env.YOUTUBE_API_KEY?.trim();

    if (apiKey) {
      try {
        const apiUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
        apiUrl.searchParams.set('part', 'snippet');
        apiUrl.searchParams.set('id', videoId);
        apiUrl.searchParams.set('key', apiKey);
        const resp = await fetch(apiUrl.toString(), { signal: AbortSignal.timeout(8000) });
        if (resp.ok) {
          const data = (await resp.json()) as {
            items?: Array<{
              snippet?: { title?: string; description?: string; publishedAt?: string };
            }>;
          };
          const snip = data.items?.[0]?.snippet;
          if (snip) {
            return {
              status: 'OK',
              reason: 'Metadata video publik berhasil diambil melalui YouTube Data API v3.',
              items: [
                {
                  externalId: videoId,
                  url: canonicalUrl,
                  title: snip.title ?? canonicalUrl,
                  caption: snip.description ?? '',
                  publishedAt: snip.publishedAt ?? null,
                },
              ],
            };
          }
        }
      } catch {
        // Fallback ke oEmbed publik resmi
      }
    }

    try {
      const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
      const resp = await fetch(oembedUrl, { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) {
        return {
          status: 'UNAVAILABLE',
          reason: `Video tidak tersedia atau bersifat privat (oEmbed HTTP ${resp.status}).`,
          items: [],
        };
      }
      const data = (await resp.json()) as { title?: string; author_name?: string };
      return {
        status: 'OK',
        reason: 'Metadata dasar video publik diperoleh melalui YouTube oEmbed resmi.',
        items: [
          {
            externalId: videoId,
            url: canonicalUrl,
            title: data.title ?? canonicalUrl,
            caption: data.author_name ? `Channel: ${data.author_name}` : '',
            publishedAt: null,
          },
        ],
      };
    } catch (err) {
      return {
        status: 'UNAVAILABLE',
        reason: `Tidak dapat memverifikasi tautan publik: ${err instanceof Error ? err.message : 'Error jaringan'}`,
        items: [],
      };
    }
  }

  async fetchAccessibleComments(params: {
    contentExternalId: string;
    contentUrl: string;
    maxComments: number;
    windowDays: number;
  }): Promise<AdapterCommentsResult> {
    const apiKey = process.env.YOUTUBE_API_KEY?.trim();
    if (!apiKey) {
      return {
        status: 'UNAVAILABLE',
        reason:
          'Pengambilan komentar otomatis membutuhkan YOUTUBE_API_KEY resmi atau sesi Desktop Agent yang diautorisasi pengguna.',
        newestSortVerified: false,
        captureStatus: 'unavailable',
        comments: [],
      };
    }

    const collected: FetchedCommentItem[] = [];
    let pageToken: string | undefined;
    const maxToFetch = Math.max(1, Math.min(200, params.maxComments));

    try {
      while (collected.length < maxToFetch) {
        const url = new URL('https://www.googleapis.com/youtube/v3/commentThreads');
        url.searchParams.set('part', 'snippet');
        url.searchParams.set('videoId', params.contentExternalId);
        url.searchParams.set('order', 'time');
        url.searchParams.set('textFormat', 'plainText');
        url.searchParams.set('maxResults', String(Math.min(100, maxToFetch - collected.length)));
        url.searchParams.set('key', apiKey);
        if (pageToken) url.searchParams.set('pageToken', pageToken);

        const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
        if (!resp.ok) {
          const isDisabled = resp.status === 403;
          return {
            status: collected.length > 0 ? 'PARTIAL' : 'UNAVAILABLE',
            reason: isDisabled
              ? 'Komentar dinonaktifkan oleh pemilik video atau kuota API habis (HTTP 403).'
              : `YouTube API merespons status ${resp.status}.`,
            newestSortVerified: true,
            captureStatus: collected.length > 0 ? 'partial' : 'unavailable',
            comments: collected,
          };
        }

        const data = (await resp.json()) as {
          nextPageToken?: string;
          items?: Array<{
            id?: string;
            snippet?: {
              topLevelComment?: {
                id?: string;
                snippet?: {
                  authorDisplayName?: string;
                  authorChannelUrl?: string;
                  authorChannelId?: { value?: string };
                  textDisplay?: string;
                  publishedAt?: string;
                };
              };
            };
          }>;
        };

        const pageItems = data.items ?? [];
        if (pageItems.length === 0) break;

        for (const item of pageItems) {
          const top = item.snippet?.topLevelComment;
          const s = top?.snippet;
          if (!top?.id || !s?.textDisplay) continue;
          collected.push({
            externalId: top.id,
            authorExternalId:
              s.authorChannelId?.value || s.authorChannelUrl || `yt-anon-${top.id}`,
            authorDisplayName: s.authorDisplayName ?? null,
            authorProfileUrl: s.authorChannelUrl ?? null,
            text: s.textDisplay,
            publishedAt: s.publishedAt ?? null,
          });
        }

        if (!data.nextPageToken) break;
        pageToken = data.nextPageToken;
      }

      const windowFiltered = evaluateCommentWindowStop({
        comments: collected.map((c) => ({
          externalId: c.externalId,
          text: c.text,
          publishedAt: c.publishedAt,
        })),
        newestSortVerified: true,
        windowDays: params.windowDays,
        maxComments: maxToFetch,
      });

      const allowedIds = new Set(windowFiltered.accepted.map((c) => c.externalId));
      const finalComments = collected.filter((c) => allowedIds.has(c.externalId));

      return {
        status: windowFiltered.captureStatus === 'complete' ? 'OK' : 'PARTIAL',
        reason: windowFiltered.stoppedByWindow
          ? `Pengambilan berhenti aman pada batas jendela ${params.windowDays} hari (urutan terbaru terverifikasi).`
          : `Berhasil mengambil ${finalComments.length} komentar publik.`,
        newestSortVerified: true,
        captureStatus: windowFiltered.captureStatus,
        comments: finalComments,
      };
    } catch (err) {
      return {
        status: 'UNAVAILABLE',
        reason: `Gagal membaca komentar YouTube: ${err instanceof Error ? err.message : 'Timeout'}`,
        newestSortVerified: false,
        captureStatus: 'unavailable',
        comments: collected,
      };
    }
  }
}

const youtubeAdapter = new YouTubeAdapter();
const tiktokAdapter = new TikTokAdapter();
const instagramAdapter = new InstagramAdapter();
const facebookAdapter = new FacebookAdapter();

export const PLATFORM_ADAPTERS: Record<string, PlatformAdapter> = {
  youtube: youtubeAdapter,
  tiktok: tiktokAdapter,
  instagram: instagramAdapter,
  facebook: facebookAdapter,
};

export const INTEGRATION_ADAPTERS: Record<
  Exclude<PlatformCode, 'youtube'>,
  IntegrationAdapter
> = {
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  tiktok: tiktokAdapter,
};

export function getPlatformAdapter(code: string): PlatformAdapter | null {
  return PLATFORM_ADAPTERS[code.toLowerCase()] ?? null;
}

export function getIntegrationAdapter(code: string): IntegrationAdapter | null {
  const key = code.toLowerCase();
  if (key === 'facebook' || key === 'instagram' || key === 'tiktok') {
    return INTEGRATION_ADAPTERS[key];
  }
  return null;
}

export function getYouTubeAdapter(): YouTubeAdapter {
  return youtubeAdapter;
}

export function resolveAllowedHostsForPlatform(code: string): string[] {
  switch (code.toLowerCase()) {
    case 'youtube':
      return [...YOUTUBE_ALLOWED_HOSTS];
    case 'facebook':
      return ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch'];
    case 'instagram':
      return ['instagram.com', 'www.instagram.com'];
    case 'tiktok':
      return ['tiktok.com', 'www.tiktok.com', 'vm.tiktok.com'];
    default:
      return [];
  }
}

import crypto from 'node:crypto';
import { validatePublicPlatformUrl } from '../../src/shared/scoring';
import type {
  PlatformConnectionStatus,
  PlatformRecord,
  PlatformSupportStatus,
} from '../../src/shared/types';
import type {
  AdapterCommentsResult,
  AdapterSearchResult,
  ConnectionTestResult,
  IntegrationAdapter,
  OAuthExchangeResult,
  ParsedWebhookEvent,
} from './platformAdapter';

export const TIKTOK_ALLOWED_HOSTS = ['tiktok.com', 'www.tiktok.com', 'vm.tiktok.com'];

export const TIKTOK_REQUIRED_SCOPES = ['user.info.basic', 'video.list'];

function getTikTokConfig() {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim() || '';
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim() || '';
  return {
    clientKey,
    clientSecret,
    oauthConfigured: Boolean(clientKey && clientSecret),
    webhookConfigured: Boolean(clientSecret),
  };
}

export class TikTokAdapter implements IntegrationAdapter {
  readonly code = 'tiktok' as const;
  readonly displayName = 'TikTok';
  readonly supportStatus: PlatformSupportStatus = 'MANUAL_SESSION_ONLY';
  readonly requiredEnvVars = ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'];
  readonly requiredScopes = [...TIKTOK_REQUIRED_SCOPES];

  isOAuthConfigured(): boolean {
    return getTikTokConfig().oauthConfigured;
  }

  isWebhookConfigured(): boolean {
    return getTikTokConfig().webhookConfigured;
  }

  getCapability(): PlatformRecord['capability'] {
    const cfg = getTikTokConfig();
    return {
      searchSupported: false,
      commentsSupported: false,
      newestSortVerified: false,
      requiresManualLogin: true,
      officialApiAvailable: cfg.oauthConfigured,
      quotaNote: cfg.oauthConfigured
        ? 'TikTok Login Kit / Display API v2 aktif untuk profil & daftar video akun terhubung; pembacaan komentar pihak ketiga tetap memakai Hybrid Manual Capture.'
        : 'Membutuhkan TIKTOK_CLIENT_KEY & TIKTOK_CLIENT_SECRET untuk OAuth resmi; inspeksi oEmbed publik & Hybrid Manual Capture tersedia tanpa login scraping.',
      reason:
        'TikTok membatasi Research API hanya untuk peneliti akademik non-komersial. Aplikasi mendukung mode Hybrid: OAuth TikTok resmi untuk akun terotorisasi, TikTok oEmbed publik untuk pratinjau URL, dan Manual Capture yang disetujui pengguna.',
    };
  }

  buildOAuthAuthorizeUrl(params: { redirectUri: string; state: string }): {
    url: string;
    codeVerifier?: string;
  } {
    const { clientKey, oauthConfigured } = getTikTokConfig();
    if (!oauthConfigured) {
      throw new Error(
        'NEEDS_CONFIGURATION: Setel TIKTOK_CLIENT_KEY dan TIKTOK_CLIENT_SECRET di server sebelum menghubungkan OAuth TikTok.'
      );
    }
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    const authUrl = new URL('https://www.tiktok.com/v2/auth/authorize/');
    authUrl.searchParams.set('client_key', clientKey);
    authUrl.searchParams.set('scope', this.requiredScopes.join(','));
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('redirect_uri', params.redirectUri);
    authUrl.searchParams.set('state', params.state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    return { url: authUrl.toString(), codeVerifier };
  }

  async exchangeOAuthCode(params: {
    code: string;
    redirectUri: string;
    codeVerifier?: string;
  }): Promise<OAuthExchangeResult> {
    const { clientKey, clientSecret, oauthConfigured } = getTikTokConfig();
    if (!oauthConfigured) {
      throw new Error('NEEDS_CONFIGURATION: TIKTOK_CLIENT_KEY/TIKTOK_CLIENT_SECRET belum disetel.');
    }

    const body = new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      code: params.code,
      grant_type: 'authorization_code',
      redirect_uri: params.redirectUri,
    });
    if (params.codeVerifier) {
      body.set('code_verifier', params.codeVerifier);
    }

    const resp = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(12000),
    });

    const data = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      open_id?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!resp.ok || !data.access_token) {
      throw new Error(
        data.error_description || data.error || `Penukaran token TikTok OAuth gagal (HTTP ${resp.status}).`
      );
    }

    const expiresAt = data.expires_in
      ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString()
      : null;

    const verify = await this.testConnectionWithToken(data.access_token);
    const scopes = data.scope
      ? data.scope
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : verify.permissions;

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresAt,
      externalAccountId: verify.externalAccountId ?? data.open_id ?? null,
      accountDisplayName: verify.accountDisplayName,
      accountType: 'tiktok_creator',
      permissions: scopes,
      connectionStatus: verify.connectionStatus,
      lastError: verify.connectionStatus === 'CONNECTED' ? null : verify.message,
    };
  }

  async testConnectionWithToken(accessToken: string): Promise<ConnectionTestResult> {
    try {
      const resp = await fetch(
        'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(10000),
        }
      );
      const data = (await resp.json().catch(() => ({}))) as {
        data?: { user?: { open_id?: string; display_name?: string; username?: string } };
        error?: { code?: string; message?: string };
      };

      if (!resp.ok || (data.error?.code && data.error.code !== 'ok')) {
        return {
          ok: false,
          connectionStatus: 'ERROR',
          externalAccountId: null,
          accountDisplayName: null,
          accountType: 'tiktok_creator',
          permissions: [],
          message:
            data.error?.message || `Token TikTok ditolak API (HTTP ${resp.status}).`,
        };
      }

      const user = data.data?.user;
      const connectionStatus: PlatformConnectionStatus = user?.open_id ? 'CONNECTED' : 'PENDING_PERMISSION';
      return {
        ok: connectionStatus === 'CONNECTED',
        connectionStatus,
        externalAccountId: user?.open_id ?? null,
        accountDisplayName: user?.username
          ? `@${user.username}`
          : user?.display_name ?? 'Akun TikTok',
        accountType: 'tiktok_creator',
        permissions: [...this.requiredScopes],
        message:
          connectionStatus === 'CONNECTED'
            ? `Terhubung ke TikTok (${user?.display_name || user?.open_id}).`
            : 'Profil TikTok tidak terbaca dari API.',
      };
    } catch (err) {
      return {
        ok: false,
        connectionStatus: 'ERROR',
        externalAccountId: null,
        accountDisplayName: null,
        accountType: 'tiktok_creator',
        permissions: [],
        message: `Gagal menghubungi TikTok Open API: ${err instanceof Error ? err.message : 'Timeout'}`,
      };
    }
  }

  async fetchAuthorizedComments(): Promise<AdapterCommentsResult> {
    return {
      status: 'NOT_SUPPORTED',
      reason:
        'TikTok Display API v2 tidak menyediakan endpoint pembacaan komentar publik otomatis untuk aplikasi komersial standar. Gunakan Hybrid Manual Capture & Preview yang disetujui pengguna.',
      newestSortVerified: false,
      captureStatus: 'restricted',
      comments: [],
    };
  }

  parseWebhookEvents(body: Record<string, unknown>): ParsedWebhookEvent[] {
    const eventType = String(body.event || body.event_type || 'tiktok_webhook');
    const eventId = String(body.event_id || body.create_time || `tt_evt_${Date.now()}`);
    return [
      {
        externalEventId: `tt_${eventId}`,
        eventType,
        payload: body,
      },
    ];
  }

  async searchPublicContent(): Promise<AdapterSearchResult> {
    return {
      status: 'NOT_SUPPORTED',
      reason:
        'Pencarian massal TikTok tidak tersedia untuk penggunaan komersial non-akademik. Gunakan Hybrid Manual Capture untuk URL video TikTok yang valid.',
      items: [],
    };
  }

  async inspectPublicUrl(rawUrl: string): Promise<AdapterSearchResult> {
    const check = validatePublicPlatformUrl(rawUrl, TIKTOK_ALLOWED_HOSTS);
    if (!check.valid || !check.normalizedUrl) {
      return {
        status: 'NOT_SUPPORTED',
        reason: check.reason ?? 'URL TikTok tidak valid.',
        items: [],
      };
    }

    try {
      const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(check.normalizedUrl)}`;
      const resp = await fetch(oembedUrl, { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) {
        return {
          status: 'UNAVAILABLE',
          reason: `TikTok oEmbed merespons HTTP ${resp.status}. Lanjutkan lewat pratinjau manual di Dashboard.`,
          items: [],
        };
      }
      const data = (await resp.json()) as {
        title?: string;
        author_name?: string;
        author_url?: string;
        embed_product_id?: string;
      };
      const vidMatch = check.normalizedUrl.match(/\/video\/(\d+)/);
      const externalId = vidMatch?.[1] || data.embed_product_id || `tt_${Date.now()}`;
      return {
        status: 'OK',
        reason: 'Pratinjau metadata publik TikTok diperoleh melalui endpoint oEmbed resmi.',
        items: [
          {
            externalId,
            url: check.normalizedUrl,
            title: data.title || check.normalizedUrl,
            caption: data.author_name ? `Kreator: ${data.author_name}` : '',
            publishedAt: null,
          },
        ],
      };
    } catch (err) {
      return {
        status: 'UNAVAILABLE',
        reason: `Pratinjau oEmbed TikTok tidak dapat dijangkau: ${err instanceof Error ? err.message : 'Timeout'}. Gunakan input manual terverifikasi domain.`,
        items: [],
      };
    }
  }

  async fetchAccessibleComments(): Promise<AdapterCommentsResult> {
    return {
      status: 'UNAVAILABLE',
      reason:
        'TikTok membatasi ekstraksi komentar otomatis; gunakan sesi manual Desktop Agent atau Hybrid Manual Capture di Dashboard.',
      newestSortVerified: false,
      captureStatus: 'restricted',
      comments: [],
    };
  }
}

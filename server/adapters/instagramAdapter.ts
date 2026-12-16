import { evaluateCommentWindowStop, validatePublicPlatformUrl } from '../../src/shared/scoring';
import type {
  PlatformConnectionStatus,
  PlatformRecord,
  PlatformSupportStatus,
} from '../../src/shared/types';
import type {
  AdapterCommentsResult,
  AdapterSearchResult,
  ConnectionTestResult,
  FetchedCommentItem,
  IntegrationAdapter,
  OAuthExchangeResult,
  ParsedWebhookEvent,
} from './platformAdapter';

export const INSTAGRAM_ALLOWED_HOSTS = ['instagram.com', 'www.instagram.com'];

export const INSTAGRAM_REQUIRED_SCOPES = [
  'instagram_basic',
  'instagram_manage_comments',
  'pages_show_list',
];

function getInstagramConfig() {
  const appId = process.env.INSTAGRAM_APP_ID?.trim() || process.env.META_APP_ID?.trim() || '';
  const appSecret =
    process.env.INSTAGRAM_APP_SECRET?.trim() || process.env.META_APP_SECRET?.trim() || '';
  const verifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN?.trim() || '';
  return {
    appId,
    appSecret,
    verifyToken,
    oauthConfigured: Boolean(appId && appSecret),
    webhookConfigured: Boolean(appSecret && verifyToken),
  };
}

export class InstagramAdapter implements IntegrationAdapter {
  readonly code = 'instagram' as const;
  readonly displayName = 'Instagram';
  readonly supportStatus: PlatformSupportStatus = 'MANUAL_SESSION_ONLY';
  readonly requiredEnvVars = ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN'];
  readonly requiredScopes = [...INSTAGRAM_REQUIRED_SCOPES];

  isOAuthConfigured(): boolean {
    return getInstagramConfig().oauthConfigured;
  }

  isWebhookConfigured(): boolean {
    return getInstagramConfig().webhookConfigured;
  }

  getCapability(): PlatformRecord['capability'] {
    const cfg = getInstagramConfig();
    return {
      searchSupported: false,
      commentsSupported: cfg.oauthConfigured,
      newestSortVerified: false,
      requiresManualLogin: true,
      officialApiAvailable: cfg.oauthConfigured,
      quotaNote: cfg.oauthConfigured
        ? 'Instagram Graph API aktif untuk akun Business/Creator yang terhubung via OAuth (memerlukan izin instagram_manage_comments).'
        : 'Membutuhkan akun Instagram Business/Creator + INSTAGRAM_APP_ID & INSTAGRAM_APP_SECRET (atau META_APP_ID/META_APP_SECRET).',
      reason:
        'Instagram mendukung mode Hybrid: Instagram Graph API resmi untuk akun Business/Creator milik Anda yang terhubung via OAuth + Webhook, serta Manual URL Capture yang disetujui operator tanpa scraping otomatis.',
    };
  }

  buildOAuthAuthorizeUrl(params: { redirectUri: string; state: string }): {
    url: string;
    codeVerifier?: string;
  } {
    const { appId, oauthConfigured } = getInstagramConfig();
    if (!oauthConfigured) {
      throw new Error(
        'NEEDS_CONFIGURATION: Setel INSTAGRAM_APP_ID & INSTAGRAM_APP_SECRET (atau META_APP_ID/META_APP_SECRET) di server sebelum menghubungkan OAuth Instagram.'
      );
    }
    const authUrl = new URL('https://www.facebook.com/v22.0/dialog/oauth');
    authUrl.searchParams.set('client_id', appId);
    authUrl.searchParams.set('redirect_uri', params.redirectUri);
    authUrl.searchParams.set('state', params.state);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', this.requiredScopes.join(','));
    return { url: authUrl.toString() };
  }

  async exchangeOAuthCode(params: {
    code: string;
    redirectUri: string;
  }): Promise<OAuthExchangeResult> {
    const { appId, appSecret, oauthConfigured } = getInstagramConfig();
    if (!oauthConfigured) {
      throw new Error('NEEDS_CONFIGURATION: Kredensial aplikasi Instagram/Meta belum disetel.');
    }

    const tokenUrl = new URL('https://graph.facebook.com/v22.0/oauth/access_token');
    tokenUrl.searchParams.set('client_id', appId);
    tokenUrl.searchParams.set('client_secret', appSecret);
    tokenUrl.searchParams.set('redirect_uri', params.redirectUri);
    tokenUrl.searchParams.set('code', params.code);

    const resp = await fetch(tokenUrl.toString(), { signal: AbortSignal.timeout(12000) });
    const data = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: { message?: string };
    };
    if (!resp.ok || !data.access_token) {
      throw new Error(
        data.error?.message || `Penukaran token Instagram OAuth gagal (HTTP ${resp.status}).`
      );
    }

    const expiresAt = data.expires_in
      ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString()
      : null;

    const verify = await this.testConnectionWithToken(data.access_token);
    return {
      accessToken: data.access_token,
      refreshToken: null,
      expiresAt,
      externalAccountId: verify.externalAccountId,
      accountDisplayName: verify.accountDisplayName,
      accountType: verify.accountType || 'business_creator',
      permissions: verify.permissions,
      connectionStatus: verify.connectionStatus,
      lastError: verify.connectionStatus === 'CONNECTED' ? null : verify.message,
    };
  }

  async testConnectionWithToken(accessToken: string): Promise<ConnectionTestResult> {
    try {
      const [accountsResp, permResp] = await Promise.all([
        fetch(
          `https://graph.facebook.com/v22.0/me/accounts?fields=id,name,instagram_business_account{id,username,name}&limit=5&access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        ),
        fetch(
          `https://graph.facebook.com/v22.0/me/permissions?access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        ),
      ]);

      const accData = (await accountsResp.json().catch(() => ({}))) as {
        data?: Array<{
          id: string;
          name: string;
          instagram_business_account?: { id: string; username?: string; name?: string };
        }>;
        error?: { message?: string };
      };

      if (!accountsResp.ok) {
        return {
          ok: false,
          connectionStatus: 'ERROR',
          externalAccountId: null,
          accountDisplayName: null,
          accountType: 'business_creator',
          permissions: [],
          message:
            accData.error?.message ||
            `Token Instagram/Meta ditolak Graph API (HTTP ${accountsResp.status}).`,
        };
      }

      const permData = (await permResp.json().catch(() => ({}))) as {
        data?: Array<{ permission: string; status: string }>;
      };
      const grantedScopes = (permData.data ?? [])
        .filter((p) => p.status === 'granted')
        .map((p) => p.permission);

      const igAccount = accData.data?.find((p) => p.instagram_business_account)?.instagram_business_account;
      const missingIgScope =
        !grantedScopes.includes('instagram_basic') ||
        !grantedScopes.includes('instagram_manage_comments');

      const connectionStatus: PlatformConnectionStatus =
        !igAccount || missingIgScope ? 'PENDING_PERMISSION' : 'CONNECTED';

      const message =
        connectionStatus === 'CONNECTED' && igAccount
          ? `Terhubung ke Instagram Business/Creator @${igAccount.username || igAccount.name || igAccount.id}.`
          : !igAccount
            ? 'Login berhasil, tetapi akun belum menautkan Instagram Business/Creator ke Facebook Page.'
            : 'Izin instagram_basic / instagram_manage_comments belum disetujui (PENDING_PERMISSION).';

      return {
        ok: connectionStatus === 'CONNECTED',
        connectionStatus,
        externalAccountId: igAccount?.id ?? null,
        accountDisplayName: igAccount?.username
          ? `@${igAccount.username}`
          : igAccount?.name ?? null,
        accountType: 'business_creator',
        permissions: grantedScopes,
        message,
      };
    } catch (err) {
      return {
        ok: false,
        connectionStatus: 'ERROR',
        externalAccountId: null,
        accountDisplayName: null,
        accountType: 'business_creator',
        permissions: [],
        message: `Gagal menguji koneksi Instagram Graph API: ${err instanceof Error ? err.message : 'Timeout'}`,
      };
    }
  }

  async fetchAuthorizedComments(params: {
    accessToken: string;
    targetObjectId: string;
    maxComments: number;
    windowDays: number;
  }): Promise<AdapterCommentsResult> {
    const cleanMediaId = params.targetObjectId.trim();
    if (!cleanMediaId || !/^[a-zA-Z0-9_]+$/.test(cleanMediaId)) {
      return {
        status: 'NOT_SUPPORTED',
        reason: 'IG Media ID wajib diisi dengan format numerik/alfanumerik Graph API yang valid.',
        newestSortVerified: false,
        captureStatus: 'unavailable',
        comments: [],
      };
    }

    try {
      const limit = Math.max(1, Math.min(100, params.maxComments));
      const url = new URL(`https://graph.facebook.com/v22.0/${encodeURIComponent(cleanMediaId)}/comments`);
      url.searchParams.set('fields', 'id,text,timestamp,username,from{id,username}');
      url.searchParams.set('limit', String(limit));
      url.searchParams.set('access_token', params.accessToken);

      const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12000) });
      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<{
          id?: string;
          text?: string;
          timestamp?: string;
          username?: string;
          from?: { id?: string; username?: string };
        }>;
        error?: { message?: string };
      };

      if (!resp.ok) {
        return {
          status: 'UNAVAILABLE',
          reason:
            data.error?.message ||
            `Instagram Graph API menolak pembacaan komentar (HTTP ${resp.status}).`,
          newestSortVerified: false,
          captureStatus: 'restricted',
          comments: [],
        };
      }

      const rawComments: FetchedCommentItem[] = (data.data ?? [])
        .filter((c) => c.id && c.text && c.text.trim().length > 0)
        .map((c) => {
          const handle = c.username || c.from?.username || null;
          return {
            externalId: c.id!,
            authorExternalId: c.from?.id
              ? `ig_${c.from.id}`
              : handle
                ? `ig_user_${handle}`
                : `ig_anon_${c.id}`,
            authorDisplayName: handle ? `@${handle}` : null,
            authorProfileUrl: handle ? `https://www.instagram.com/${handle}/` : null,
            text: c.text!.trim(),
            publishedAt: c.timestamp ?? null,
          };
        });

      const windowFiltered = evaluateCommentWindowStop({
        comments: rawComments.map((c) => ({
          externalId: c.externalId,
          text: c.text,
          publishedAt: c.publishedAt,
        })),
        newestSortVerified: false,
        windowDays: params.windowDays,
        maxComments: limit,
      });

      const allowedIds = new Set(windowFiltered.accepted.map((c) => c.externalId));
      const finalComments = rawComments.filter((c) => allowedIds.has(c.externalId));

      return {
        status: windowFiltered.captureStatus === 'complete' ? 'OK' : 'PARTIAL',
        reason: `Berhasil membaca ${finalComments.length} komentar dari Instagram Graph API.`,
        newestSortVerified: false,
        captureStatus: windowFiltered.captureStatus,
        comments: finalComments,
      };
    } catch (err) {
      return {
        status: 'UNAVAILABLE',
        reason: `Gagal membaca komentar Instagram Graph API: ${err instanceof Error ? err.message : 'Timeout'}`,
        newestSortVerified: false,
        captureStatus: 'unavailable',
        comments: [],
      };
    }
  }

  parseWebhookEvents(body: Record<string, unknown>): ParsedWebhookEvent[] {
    const entries = Array.isArray(body.entry) ? body.entry : [];
    const events: ParsedWebhookEvent[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const entryId = String(e.id || 'ig');
      const changes = Array.isArray(e.changes) ? e.changes : [];
      for (let i = 0; i < changes.length; i += 1) {
        const ch = changes[i] as Record<string, unknown>;
        const val = (ch?.value && typeof ch.value === 'object' ? ch.value : {}) as Record<string, unknown>;
        const eventId = String(val.id || `${entryId}_${e.time || Date.now()}_${i}`);
        events.push({
          externalEventId: `ig_${eventId}`,
          eventType: String(ch?.field || 'comments'),
          payload: val,
        });
      }
    }
    if (events.length === 0) {
      events.push({
        externalEventId: `ig_evt_${Date.now()}`,
        eventType: String(body.object || 'instagram'),
        payload: body,
      });
    }
    return events;
  }

  async searchPublicContent(): Promise<AdapterSearchResult> {
    return {
      status: 'NOT_SUPPORTED',
      reason:
        'Instagram Graph API membatasi pencarian publik dan pembacaan komentar hanya untuk akun Business/Creator yang diautorisasi OAuth.',
      items: [],
    };
  }

  async inspectPublicUrl(rawUrl: string): Promise<AdapterSearchResult> {
    const check = validatePublicPlatformUrl(rawUrl, INSTAGRAM_ALLOWED_HOSTS);
    if (!check.valid || !check.normalizedUrl) {
      return {
        status: 'NOT_SUPPORTED',
        reason: check.reason ?? 'URL Instagram tidak valid.',
        items: [],
      };
    }
    return {
      status: 'UNAVAILABLE',
      reason:
        'Domain Instagram tervalidasi. Konten Instagram tidak dapat di-scrape otomatis server-side; lanjutkan melalui Hybrid Manual Capture atau akun Business/Creator via OAuth.',
      items: [],
    };
  }

  async fetchAccessibleComments(): Promise<AdapterCommentsResult> {
    return {
      status: 'UNAVAILABLE',
      reason:
        'Pembacaan komentar Instagram otomatis memerlukan koneksi OAuth akun Business/Creator atau menggunakan Manual Capture yang disetujui operator.',
      newestSortVerified: false,
      captureStatus: 'restricted',
      comments: [],
    };
  }
}

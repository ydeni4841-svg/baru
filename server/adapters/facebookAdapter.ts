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

export const FACEBOOK_ALLOWED_HOSTS = [
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'fb.watch',
];

export const FACEBOOK_REQUIRED_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_read_user_content',
];

function getFacebookConfig() {
  const appId = process.env.META_APP_ID?.trim() || '';
  const appSecret = process.env.META_APP_SECRET?.trim() || '';
  const verifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN?.trim() || '';
  return {
    appId,
    appSecret,
    verifyToken,
    oauthConfigured: Boolean(appId && appSecret),
    webhookConfigured: Boolean(appSecret && verifyToken),
  };
}

export class FacebookAdapter implements IntegrationAdapter {
  readonly code = 'facebook' as const;
  readonly displayName = 'Facebook';
  readonly supportStatus: PlatformSupportStatus = 'MANUAL_SESSION_ONLY';
  readonly requiredEnvVars = ['META_APP_ID', 'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN'];
  readonly requiredScopes = [...FACEBOOK_REQUIRED_SCOPES];

  isOAuthConfigured(): boolean {
    return getFacebookConfig().oauthConfigured;
  }

  isWebhookConfigured(): boolean {
    return getFacebookConfig().webhookConfigured;
  }

  getCapability(): PlatformRecord['capability'] {
    const cfg = getFacebookConfig();
    return {
      searchSupported: false,
      commentsSupported: cfg.oauthConfigured,
      newestSortVerified: false,
      requiresManualLogin: true,
      officialApiAvailable: cfg.oauthConfigured,
      quotaNote: cfg.oauthConfigured
        ? 'Meta Graph API v22.0 aktif untuk Page yang diautorisasi OAuth. Pembacaan komentar Halaman pihak ketiga tetap dibatasi kebijakan Meta App Review.'
        : 'Membutuhkan META_APP_ID & META_APP_SECRET untuk OAuth/Webhook Page, atau gunakan Hybrid Manual Capture.',
      reason:
        'Facebook mendukung mode Hybrid: Meta Graph API v22.0 resmi untuk Facebook Page yang terhubung via OAuth + Webhook, serta Manual URL Capture yang disetujui operator tanpa scraping otomatis.',
    };
  }

  buildOAuthAuthorizeUrl(params: { redirectUri: string; state: string }): {
    url: string;
    codeVerifier?: string;
  } {
    const { appId, oauthConfigured } = getFacebookConfig();
    if (!oauthConfigured) {
      throw new Error(
        'NEEDS_CONFIGURATION: Setel META_APP_ID dan META_APP_SECRET pada environment server sebelum menghubungkan OAuth Facebook.'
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
    const { appId, appSecret, oauthConfigured } = getFacebookConfig();
    if (!oauthConfigured) {
      throw new Error('NEEDS_CONFIGURATION: META_APP_ID/META_APP_SECRET belum disetel.');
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
        data.error?.message || `Penukaran token Facebook OAuth gagal (HTTP ${resp.status}).`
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
      accountType: verify.accountType || 'page',
      permissions: verify.permissions,
      connectionStatus: verify.connectionStatus,
      lastError: verify.connectionStatus === 'CONNECTED' ? null : verify.message,
    };
  }

  async testConnectionWithToken(accessToken: string): Promise<ConnectionTestResult> {
    try {
      const [meResp, permResp, pagesResp] = await Promise.all([
        fetch(
          `https://graph.facebook.com/v22.0/me?fields=id,name&access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        ),
        fetch(
          `https://graph.facebook.com/v22.0/me/permissions?access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        ),
        fetch(
          `https://graph.facebook.com/v22.0/me/accounts?fields=id,name,tasks&limit=5&access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(10000) }
        ),
      ]);

      const meData = (await meResp.json().catch(() => ({}))) as {
        id?: string;
        name?: string;
        error?: { message?: string };
      };
      if (!meResp.ok || !meData.id) {
        return {
          ok: false,
          connectionStatus: 'ERROR',
          externalAccountId: null,
          accountDisplayName: null,
          accountType: 'page',
          permissions: [],
          message: meData.error?.message || `Token Facebook ditolak Graph API (HTTP ${meResp.status}).`,
        };
      }

      const permData = (await permResp.json().catch(() => ({}))) as {
        data?: Array<{ permission: string; status: string }>;
      };
      const grantedScopes = (permData.data ?? [])
        .filter((p) => p.status === 'granted')
        .map((p) => p.permission);

      const pagesData = (await pagesResp.json().catch(() => ({}))) as {
        data?: Array<{ id: string; name: string }>;
      };
      const firstPage = pagesData.data?.[0];

      const missingReadScope =
        !grantedScopes.includes('pages_read_engagement') &&
        !grantedScopes.includes('pages_read_user_content');

      const connectionStatus: PlatformConnectionStatus =
        missingReadScope || !firstPage ? 'PENDING_PERMISSION' : 'CONNECTED';

      const message =
        connectionStatus === 'CONNECTED'
          ? `Terhubung ke Facebook Page "${firstPage.name}" (${firstPage.id}).`
          : !firstPage
            ? 'Akun terhubung, tetapi belum ada Facebook Page yang dikelola atau izin pages_show_list belum diberikan.'
            : 'Izin pages_read_engagement / pages_read_user_content belum disetujui (PENDING_PERMISSION).';

      return {
        ok: connectionStatus === 'CONNECTED',
        connectionStatus,
        externalAccountId: firstPage?.id ?? meData.id,
        accountDisplayName: firstPage?.name ?? meData.name ?? 'Akun Facebook',
        accountType: firstPage ? 'page' : 'oauth_user',
        permissions: grantedScopes,
        message,
      };
    } catch (err) {
      return {
        ok: false,
        connectionStatus: 'ERROR',
        externalAccountId: null,
        accountDisplayName: null,
        accountType: 'page',
        permissions: [],
        message: `Gagal menguji koneksi Graph API Facebook: ${err instanceof Error ? err.message : 'Timeout'}`,
      };
    }
  }

  async fetchAuthorizedComments(params: {
    accessToken: string;
    targetObjectId: string;
    maxComments: number;
    windowDays: number;
  }): Promise<AdapterCommentsResult> {
    const cleanTargetId = params.targetObjectId.trim();
    if (!cleanTargetId || !/^[a-zA-Z0-9_]+$/.test(cleanTargetId)) {
      return {
        status: 'NOT_SUPPORTED',
        reason: 'ID Post/Object Facebook Page tidak valid (contoh format: 123456789_987654321).',
        newestSortVerified: false,
        captureStatus: 'unavailable',
        comments: [],
      };
    }

    try {
      const limit = Math.max(1, Math.min(100, params.maxComments));
      const url = new URL(`https://graph.facebook.com/v22.0/${encodeURIComponent(cleanTargetId)}/comments`);
      url.searchParams.set('fields', 'id,message,created_time,from{id,name}');
      url.searchParams.set('order', 'reverse_chronological');
      url.searchParams.set('limit', String(limit));
      url.searchParams.set('access_token', params.accessToken);

      const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(12000) });
      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<{
          id?: string;
          message?: string;
          created_time?: string;
          from?: { id?: string; name?: string };
        }>;
        error?: { message?: string; code?: number };
      };

      if (!resp.ok) {
        return {
          status: 'UNAVAILABLE',
          reason:
            data.error?.message ||
            `Facebook Graph API menolak pembacaan komentar (HTTP ${resp.status}). Periksa Page Access Token / izin App Review.`,
          newestSortVerified: false,
          captureStatus: 'restricted',
          comments: [],
        };
      }

      const rawComments: FetchedCommentItem[] = (data.data ?? [])
        .filter((c) => c.id && c.message && c.message.trim().length > 0)
        .map((c) => ({
          externalId: c.id!,
          authorExternalId: c.from?.id ? `fb_${c.from.id}` : `fb_anon_${c.id}`,
          authorDisplayName: c.from?.name ?? null,
          authorProfileUrl: c.from?.id ? `https://www.facebook.com/${c.from.id}` : null,
          text: c.message!.trim(),
          publishedAt: c.created_time ?? null,
        }));

      const windowFiltered = evaluateCommentWindowStop({
        comments: rawComments.map((c) => ({
          externalId: c.externalId,
          text: c.text,
          publishedAt: c.publishedAt,
        })),
        newestSortVerified: true,
        windowDays: params.windowDays,
        maxComments: limit,
      });

      const allowedIds = new Set(windowFiltered.accepted.map((c) => c.externalId));
      const finalComments = rawComments.filter((c) => allowedIds.has(c.externalId));

      return {
        status: windowFiltered.captureStatus === 'complete' ? 'OK' : 'PARTIAL',
        reason: `Berhasil membaca ${finalComments.length} komentar dari Facebook Graph API v22.0.`,
        newestSortVerified: true,
        captureStatus: windowFiltered.captureStatus,
        comments: finalComments,
      };
    } catch (err) {
      return {
        status: 'UNAVAILABLE',
        reason: `Gagal membaca komentar Facebook Graph API: ${err instanceof Error ? err.message : 'Timeout'}`,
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
      const entryId = String(e.id || 'unknown');
      const changes = Array.isArray(e.changes) ? e.changes : [];
      for (let i = 0; i < changes.length; i += 1) {
        const ch = changes[i] as Record<string, unknown>;
        const val = (ch?.value && typeof ch.value === 'object' ? ch.value : {}) as Record<string, unknown>;
        const commentId = String(val.comment_id || val.post_id || `${entryId}_${e.time || Date.now()}_${i}`);
        events.push({
          externalEventId: `fb_${commentId}`,
          eventType: String(ch?.field || val.item || 'feed_change'),
          payload: val,
        });
      }
    }
    if (events.length === 0) {
      events.push({
        externalEventId: `fb_evt_${Date.now()}`,
        eventType: String(body.object || 'page'),
        payload: body,
      });
    }
    return events;
  }

  async searchPublicContent(): Promise<AdapterSearchResult> {
    return {
      status: 'NOT_SUPPORTED',
      reason:
        'Meta Graph API tidak menyediakan pencarian postingan publik global lintas halaman. Gunakan Halaman terhubung via OAuth atau Hybrid Manual Capture.',
      items: [],
    };
  }

  async inspectPublicUrl(rawUrl: string): Promise<AdapterSearchResult> {
    const check = validatePublicPlatformUrl(rawUrl, FACEBOOK_ALLOWED_HOSTS);
    if (!check.valid || !check.normalizedUrl) {
      return {
        status: 'NOT_SUPPORTED',
        reason: check.reason ?? 'URL Facebook tidak valid.',
        items: [],
      };
    }
    return {
      status: 'UNAVAILABLE',
      reason:
        'Domain Facebook tervalidasi. Halaman Facebook tidak dapat di-scrape otomatis server-side; lanjutkan melalui Hybrid Manual Capture atau Page yang diautorisasi OAuth.',
      items: [],
    };
  }

  async fetchAccessibleComments(): Promise<AdapterCommentsResult> {
    return {
      status: 'UNAVAILABLE',
      reason:
        'Pembacaan komentar Facebook otomatis hanya tersedia melalui Page OAuth token terverifikasi pada menu Integrasi Platform, atau melalui Manual Capture yang disetujui pengguna.',
      newestSortVerified: false,
      captureStatus: 'restricted',
      comments: [],
    };
  }
}

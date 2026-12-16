import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  PlugZap,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unplug,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatJakartaDateTime } from '../shared/scoring';
import type {
  ManualCapturePreview,
  ManualCaptureSessionRecord,
  PlatformCode,
  PlatformConnectionStatus,
  PlatformIntegrationOverview,
  PlatformSyncRunRecord,
  PlatformWebhookEventRecord,
} from '../shared/types';

interface IntegrationsViewProps {
  integrations: PlatformIntegrationOverview[];
  syncRuns: PlatformSyncRunRecord[];
  webhookEvents: PlatformWebhookEventRecord[];
  manualSessions: ManualCaptureSessionRecord[];
  canEdit: boolean;
  onRefresh: () => Promise<void>;
}

interface DraftCommentRow {
  authorDisplayName: string;
  authorProfileUrl: string;
  text: string;
  rawTimestampText: string;
}

function getConnectionStatusBadge(status: PlatformConnectionStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'CONNECTED':
      return {
        label: 'CONNECTED',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
      };
    case 'PENDING_PERMISSION':
      return {
        label: 'PENDING_PERMISSION',
        className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
      };
    case 'NEEDS_CONFIGURATION':
      return {
        label: 'NEEDS_CONFIGURATION',
        className: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
    case 'ERROR':
      return {
        label: 'ERROR',
        className: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800',
      };
    case 'DISCONNECTED':
      return {
        label: 'DISCONNECTED',
        className: 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
      };
    default:
      return {
        label: 'NOT_CONNECTED',
        className: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
  }
}

export function IntegrationsView({
  integrations,
  syncRuns,
  webhookEvents,
  manualSessions,
  canEdit,
  onRefresh,
}: IntegrationsViewProps) {
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyPlatform, setBusyPlatform] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Sync panel state per platform
  const [syncTargetMap, setSyncTargetMap] = useState<Record<string, string>>({});
  const [openSyncCode, setOpenSyncCode] = useState<string | null>(null);

  // Hybrid Manual Capture & Preview state
  const [capturePlatform, setCapturePlatform] = useState<PlatformCode>('instagram');
  const [captureUrl, setCaptureUrl] = useState('');
  const [captureNotes, setCaptureNotes] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submittingCapture, setSubmittingCapture] = useState(false);
  const [previewData, setPreviewData] = useState<ManualCapturePreview | null>(null);
  const [contentTitle, setContentTitle] = useState('');
  const [userApproved, setUserApproved] = useState(false);
  const [commentRows, setCommentRows] = useState<DraftCommentRow[]>([
    {
      authorDisplayName: '',
      authorProfileUrl: '',
      text: '',
      rawTimestampText: '1 jam yang lalu',
    },
  ]);

  // Tab log integrasi
  const [activeLogTab, setActiveLogTab] = useState<'sync' | 'webhook' | 'manual'>('sync');

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.data && event.data.type === 'OAUTH_PLATFORM_RESULT') {
        const msg = String(event.data.message || 'Callback OAuth diterima.');
        if (event.data.ok) {
          setErrorMsg(null);
          setStatusMsg(msg);
        } else {
          setErrorMsg(msg);
        }
        await onRefresh();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onRefresh]);

  const notify = (msg: string, isError = false) => {
    if (isError) {
      setErrorMsg(msg);
      setStatusMsg(null);
    } else {
      setStatusMsg(msg);
      setErrorMsg(null);
    }
  };

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      notify('Clipboard browser tidak tersedia; salin URL secara manual.', true);
    }
  };

  const handleConnectOAuth = async (platformCode: PlatformCode) => {
    setBusyPlatform(platformCode);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ authUrl: string }>(
        `/api/integrations/${platformCode}/oauth/url`
      );
      const popup = window.open(
        res.authUrl,
        `oauth_${platformCode}`,
        'width=600,height=720,menubar=no,toolbar=no'
      );
      if (!popup) {
        notify('Popup browser diblokir. Izinkan popup untuk menyelesaikan login OAuth.', true);
      } else {
        notify(`Jendela otorisasi OAuth ${platformCode.toUpperCase()} dibuka.`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal memulai OAuth.', true);
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleTestConnection = async (platformCode: PlatformCode) => {
    setBusyPlatform(platformCode);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        testResult: { message: string; connectionStatus: string };
      }>(`/api/integrations/${platformCode}/test`, { method: 'POST' });
      notify(res.testResult.message, !res.ok);
      await onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal menguji koneksi.', true);
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleDisconnect = async (platformCode: PlatformCode) => {
    setBusyPlatform(platformCode);
    try {
      await apiRequest(`/api/integrations/${platformCode}/disconnect`, { method: 'POST' });
      notify(`Koneksi ${platformCode.toUpperCase()} diputuskan dan token dihapus.`);
      await onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal memutuskan koneksi.', true);
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleRunSync = async (platformCode: PlatformCode) => {
    setBusyPlatform(platformCode);
    try {
      const targetObjectId = (syncTargetMap[platformCode] || '').trim();
      const res = await apiRequest<{ message?: string; savedComments?: number }>(
        `/api/integrations/${platformCode}/sync`,
        {
          method: 'POST',
          body: JSON.stringify({ targetObjectId }),
        }
      );
      notify(res.message || `Sinkronisasi ${platformCode} selesai (${res.savedComments ?? 0} komentar).`);
      setOpenSyncCode(null);
      await onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sinkronisasi platform gagal.', true);
      await onRefresh();
    } finally {
      setBusyPlatform(null);
    }
  };

  const handlePreviewManualUrl = async (e: FormEvent) => {
    e.preventDefault();
    setPreviewLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{ preview: ManualCapturePreview }>(
        '/api/manual-captures/preview',
        {
          method: 'POST',
          body: JSON.stringify({
            platformCode: capturePlatform,
            sourceUrl: captureUrl.trim(),
            notes: captureNotes.trim(),
          }),
        }
      );
      setPreviewData(res.preview);
      setContentTitle(res.preview.title);
      setUserApproved(false);
      notify(`Pratinjau URL ${capturePlatform.toUpperCase()} tervalidasi (${res.preview.previewMethod}).`);
      await onRefresh();
    } catch (err) {
      setPreviewData(null);
      notify(err instanceof Error ? err.message : 'Validasi URL gagal.', true);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSubmitManualCapture = async (e: FormEvent) => {
    e.preventDefault();
    if (!previewData) {
      notify('Jalankan "Pratinjau & Validasi Domain" terlebih dahulu.', true);
      return;
    }
    if (!userApproved) {
      notify('Centang persetujuan eksplisit pengguna sebelum menyimpan komentar.', true);
      return;
    }

    setSubmittingCapture(true);
    try {
      const res = await apiRequest<{ savedComments: number }>('/api/manual-captures/sessions', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: previewData.sessionId,
          platformCode: previewData.platformCode,
          sourceUrl: previewData.normalizedUrl,
          externalId: previewData.externalId,
          contentTitle: contentTitle.trim() || previewData.title,
          contentCaption: previewData.caption,
          notes: captureNotes.trim(),
          userApproved,
          comments: commentRows.map((row) => ({
            authorDisplayName: row.authorDisplayName.trim() || undefined,
            authorProfileUrl: row.authorProfileUrl.trim() || null,
            text: row.text.trim(),
            rawTimestampText: row.rawTimestampText.trim() || null,
          })),
        }),
      });
      notify(
        `Berhasil menyimpan & menganalisis ${res.savedComments} komentar ${previewData.platformCode.toUpperCase()} ke Data Prospek aktual.`
      );
      setPreviewData(null);
      setCaptureUrl('');
      setCaptureNotes('');
      setUserApproved(false);
      setCommentRows([
        { authorDisplayName: '', authorProfileUrl: '', text: '', rawTimestampText: '1 jam yang lalu' },
      ]);
      await onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gagal menyimpan sesi capture manual.', true);
    } finally {
      setSubmittingCapture(false);
    }
  };

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
        >
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200">
          {statusMsg}
        </div>
      )}

      {/* Header Ringkasan Arsitektur Hybrid 4 Platform */}
      <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-3xl">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#C9A96E]" />
            <span>Integrasi Hybrid 4 Platform (OAuth Resmi, Webhook, Desktop Agent &amp; Manual Capture)</span>
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
            Token OAuth dienkripsi AES-256-GCM di server Neon PostgreSQL tanpa pernah menyimpan password atau cookie akun media sosial. Platform tanpa kredensial OAuth tetap dapat dijalankan langsung melalui <strong>Hybrid Manual Capture</strong> dengan persetujuan operator.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onRefresh()}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Muat Ulang Status</span>
        </button>
      </section>

      {/* Kartu 4 Platform */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {integrations.map((item) => {
          const { platform, connection } = item;
          const badge = getConnectionStatusBadge(connection.connectionStatus);
          const code = platform.code as PlatformCode;
          const isBusy = busyPlatform === code;
          const browserOrigin =
            typeof window !== 'undefined' ? window.location.origin : '';
          const callbackUrl = browserOrigin
            ? `${browserOrigin}/api/integrations/${code}/oauth/callback`
            : item.oauthCallbackUrlHint;

          return (
            <div
              key={platform.id}
              className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                      {platform.displayName}
                    </h3>
                    <span className="font-mono text-[11px] text-[#9A7B3E] dark:text-[#C9A96E]">
                      {platform.supportStatus}
                    </span>
                  </div>
                  <span
                    className={`px-2 py-0.5 text-[11px] font-mono font-semibold rounded border ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {item.complianceNote}
                </p>

                {/* Kesiapan jalur capture */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-[#0B1120] border border-slate-200/80 dark:border-slate-800 text-[11px]">
                  <div>
                    <span className="text-slate-500">API / OAuth:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {item.captureModes.officialApi || item.captureModes.oauthApi ? 'Siap/Tersedia' : 'Perlu Env'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Webhook:</span>{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {item.captureModes.webhook ? 'Terkonfigurasi' : code === 'youtube' ? 'N/A' : 'Belum Set'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Manual / Agent:</span>{' '}
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      Aktif (Hybrid)
                    </span>
                  </div>
                </div>

                {/* Metadata Akun & Env */}
                <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1">
                  <div>
                    <span className="text-slate-500">Akun Terhubung:</span>{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {connection.accountDisplayName || 'Belum terhubung'}
                    </span>
                    {connection.externalAccountId && (
                      <span className="font-mono text-[11px] text-slate-400 ml-1">
                        ({connection.externalAccountId})
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-500">Scope / Izin:</span>{' '}
                    <span className="font-mono text-[11px]">
                      {connection.permissions.length > 0
                        ? connection.permissions.join(', ')
                        : item.requiredScopes.join(', ')}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Verifikasi Terakhir:</span>{' '}
                    <span className="font-mono text-[11px]">
                      {connection.lastVerifiedAt
                        ? formatJakartaDateTime(connection.lastVerifiedAt)
                        : 'Belum diuji'}
                    </span>
                    {item.lastSyncRun && (
                      <span className="ml-2 font-mono text-[11px] text-slate-500">
                        · Sync: {item.lastSyncRun.status} ({item.lastSyncRun.itemsSaved} simpan)
                      </span>
                    )}
                  </div>
                  {!item.oauthConfigured && (
                    <div className="text-[11px] text-amber-700 dark:text-amber-300">
                      Env server dibutuhkan untuk mode OAuth/API: <span className="font-mono">{item.requiredEnvVars.join(', ')}</span>
                    </div>
                  )}
                  {connection.lastError && (
                    <div className="text-[11px] text-red-600 dark:text-red-400">
                      Catatan: {connection.lastError}
                    </div>
                  )}
                </div>

                {/* Copyable Callback URL untuk non-YouTube */}
                {code !== 'youtube' && (
                  <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B1120] space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">OAuth Redirect URI:</span>
                      <button
                        type="button"
                        onClick={() => handleCopyText(`cb-${code}`, callbackUrl)}
                        className="inline-flex items-center gap-1 text-[#9A7B3E] dark:text-[#C9A96E] hover:underline"
                      >
                        <Copy className="w-3 h-3" />
                        <span>{copiedKey === `cb-${code}` ? 'Tersalin' : 'Salin URL'}</span>
                      </button>
                    </div>
                    <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all">
                      {callbackUrl}
                    </div>
                  </div>
                )}

                {/* Input Sync Target Object jika dibuka */}
                {openSyncCode === code && (
                  <div className="p-3 rounded-lg border border-[#C9A96E]/50 bg-[#C9A96E]/5 space-y-2">
                    <label
                      htmlFor={`sync-target-${code}`}
                      className="block text-[11px] font-medium text-slate-700 dark:text-slate-200"
                    >
                      {code === 'youtube'
                        ? 'URL / ID Video YouTube untuk Sinkronisasi Komentar'
                        : code === 'facebook'
                          ? 'ID Post / Object Facebook Page (mis. pageId_postId)'
                          : code === 'instagram'
                            ? 'IG Media ID akun Business/Creator Anda'
                            : 'Target Video ID TikTok'}
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <input
                        id={`sync-target-${code}`}
                        type="text"
                        value={syncTargetMap[code] || ''}
                        onChange={(e) =>
                          setSyncTargetMap((prev) => ({ ...prev, [code]: e.target.value }))
                        }
                        placeholder={
                          code === 'youtube'
                            ? 'https://www.youtube.com/watch?v=...'
                            : 'Masukkan ID objek terotorisasi'
                        }
                        className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] font-mono"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRunSync(code)}
                        className="px-3 py-1.5 text-xs font-semibold rounded bg-[#C9A96E] text-[#0B1120] disabled:opacity-50"
                      >
                        Jalankan Sync
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Action Footer */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {canEdit && code !== 'youtube' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleConnectOAuth(code)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] hover:bg-[#d6b87f] disabled:opacity-50"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Hubungkan OAuth</span>
                    </button>
                  )}

                  {canEdit && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleTestConnection(code)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      <PlugZap className="w-3.5 h-3.5" />
                      <span>Tes Koneksi</span>
                    </button>
                  )}

                  {canEdit && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setOpenSyncCode((prev) => (prev === code ? null : code))}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Sinkronkan</span>
                    </button>
                  )}

                  {canEdit && (connection.hasEncryptedCredential || connection.connectionStatus === 'CONNECTED') && code !== 'youtube' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDisconnect(code)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50"
                    >
                      <Unplug className="w-3.5 h-3.5" />
                      <span>Putuskan</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!canEdit || isBusy}
                  onClick={async () => {
                    try {
                      await apiRequest(`/api/platforms/${platform.code}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ enabled: !platform.enabled }),
                      });
                      notify(`Status antrean ${platform.displayName} diperbarui.`);
                      await onRefresh();
                    } catch (err) {
                      notify(
                        err instanceof Error ? err.message : 'Gagal mengubah status antrean platform.',
                        true
                      );
                    }
                  }}
                  className="text-xs font-medium underline text-slate-600 dark:text-slate-300 disabled:opacity-50"
                >
                  Antrean: {platform.enabled ? 'Aktif' : 'Nonaktif'}
                </button>
              </div>
            </div>
          );
        })}
      </section>

      {/* Panel Hybrid Manual Capture & Preview */}
      <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-5">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Hybrid Manual Capture &amp; Pratinjau URL Publik (4 Platform)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Tempel tautan konten publik YouTube, Facebook, Instagram, atau TikTok. Server memvalidasi domain resmi (anti-SSRF), mengambil pratinjau resmi bila tersedia, lalu menilai komentar dengan bobot 40% Konten · 35% Wilayah · 25% Kebaruan (Ambang Hijau &ge; 70%) setelah persetujuan eksplisit Anda.
          </p>
        </div>

        <form onSubmit={handlePreviewManualUrl} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-2">
            <label htmlFor="manual-platform" className="block text-xs text-slate-500 mb-1">
              Platform
            </label>
            <select
              id="manual-platform"
              value={capturePlatform}
              onChange={(e) => {
                setCapturePlatform(e.target.value as PlatformCode);
                setPreviewData(null);
              }}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
            >
              <option value="youtube">YouTube</option>
              <option value="facebook">Facebook</option>
              <option value="instagram">Instagram</option>
              <option value="tiktok">TikTok</option>
            </select>
          </div>
          <div className="md:col-span-5">
            <label htmlFor="manual-url" className="block text-xs text-slate-500 mb-1">
              URL Publik Konten / Video / Post
            </label>
            <input
              id="manual-url"
              type="url"
              required
              value={captureUrl}
              onChange={(e) => setCaptureUrl(e.target.value)}
              placeholder="https://www.instagram.com/p/..."
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="manual-notes" className="block text-xs text-slate-500 mb-1">
              Catatan Sesi (Opsional)
            </label>
            <input
              id="manual-notes"
              type="text"
              value={captureNotes}
              onChange={(e) => setCaptureNotes(e.target.value)}
              placeholder="Mis. Grup Properti Pontianak"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
            />
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={!canEdit || previewLoading}
              className="w-full px-3 py-2 text-xs font-semibold rounded-lg bg-[#0B1120] text-white dark:bg-[#C9A96E] dark:text-[#0B1120] disabled:opacity-50"
            >
              {previewLoading ? 'Memeriksa...' : 'Pratinjau URL'}
            </button>
          </div>
        </form>

        {previewData && (
          <form
            onSubmit={handleSubmitManualCapture}
            className="p-4 rounded-xl border border-[#C9A96E]/40 bg-slate-50 dark:bg-[#0B1120] space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Pratinjau Tervalidasi ({previewData.previewMethod})</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  {previewData.complianceNotice}
                </p>
              </div>
              <a
                href={previewData.normalizedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-[#9A7B3E] dark:text-[#C9A96E] hover:underline"
              >
                <span>Buka Konten</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>

            <div>
              <label htmlFor="manual-title" className="block text-xs text-slate-500 mb-1">
                Judul / Topik Konten
              </label>
              <input
                id="manual-title"
                type="text"
                required
                value={contentTitle}
                onChange={(e) => setContentTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
              />
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Daftar Komentar Publik yang Akan Dianalisis ({commentRows.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setCommentRows((prev) => [
                      ...prev,
                      {
                        authorDisplayName: '',
                        authorProfileUrl: '',
                        text: '',
                        rawTimestampText: '1 jam yang lalu',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#9A7B3E] dark:text-[#C9A96E] hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah Baris Komentar</span>
                </button>
              </div>

              {commentRows.map((row, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end"
                >
                  <div className="md:col-span-3">
                    <label className="block text-[11px] text-slate-500 mb-1">
                      Nama Akun / Handle
                    </label>
                    <input
                      type="text"
                      value={row.authorDisplayName}
                      onChange={(e) =>
                        setCommentRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, authorDisplayName: e.target.value } : r
                          )
                        )
                      }
                      placeholder="@budi_pontianak"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
                    />
                  </div>
                  <div className="md:col-span-5">
                    <label className="block text-[11px] text-slate-500 mb-1">
                      Teks Komentar Publik
                    </label>
                    <input
                      type="text"
                      required
                      value={row.text}
                      onChange={(e) =>
                        setCommentRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, text: e.target.value } : r))
                        )
                      }
                      placeholder="Berapa harga rumah subsidi di Pontianak / Kubu Raya?"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-[11px] text-slate-500 mb-1">
                      Waktu Relatif (Opsional)
                    </label>
                    <input
                      type="text"
                      value={row.rawTimestampText}
                      onChange={(e) =>
                        setCommentRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, rawTimestampText: e.target.value } : r
                          )
                        )
                      }
                      placeholder="2 hari yang lalu"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
                    />
                  </div>
                  <div className="md:col-span-1 flex justify-end">
                    {commentRows.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Hapus baris komentar ${idx + 1}`}
                        onClick={() =>
                          setCommentRows((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-1.5 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
              <label className="inline-flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={userApproved}
                  onChange={(e) => setUserApproved(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Saya menyetujui bahwa URL &amp; komentar publik ini diperoleh secara sah oleh operator tanpa bypass login/CAPTCHA/anti-bot.
                </span>
              </label>

              <button
                type="submit"
                disabled={submittingCapture || !userApproved}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] hover:bg-[#d6b87f] disabled:opacity-50"
              >
                {submittingCapture ? 'Menganalisis...' : 'Simpan & Analisis Prospek'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Log Integrasi (Sync Runs, Webhook Events, Manual Capture Sessions) */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Log Sinkronisasi, Webhook &amp; Sesi Manual
          </h2>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setActiveLogTab('sync')}
              className={`px-3 py-1.5 rounded-lg font-medium ${
                activeLogTab === 'sync'
                  ? 'bg-[#0B1120] text-white dark:bg-[#C9A96E] dark:text-[#0B1120]'
                  : 'text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Sync Runs ({syncRuns.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveLogTab('webhook')}
              className={`px-3 py-1.5 rounded-lg font-medium ${
                activeLogTab === 'webhook'
                  ? 'bg-[#0B1120] text-white dark:bg-[#C9A96E] dark:text-[#0B1120]'
                  : 'text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Webhook Events ({webhookEvents.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveLogTab('manual')}
              className={`px-3 py-1.5 rounded-lg font-medium ${
                activeLogTab === 'manual'
                  ? 'bg-[#0B1120] text-white dark:bg-[#C9A96E] dark:text-[#0B1120]'
                  : 'text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Manual Sessions ({manualSessions.length})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {activeLogTab === 'sync' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-[#0B1120] text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Platform</th>
                  <th className="px-4 py-2.5">Metode</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Diterima / Disimpan</th>
                  <th className="px-4 py-2.5">Catatan</th>
                  <th className="px-4 py-2.5">Waktu (WIB)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {syncRuns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      Belum ada riwayat sinkronisasi API/Manual.
                    </td>
                  </tr>
                ) : (
                  syncRuns.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-2.5 font-mono uppercase">{r.platformCode}</td>
                      <td className="px-4 py-2.5 font-mono">{r.syncMethod}</td>
                      <td className="px-4 py-2.5 font-mono">{r.status}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        {r.itemsReceived} / {r.itemsSaved}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">
                        {r.errorMessage || 'OK'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-500 whitespace-nowrap">
                        {formatJakartaDateTime(r.startedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeLogTab === 'webhook' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-[#0B1120] text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Platform</th>
                  <th className="px-4 py-2.5">Event ID</th>
                  <th className="px-4 py-2.5">Tipe</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Diterima (WIB)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {webhookEvents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      Belum ada webhook event terverifikasi yang diterima.
                    </td>
                  </tr>
                ) : (
                  webhookEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-4 py-2.5 font-mono uppercase">{ev.platformCode}</td>
                      <td className="px-4 py-2.5 font-mono">{ev.externalEventId}</td>
                      <td className="px-4 py-2.5">{ev.eventType}</td>
                      <td className="px-4 py-2.5 font-mono">{ev.processingStatus}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-500 whitespace-nowrap">
                        {formatJakartaDateTime(ev.receivedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeLogTab === 'manual' && (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-[#0B1120] text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Platform</th>
                  <th className="px-4 py-2.5">URL Sumber</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Komentar Disimpan</th>
                  <th className="px-4 py-2.5">Waktu (WIB)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {manualSessions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      Belum ada sesi capture manual.
                    </td>
                  </tr>
                ) : (
                  manualSessions.map((ms) => (
                    <tr key={ms.id}>
                      <td className="px-4 py-2.5 font-mono uppercase">{ms.platformCode}</td>
                      <td className="px-4 py-2.5 max-w-[280px] truncate">{ms.sourceUrl}</td>
                      <td className="px-4 py-2.5 font-mono">{ms.status}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">{ms.commentsCaptured}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-500 whitespace-nowrap">
                        {formatJakartaDateTime(ms.startedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}

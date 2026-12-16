import { useEffect, useState, type FormEvent } from 'react';
import {
  KeyRound,
  Plus,
  Trash2,
  Sparkles,
  Check,
  X,
  Play,
  Pause,
  RotateCcw,
  Square,
  AlertOctagon,
  ShieldAlert,
  Pencil,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatJakartaDateTime } from '../shared/scoring';
import { IntegrationsView } from './IntegrationsView';
import type {
  AuditLogRecord,
  AuthUser,
  BotSettingsConfig,
  BotTaskRecord,
  KeywordRecord,
  KeywordSuggestionRecord,
  ManualCaptureSessionRecord,
  PlatformIntegrationOverview,
  PlatformRecord,
  PlatformSyncRunRecord,
  PlatformWebhookEventRecord,
  TargetLocationRecord,
  TaskEventRecord,
  UserRole,
  WorkerRecord,
} from '../shared/types';

interface OperationsViewsProps {
  activeMenu:
    | 'workers'
    | 'keywords'
    | 'locations'
    | 'platforms'
    | 'ai-settings'
    | 'schedule'
    | 'users'
    | 'logs';
  currentUser: AuthUser;
  workers: WorkerRecord[];
  tasks: BotTaskRecord[];
  taskEvents: TaskEventRecord[];
  keywords: KeywordRecord[];
  suggestions: KeywordSuggestionRecord[];
  locations: TargetLocationRecord[];
  platforms: PlatformRecord[];
  integrations: PlatformIntegrationOverview[];
  syncRuns: PlatformSyncRunRecord[];
  webhookEvents: PlatformWebhookEventRecord[];
  manualSessions: ManualCaptureSessionRecord[];
  settings: BotSettingsConfig;
  users: AuthUser[];
  auditLogs: AuditLogRecord[];
  onRefresh: () => Promise<void>;
  onBotControl: (action: 'START' | 'PAUSE' | 'RESUME' | 'STOP' | 'EMERGENCY_STOP') => Promise<void>;
}

export function OperationsViews({
  activeMenu,
  currentUser,
  workers,
  tasks,
  taskEvents,
  keywords,
  suggestions,
  locations,
  platforms,
  integrations,
  syncRuns,
  webhookEvents,
  manualSessions,
  settings,
  users,
  auditLogs,
  onRefresh,
  onBotControl,
}: OperationsViewsProps) {
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Workers state
  const [pairMode, setPairMode] = useState<'local' | 'vps'>(settings.activeWorkerMode);
  const [generatedPairing, setGeneratedPairing] = useState<{
    pairingCode: string;
    expiresAt: string;
  } | null>(null);

  // Keywords state
  const [newPhrase, setNewPhrase] = useState('');
  const [newCategory, setNewCategory] = useState('properti');
  const [newRegion, setNewRegion] = useState('Pontianak');
  const [newPlatform, setNewPlatform] = useState('youtube');
  const [newPriority, setNewPriority] = useState(8);
  const [newApprovalMode, setNewApprovalMode] = useState<'manual' | 'approval' | 'auto'>('approval');
  const [editingKeywordId, setEditingKeywordId] = useState<string | null>(null);
  const [editKwPhrase, setEditKwPhrase] = useState('');
  const [editKwRegion, setEditKwRegion] = useState('');
  const [editKwCategory, setEditKwCategory] = useState('');
  const [editKwPriority, setEditKwPriority] = useState(5);
  const [editKwApprovalMode, setEditKwApprovalMode] = useState<'manual' | 'approval' | 'auto'>('approval');

  // Locations state
  const [locName, setLocName] = useState('');
  const [locCode, setLocCode] = useState('');
  const [locSynonyms, setLocSynonyms] = useState('');
  const [locAreaNotes, setLocAreaNotes] = useState('');
  const [editingLocationId, setEditingLocationId] = useState<string | null>(null);
  const [editLocName, setEditLocName] = useState('');
  const [editLocCode, setEditLocCode] = useState('');
  const [editLocSynonyms, setEditLocSynonyms] = useState('');
  const [editLocNotes, setEditLocNotes] = useState('');

  // Settings local editable copies
  const [aiModel, setAiModel] = useState(settings.aiModel);
  const [promptVersion, setPromptVersion] = useState(settings.promptVersion);
  const [wContent, setWContent] = useState(Math.round(settings.scoringWeights.content * 100));
  const [wLocation, setWLocation] = useState(Math.round(settings.scoringWeights.location * 100));
  const [wRecency, setWRecency] = useState(Math.round(settings.scoringWeights.recency * 100));
  const [greenThreshold, setGreenThreshold] = useState(settings.greenThreshold);
  const [monthlyCap, setMonthlyCap] = useState(settings.monthlyBudgetCapIdr);
  const [dailyCap, setDailyCap] = useState(settings.dailyBudgetCapIdr);
  const [windowDays, setWindowDays] = useState(settings.commentWindowDays);
  const [maxVideos, setMaxVideos] = useState(settings.maxVideosPerRun);
  const [maxComments, setMaxComments] = useState(settings.maxCommentsPerVideo);
  const [intervalMin, setIntervalMin] = useState(settings.scheduleIntervalMinutes);
  const [workerMode, setWorkerMode] = useState<'local' | 'vps'>(settings.activeWorkerMode);
  const [deduplicationPolicy, setDeduplicationPolicy] = useState<
    'strict_same_platform' | 'manual_review_required'
  >(settings.deduplicationPolicy ?? 'strict_same_platform');
  const [notifyOnGreenLead, setNotifyOnGreenLead] = useState(
    settings.notificationPrefs?.notifyOnGreenLead ?? true
  );
  const [notifyOnWorkerOffline, setNotifyOnWorkerOffline] = useState(
    settings.notificationPrefs?.notifyOnWorkerOffline ?? true
  );

  useEffect(() => {
    setAiModel(settings.aiModel);
    setPromptVersion(settings.promptVersion);
    setWContent(Math.round(settings.scoringWeights.content * 100));
    setWLocation(Math.round(settings.scoringWeights.location * 100));
    setWRecency(Math.round(settings.scoringWeights.recency * 100));
    setGreenThreshold(settings.greenThreshold);
    setMonthlyCap(settings.monthlyBudgetCapIdr);
    setDailyCap(settings.dailyBudgetCapIdr);
    setWindowDays(settings.commentWindowDays);
    setMaxVideos(settings.maxVideosPerRun);
    setMaxComments(settings.maxCommentsPerVideo);
    setIntervalMin(settings.scheduleIntervalMinutes);
    setWorkerMode(settings.activeWorkerMode);
    setDeduplicationPolicy(settings.deduplicationPolicy ?? 'strict_same_platform');
    setNotifyOnGreenLead(settings.notificationPrefs?.notifyOnGreenLead ?? true);
    setNotifyOnWorkerOffline(settings.notificationPrefs?.notifyOnWorkerOffline ?? true);
  }, [settings]);

  // Users & Password change state
  const [userEmail, setUserEmail] = useState('');
  const [userDisplay, setUserDisplay] = useState('');
  const [userPassword, setUserPassword] = useState('');
  const [userRole, setUserRole] = useState<UserRole>('operator');
  const [currPassword, setCurrPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');

  const notify = (msg: string, isErr = false) => {
    if (isErr) {
      setErrorMsg(msg);
      setInfoMsg(null);
    } else {
      setInfoMsg(msg);
      setErrorMsg(null);
    }
  };

  if (activeMenu === 'workers') {
    const handleGeneratePair = async () => {
      try {
        const res = await apiRequest<{ pairingCode: string; expiresAt: string }>(
          '/api/workers/pair-code',
          { method: 'POST', body: JSON.stringify({ mode: pairMode }) }
        );
        setGeneratedPairing(res);
        notify(`Pairing code ${res.pairingCode} dibuat (berlaku 10 menit).`);
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal membuat pairing code.', true);
      }
    };

    const handleRevokeWorker = async (id: string) => {
      try {
        await apiRequest(`/api/workers/${id}/revoke`, { method: 'POST' });
        notify('Token perangkat worker berhasil dicabut dan lease dilepas.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal mencabut worker.', true);
      }
    };

    const handleSwitchMode = async (mode: 'local' | 'vps') => {
      try {
        await apiRequest('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ activeWorkerMode: mode }),
        });
        setPairMode(mode);
        notify(`Mode operasi aktif diubah ke ${mode.toUpperCase()}. Hentikan worker mode lama sebelum memulai.`);
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal mengubah mode.', true);
      }
    };

    return (
      <div className="space-y-6">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}
        {infoMsg && (
          <div className="p-3 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100">
            {infoMsg}
          </div>
        )}

        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Kontrol Eksekusi &amp; Mode Worker (Satu Worker Aktif)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Status bot saat ini: <strong className="font-mono">{settings.botState}</strong> · Mode aktif:{' '}
                <strong className="font-mono">{settings.activeWorkerMode}</strong>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onBotControl('START')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start</span>
              </button>
              <button
                type="button"
                onClick={() => onBotControl('PAUSE')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 whitespace-nowrap"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>
              <button
                type="button"
                onClick={() => onBotControl('RESUME')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
              <button
                type="button"
                onClick={() => onBotControl('STOP')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Stop</span>
              </button>
              <button
                type="button"
                onClick={() => onBotControl('EMERGENCY_STOP')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 whitespace-nowrap"
              >
                <AlertOctagon className="w-3.5 h-3.5" />
                <span>Emergency Stop</span>
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Mode Worker:
              </span>
              <button
                type="button"
                onClick={() => handleSwitchMode('local')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border ${
                  settings.activeWorkerMode === 'local'
                    ? 'bg-[#0F172A] text-white border-[#0F172A] dark:bg-[#C9A96E] dark:text-[#0B1120] dark:border-[#C9A96E]'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                Lokal (Desktop Agent Windows)
              </button>
              <button
                type="button"
                onClick={() => handleSwitchMode('vps')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border ${
                  settings.activeWorkerMode === 'vps'
                    ? 'bg-[#0F172A] text-white border-[#0F172A] dark:bg-[#C9A96E] dark:text-[#0B1120] dark:border-[#C9A96E]'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                VPS (Server Worker)
              </button>
            </div>

            <button
              type="button"
              onClick={handleGeneratePair}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-[#C9A96E] text-[#9A7B3E] dark:text-[#C9A96E] hover:bg-[#C9A96E]/10 whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Buat Pairing Code ({pairMode.toUpperCase()})</span>
            </button>
          </div>

          {generatedPairing && (
            <div className="p-4 rounded-lg border border-[#C9A96E]/50 bg-[#C9A96E]/10 text-xs space-y-1.5">
              <div className="font-semibold text-slate-900 dark:text-white">
                Pairing Code Sekali Pakai:{' '}
                <span className="font-mono text-sm select-all">{generatedPairing.pairingCode}</span>
              </div>
              <div className="text-slate-600 dark:text-slate-300">
                Jalankan di folder <code>agent/</code> Windows Anda:
              </div>
              <pre className="p-2.5 rounded bg-[#0B1120] text-slate-100 font-mono text-[11px] overflow-x-auto">
                {`cd agent && npm install && npx playwright install chromium\n$env:CONTROL_PLANE_URL="${window.location.origin}"; $env:PAIRING_CODE="${generatedPairing.pairingCode}"; npm start`}
              </pre>
            </div>
          )}
        </section>

        {/* Daftar Worker */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Perangkat Worker Terdaftar ({workers.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 bg-slate-50 dark:bg-[#0B1120]">
                  <th className="py-2.5 px-4 font-medium">Perangkat</th>
                  <th className="py-2.5 px-4 font-medium">Mode</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Heartbeat Terakhir</th>
                  <th className="py-2.5 px-4 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {workers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-xs text-slate-500">
                      Belum ada Desktop Agent terpasang. Buat Pairing Code di atas untuk menghubungkan worker Windows.
                    </td>
                  </tr>
                ) : (
                  workers.map((w) => (
                    <tr key={w.id}>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {w.deviceName}
                        </div>
                        <div className="text-xs text-slate-500">
                          v{w.agentVersion} · {w.browserInfo}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs">{w.mode}</td>
                      <td className="py-3 px-4 font-mono text-xs">{w.status}</td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-500">
                        {formatJakartaDateTime(w.lastHeartbeatAt)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {w.status !== 'revoked' && (
                          <button
                            type="button"
                            onClick={() => handleRevokeWorker(w.id)}
                            className="text-xs font-medium text-red-600 hover:underline"
                          >
                            Cabut Token
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Antrean Task & Lease */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Antrean Tugas &amp; Checkpoint ({tasks.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 bg-slate-50 dark:bg-[#0B1120]">
                  <th className="py-2.5 px-4 font-medium">Correlation ID</th>
                  <th className="py-2.5 px-4 font-medium">Tipe &amp; Platform</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Retry</th>
                  <th className="py-2.5 px-4 font-medium">Diperbarui</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {tasks.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-xs text-slate-500">
                      Antrean kosong. Tekan tombol Start untuk menjadwalkan kata kunci aktif.
                    </td>
                  </tr>
                ) : (
                  tasks.map((t) => {
                    const step = typeof t.checkpoint?.step === 'string' ? t.checkpoint.step : '-';
                    const processedCount = Array.isArray(t.checkpoint?.processedVideoIds)
                      ? t.checkpoint.processedVideoIds.length
                      : 0;
                    return (
                      <tr key={t.id}>
                        <td className="py-3 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                          <div>{t.correlationId}</div>
                          <div className="text-[11px] text-slate-400">
                            Checkpoint: {step} ({processedCount} video)
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          {t.taskType} · {t.platformCode}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs">
                          {t.status}
                          {t.errorCode ? ` (${t.errorCode})` : ''}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-xs">
                          {t.retryCount}/{t.maxRetries}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-500">
                          {formatJakartaDateTime(t.updatedAt)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Log Checkpoint & Error Worker */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Log Aktivitas &amp; Error Worker ({taskEvents.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {taskEvents.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Belum ada event tugas atau error worker tercatat.
              </div>
            ) : (
              taskEvents.slice(0, 15).map((ev) => (
                <div key={ev.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {ev.eventType}
                    </span>{' '}
                    {ev.correlationId && (
                      <span className="font-mono text-slate-400">({ev.correlationId})</span>
                    )}
                    <div className="text-slate-600 dark:text-slate-300 mt-0.5">{ev.message}</div>
                  </div>
                  <div className="font-mono tabular-nums text-slate-500">
                    {formatJakartaDateTime(ev.createdAt)}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    );
  }

  if (activeMenu === 'keywords') {
    const handleAddKeyword = async (e: FormEvent) => {
      e.preventDefault();
      try {
        await apiRequest('/api/keywords', {
          method: 'POST',
          body: JSON.stringify({
            phrase: newPhrase,
            category: newCategory,
            targetRegion: newRegion,
            platformCode: newPlatform,
            priority: newPriority,
            approvalMode: newApprovalMode,
          }),
        });
        setNewPhrase('');
        notify('Kata kunci berhasil ditambahkan.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal menambahkan kata kunci.', true);
      }
    };

    const handleSuggest = async (id: string) => {
      try {
        const res = await apiRequest<{ autoApproved: boolean }>(`/api/keywords/${id}/suggest`, {
          method: 'POST',
        });
        notify(
          res.autoApproved
            ? 'Variasi kata kunci dibuat AI dan langsung diaktifkan (mode otomatis).'
            : 'Usulan variasi kata kunci AI masuk ke antrean persetujuan.'
        );
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal membuat variasi.', true);
      }
    };

    const handleDecision = async (id: string, decision: 'approved' | 'rejected') => {
      try {
        await apiRequest(`/api/keywords/suggestions/${id}/decision`, {
          method: 'POST',
          body: JSON.stringify({ decision }),
        });
        notify(
          decision === 'approved'
            ? 'Usulan variasi kata kunci disetujui dan ditambahkan.'
            : 'Usulan variasi kata kunci ditolak.'
        );
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal memproses keputusan usulan.', true);
      }
    };

    const startEditKeyword = (kw: KeywordRecord) => {
      setEditingKeywordId(kw.id);
      setEditKwPhrase(kw.phrase);
      setEditKwRegion(kw.targetRegion);
      setEditKwCategory(kw.category);
      setEditKwPriority(kw.priority);
      setEditKwApprovalMode(kw.approvalMode);
    };

    const handleSaveEditKeyword = async (e: FormEvent) => {
      e.preventDefault();
      if (!editingKeywordId) return;
      try {
        await apiRequest(`/api/keywords/${editingKeywordId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            phrase: editKwPhrase.trim(),
            targetRegion: editKwRegion.trim(),
            category: editKwCategory.trim(),
            priority: Math.max(1, Math.min(10, Number(editKwPriority) || 5)),
            approvalMode: editKwApprovalMode,
          }),
        });
        setEditingKeywordId(null);
        notify('Kata kunci berhasil diperbarui.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal memperbarui kata kunci.', true);
      }
    };

    return (
      <div className="space-y-6">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}
        {infoMsg && (
          <div className="p-3 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100">
            {infoMsg}
          </div>
        )}

        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-4">
            Tambah Kata Kunci Pencarian
          </h2>
          <form onSubmit={handleAddKeyword} className="grid grid-cols-1 md:grid-cols-6 gap-3">
            <div className="md:col-span-2">
              <label htmlFor="kw-phrase" className="block text-xs text-slate-500 mb-1">
                Frasa Kata Kunci
              </label>
              <input
                id="kw-phrase"
                type="text"
                required
                value={newPhrase}
                onChange={(e) => setNewPhrase(e.target.value)}
                placeholder="rumah minimalis pontianak"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
              />
            </div>
            <div>
              <label htmlFor="kw-region" className="block text-xs text-slate-500 mb-1">
                Wilayah Target
              </label>
              <input
                id="kw-region"
                type="text"
                value={newRegion}
                onChange={(e) => setNewRegion(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
              />
            </div>
            <div>
              <label htmlFor="kw-category" className="block text-xs text-slate-500 mb-1">
                Kategori
              </label>
              <input
                id="kw-category"
                type="text"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
              />
            </div>
            <div>
              <label htmlFor="kw-mode" className="block text-xs text-slate-500 mb-1">
                Mode Variasi AI
              </label>
              <select
                id="kw-mode"
                value={newApprovalMode}
                onChange={(e) =>
                  setNewApprovalMode(e.target.value as 'manual' | 'approval' | 'auto')
                }
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
              >
                <option value="manual">Manual</option>
                <option value="approval">AI dengan Persetujuan</option>
                <option value="auto">AI Otomatis</option>
              </select>
            </div>
            <div className="flex items-end gap-2">
              <div className="w-16">
                <label htmlFor="kw-prio" className="block text-xs text-slate-500 mb-1">
                  Prio
                </label>
                <input
                  id="kw-prio"
                  type="number"
                  min={1}
                  max={10}
                  value={newPriority}
                  onChange={(e) => setNewPriority(Number(e.target.value))}
                  className="w-full px-2 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <button
                type="submit"
                className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Simpan</span>
              </button>
            </div>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Daftar Kata Kunci ({keywords.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 bg-slate-50 dark:bg-[#0B1120]">
                  <th className="py-2.5 px-4 font-medium">Kata Kunci</th>
                  <th className="py-2.5 px-4 font-medium">Wilayah &amp; Kategori</th>
                  <th className="py-2.5 px-4 font-medium">Mode AI</th>
                  <th className="py-2.5 px-4 font-medium">Prioritas</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {keywords.map((kw) =>
                  editingKeywordId === kw.id ? (
                    <tr key={kw.id} className="bg-slate-50/70 dark:bg-[#0B1120]">
                      <td colSpan={6} className="p-4">
                        <form
                          onSubmit={handleSaveEditKeyword}
                          className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end"
                        >
                          <div className="md:col-span-2">
                            <label className="block text-[11px] text-slate-500 mb-1">Frasa</label>
                            <input
                              type="text"
                              required
                              value={editKwPhrase}
                              onChange={(e) => setEditKwPhrase(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-1">Wilayah</label>
                            <input
                              type="text"
                              required
                              value={editKwRegion}
                              onChange={(e) => setEditKwRegion(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-1">Kategori</label>
                            <input
                              type="text"
                              value={editKwCategory}
                              onChange={(e) => setEditKwCategory(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-1">Mode AI &amp; Prio</label>
                            <div className="flex gap-1.5">
                              <select
                                value={editKwApprovalMode}
                                onChange={(e) =>
                                  setEditKwApprovalMode(e.target.value as 'manual' | 'approval' | 'auto')
                                }
                                className="flex-1 px-2 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                              >
                                <option value="manual">Manual</option>
                                <option value="approval">Persetujuan</option>
                                <option value="auto">Otomatis</option>
                              </select>
                              <input
                                type="number"
                                min={1}
                                max={10}
                                value={editKwPriority}
                                onChange={(e) => setEditKwPriority(Number(e.target.value))}
                                className="w-12 px-1.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] font-mono"
                              />
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 justify-end">
                            <button
                              type="submit"
                              className="px-3 py-1.5 text-xs font-semibold rounded bg-[#C9A96E] text-[#0B1120]"
                            >
                              Simpan
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingKeywordId(null)}
                              className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700"
                            >
                              Batal
                            </button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  ) : (
                    <tr key={kw.id}>
                      <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                        {kw.phrase}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                        {kw.targetRegion} · {kw.category} · {kw.platformCode}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono">{kw.approvalMode}</td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs">{kw.priority}/10</td>
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/keywords/${kw.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ active: !kw.active }),
                              });
                              await onRefresh();
                            } catch (err) {
                              notify(err instanceof Error ? err.message : 'Gagal mengubah status kata kunci.', true);
                            }
                          }}
                          className="text-xs font-medium underline text-slate-700 dark:text-slate-300"
                        >
                          {kw.active ? 'Aktif' : 'Nonaktif'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                        {kw.approvalMode !== 'manual' && (
                          <button
                            type="button"
                            onClick={() => handleSuggest(kw.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border border-[#C9A96E] text-[#9A7B3E] dark:text-[#C9A96E]"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>Variasi AI</span>
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Edit kata kunci ${kw.phrase}`}
                          onClick={() => startEditKeyword(kw)}
                          className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Hapus kata kunci ${kw.phrase}`}
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/keywords/${kw.id}`, { method: 'DELETE' });
                              notify('Kata kunci dihapus.');
                              await onRefresh();
                            } catch (err) {
                              notify(err instanceof Error ? err.message : 'Gagal menghapus kata kunci.', true);
                            }
                          }}
                          className="p-1.5 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  )
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5">
          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-3">
            Antrean Persetujuan Variasi AI ({suggestions.filter((s) => s.status === 'pending').length} Menunggu)
          </h3>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {suggestions.map((s) => (
              <div key={s.id} className="py-3 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {s.suggestedPhrase}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Induk: {s.basePhrase || s.keywordId} · {s.rationale} · Status: {s.status}
                  </div>
                </div>
                {s.status === 'pending' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleDecision(s.id, 'approved')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#0F172A] dark:bg-[#C9A96E] text-white dark:text-[#0B1120]"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Setujui</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDecision(s.id, 'rejected')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Tolak</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  if (activeMenu === 'locations') {
    const handleAddLocation = async (e: FormEvent) => {
      e.preventDefault();
      try {
        await apiRequest('/api/locations', {
          method: 'POST',
          body: JSON.stringify({
            name: locName,
            regionCode: locCode,
            synonyms: locSynonyms
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            areaNotes: locAreaNotes.trim(),
          }),
        });
        setLocName('');
        setLocCode('');
        setLocSynonyms('');
        setLocAreaNotes('');
        notify('Wilayah target berhasil ditambahkan.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal menambah wilayah.', true);
      }
    };

    const startEditLocation = (loc: TargetLocationRecord) => {
      setEditingLocationId(loc.id);
      setEditLocName(loc.name);
      setEditLocCode(loc.regionCode);
      setEditLocSynonyms(loc.synonyms.join(', '));
      setEditLocNotes(loc.areaNotes || '');
    };

    const handleSaveEditLocation = async (e: FormEvent) => {
      e.preventDefault();
      if (!editingLocationId) return;
      try {
        await apiRequest(`/api/locations/${editingLocationId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: editLocName.trim(),
            regionCode: editLocCode.trim().toUpperCase(),
            synonyms: editLocSynonyms
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            areaNotes: editLocNotes.trim(),
          }),
        });
        setEditingLocationId(null);
        notify('Wilayah target berhasil diperbarui.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal memperbarui wilayah.', true);
      }
    };

    return (
      <div className="space-y-6">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}
        {infoMsg && (
          <div className="p-3 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100">
            {infoMsg}
          </div>
        )}
        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-4">
            Tambah Wilayah Target &amp; Sinonim
          </h2>
          <form onSubmit={handleAddLocation} className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div>
              <label htmlFor="loc-name" className="block text-xs text-slate-500 mb-1">
                Nama Wilayah
              </label>
              <input
                id="loc-name"
                type="text"
                required
                value={locName}
                onChange={(e) => setLocName(e.target.value)}
                placeholder="Mempawah"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
              />
            </div>
            <div>
              <label htmlFor="loc-code" className="block text-xs text-slate-500 mb-1">
                Kode
              </label>
              <input
                id="loc-code"
                type="text"
                required
                value={locCode}
                onChange={(e) => setLocCode(e.target.value)}
                placeholder="MPW"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
              />
            </div>
            <div>
              <label htmlFor="loc-syn" className="block text-xs text-slate-500 mb-1">
                Sinonim (pisah koma)
              </label>
              <input
                id="loc-syn"
                type="text"
                value={locSynonyms}
                onChange={(e) => setLocSynonyms(e.target.value)}
                placeholder="jongkat, sungai pinyuh"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
              />
            </div>
            <div>
              <label htmlFor="loc-notes" className="block text-xs text-slate-500 mb-1">
                Catatan Area
              </label>
              <input
                id="loc-notes"
                type="text"
                value={locAreaNotes}
                onChange={(e) => setLocAreaNotes(e.target.value)}
                placeholder="Area sekitar Pontianak"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full px-4 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120]"
              >
                Tambah Wilayah
              </button>
            </div>
          </form>
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {locations.map((loc) =>
              editingLocationId === loc.id ? (
                <form
                  key={loc.id}
                  onSubmit={handleSaveEditLocation}
                  className="p-4 bg-slate-50/70 dark:bg-[#0B1120] grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
                >
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Nama</label>
                    <input
                      type="text"
                      required
                      value={editLocName}
                      onChange={(e) => setEditLocName(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Kode</label>
                    <input
                      type="text"
                      required
                      value={editLocCode}
                      onChange={(e) => setEditLocCode(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Sinonim</label>
                    <input
                      type="text"
                      value={editLocSynonyms}
                      onChange={(e) => setEditLocSynonyms(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Catatan</label>
                    <input
                      type="text"
                      value={editLocNotes}
                      onChange={(e) => setEditLocNotes(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A]"
                    />
                  </div>
                  <div className="flex items-center gap-2 justify-end">
                    <button
                      type="submit"
                      className="px-3 py-1.5 text-xs font-semibold rounded bg-[#C9A96E] text-[#0B1120]"
                    >
                      Simpan
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingLocationId(null)}
                      className="px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700"
                    >
                      Batal
                    </button>
                  </div>
                </form>
              ) : (
                <div key={loc.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-white">
                      {loc.name} <span className="font-mono text-xs text-slate-400">({loc.regionCode})</span>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Sinonim: {loc.synonyms.join(', ') || 'Belum ada'}
                    </div>
                    {loc.areaNotes && (
                      <div className="text-[11px] text-slate-400 mt-0.5">{loc.areaNotes}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest(`/api/locations/${loc.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ active: !loc.active }),
                          });
                          await onRefresh();
                        } catch (err) {
                          notify(err instanceof Error ? err.message : 'Gagal mengubah status wilayah.', true);
                        }
                      }}
                      className="text-xs font-medium underline text-slate-700 dark:text-slate-300"
                    >
                      {loc.active ? 'Aktif' : 'Nonaktif'}
                    </button>
                    <button
                      type="button"
                      aria-label={`Edit wilayah ${loc.name}`}
                      onClick={() => startEditLocation(loc)}
                      className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Hapus wilayah ${loc.name}`}
                      onClick={async () => {
                        try {
                          await apiRequest(`/api/locations/${loc.id}`, { method: 'DELETE' });
                          notify('Wilayah target dihapus.');
                          await onRefresh();
                        } catch (err) {
                          notify(err instanceof Error ? err.message : 'Gagal menghapus wilayah.', true);
                        }
                      }}
                      className="p-1.5 text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )
            )}
          </div>
        </section>
      </div>
    );
  }

  if (activeMenu === 'platforms') {
    const canEdit = currentUser.role === 'super_admin' || currentUser.role === 'operator';
    return (
      <IntegrationsView
        integrations={integrations}
        syncRuns={syncRuns}
        webhookEvents={webhookEvents}
        manualSessions={manualSessions}
        canEdit={canEdit}
        onRefresh={onRefresh}
      />
    );
  }

  if (activeMenu === 'ai-settings' || activeMenu === 'schedule') {
    const handleSaveSettings = async (e: FormEvent) => {
      e.preventDefault();
      if (activeMenu === 'ai-settings' && wContent + wLocation + wRecency !== 100) {
        notify('Total bobot scoring (Isi + Wilayah + Waktu) harus tepat 100%.', true);
        return;
      }
      try {
        await apiRequest('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            aiModel,
            promptVersion,
            scoringWeights: {
              content: wContent / 100,
              location: wLocation / 100,
              recency: wRecency / 100,
            },
            greenThreshold,
            monthlyBudgetCapIdr: monthlyCap,
            dailyBudgetCapIdr: dailyCap,
            commentWindowDays: windowDays,
            maxVideosPerRun: maxVideos,
            maxCommentsPerVideo: maxComments,
            scheduleIntervalMinutes: intervalMin,
            activeWorkerMode: workerMode,
            deduplicationPolicy,
            notificationPrefs: {
              notifyOnGreenLead,
              notifyOnWorkerOffline,
            },
          }),
        });
        notify('Pengaturan berhasil disimpan ke control plane.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.', true);
      }
    };

    return (
      <form
        onSubmit={handleSaveSettings}
        className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-6 max-w-3xl"
      >
        {infoMsg && (
          <div className="p-3 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs">
            {infoMsg}
          </div>
        )}
        {activeMenu === 'ai-settings' ? (
          <>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Konfigurasi Model Gemini, Bobot Skor &amp; Batas Biaya
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Target biaya awal sekitar Rp100.000/bulan dijaga melalui cache hash, pre-filter lokal, dan hard budget cap.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="ai-model" className="block text-xs text-slate-500 mb-1">
                  Model Gemini (Server Config)
                </label>
                <select
                  id="ai-model"
                  value={aiModel}
                  onChange={(e) => setAiModel(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
                >
                  <option value="gemini-4-hydrogen">gemini-4-hydrogen (Disarankan · Terverifikasi)</option>
                  <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite (Hemat biaya · Terverifikasi)</option>
                </select>
                <p className="mt-1 text-[11px] text-slate-400">
                  Default mengikuti env server <span className="font-mono">GEMINI_MODEL</span> jika belum diubah di dashboard.
                </p>
              </div>
              <div>
                <label htmlFor="prompt-ver" className="block text-xs text-slate-500 mb-1">
                  Versi Prompt
                </label>
                <input
                  id="prompt-ver"
                  type="text"
                  value={promptVersion}
                  onChange={(e) => setPromptVersion(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="w-content" className="block text-xs text-slate-500 mb-1">
                  Bobot Isi Komentar (%)
                </label>
                <input
                  id="w-content"
                  type="number"
                  value={wContent}
                  onChange={(e) => setWContent(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="w-location" className="block text-xs text-slate-500 mb-1">
                  Bobot Wilayah (%)
                </label>
                <input
                  id="w-location"
                  type="number"
                  value={wLocation}
                  onChange={(e) => setWLocation(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="w-recency" className="block text-xs text-slate-500 mb-1">
                  Bobot Kedekatan Waktu (%)
                </label>
                <input
                  id="w-recency"
                  type="number"
                  value={wRecency}
                  onChange={(e) => setWRecency(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="green-thresh" className="block text-xs text-slate-500 mb-1">
                  Ambang Skor Hijau (%)
                </label>
                <input
                  id="green-thresh"
                  type="number"
                  min={50}
                  max={95}
                  value={greenThreshold}
                  onChange={(e) => setGreenThreshold(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="daily-cap" className="block text-xs text-slate-500 mb-1">
                  Batas Biaya Harian (Rp)
                </label>
                <input
                  id="daily-cap"
                  type="number"
                  value={dailyCap}
                  onChange={(e) => setDailyCap(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="monthly-cap" className="block text-xs text-slate-500 mb-1">
                  Batas Biaya Bulanan (Rp)
                </label>
                <input
                  id="monthly-cap"
                  type="number"
                  value={monthlyCap}
                  onChange={(e) => setMonthlyCap(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="dedup-policy" className="block text-xs text-slate-500 mb-1">
                  Kebijakan Deduplikasi Prospek
                </label>
                <select
                  id="dedup-policy"
                  value={deduplicationPolicy}
                  onChange={(e) =>
                    setDeduplicationPolicy(
                      e.target.value as 'strict_same_platform' | 'manual_review_required'
                    )
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
                >
                  <option value="strict_same_platform">Ketat Akun Platform Sama (Otomatis)</option>
                  <option value="manual_review_required">Selalu Wajib Tinjauan Manual Admin</option>
                </select>
              </div>
              <div className="flex flex-col justify-center gap-2 pt-2">
                <span className="text-xs text-slate-500">Preferensi Notifikasi Dashboard</span>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={notifyOnGreenLead}
                    onChange={(e) => setNotifyOnGreenLead(e.target.checked)}
                  />
                  <span>Notifikasi otomatis prospek skor hijau (&ge; {greenThreshold}%)</span>
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={notifyOnWorkerOffline}
                    onChange={(e) => setNotifyOnWorkerOffline(e.target.checked)}
                  />
                  <span>Peringatan bila Desktop Agent offline</span>
                </label>
              </div>
            </div>
          </>
        ) : (
          <>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Jadwal &amp; Batas Pemrosesan Siklus
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Aturan jendela default 10 hari hanya berhenti dini bila urutan komentar terbaru platform terverifikasi.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="win-days" className="block text-xs text-slate-500 mb-1">
                  Jendela Usia Komentar (Hari)
                </label>
                <input
                  id="win-days"
                  type="number"
                  min={1}
                  max={90}
                  value={windowDays}
                  onChange={(e) => setWindowDays(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="max-vid" className="block text-xs text-slate-500 mb-1">
                  Maksimal Video per Siklus
                </label>
                <input
                  id="max-vid"
                  type="number"
                  min={1}
                  max={100}
                  value={maxVideos}
                  onChange={(e) => setMaxVideos(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="max-cmt" className="block text-xs text-slate-500 mb-1">
                  Maksimal Komentar per Video
                </label>
                <input
                  id="max-cmt"
                  type="number"
                  min={5}
                  max={500}
                  value={maxComments}
                  onChange={(e) => setMaxComments(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="interval-min" className="block text-xs text-slate-500 mb-1">
                  Interval Jadwal (Menit)
                </label>
                <input
                  id="interval-min"
                  type="number"
                  min={15}
                  max={1440}
                  value={intervalMin}
                  onChange={(e) => setIntervalMin(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] font-mono"
                />
              </div>
              <div>
                <label htmlFor="worker-mode-sel" className="block text-xs text-slate-500 mb-1">
                  Mode Operasi Worker
                </label>
                <select
                  id="worker-mode-sel"
                  value={workerMode}
                  onChange={(e) => setWorkerMode(e.target.value as 'local' | 'vps')}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
                >
                  <option value="local">Lokal (Desktop Agent)</option>
                  <option value="vps">VPS Worker</option>
                </select>
              </div>
            </div>
          </>
        )}

        <button
          type="submit"
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] hover:bg-[#d6b87f]"
        >
          Simpan Pengaturan
        </button>
      </form>
    );
  }

  if (activeMenu === 'users') {
    const handleChangePassword = async (e: FormEvent) => {
      e.preventDefault();
      try {
        await apiRequest('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: currPassword,
            newPassword: nextPassword,
          }),
        });
        setCurrPassword('');
        setNextPassword('');
        notify('Password akun Anda berhasil diperbarui.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal memperbarui password.', true);
      }
    };

    const handleCreateUser = async (e: FormEvent) => {
      e.preventDefault();
      try {
        await apiRequest('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            email: userEmail,
            displayName: userDisplay,
            password: userPassword,
            role: userRole,
          }),
        });
        setUserEmail('');
        setUserDisplay('');
        setUserPassword('');
        notify('Akun baru berhasil dibuat.');
        await onRefresh();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal membuat akun.', true);
      }
    };

    return (
      <div className="space-y-6">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {errorMsg}
          </div>
        )}
        {infoMsg && (
          <div className="p-3 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs">
            {infoMsg}
          </div>
        )}

        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-1">
            Ubah Password Akun Saya ({currentUser.email})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
            Password baru minimal 8 karakter. Perubahan akan tercatat dalam log audit.
          </p>
          <form onSubmit={handleChangePassword} className="grid grid-cols-1 md:grid-cols-3 gap-3 max-w-3xl">
            <input
              type="password"
              required
              aria-label="Password saat ini"
              value={currPassword}
              onChange={(e) => setCurrPassword(e.target.value)}
              placeholder="Password saat ini"
              className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
            />
            <input
              type="password"
              required
              minLength={8}
              aria-label="Password baru"
              value={nextPassword}
              onChange={(e) => setNextPassword(e.target.value)}
              placeholder="Password baru min 8 karakter"
              className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
            />
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F172A] dark:bg-[#C9A96E] text-white dark:text-[#0B1120]"
            >
              Simpan Password Baru
            </button>
          </form>
        </section>

        {currentUser.role !== 'super_admin' ? (
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
            <ShieldAlert className="w-5 h-5 text-[#C9A96E]" />
            <span>Hanya Super Admin yang dapat menambah atau menonaktifkan pengguna lain.</span>
          </div>
        ) : (
          <>
            <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-4">
                Tambah Pengguna (RBAC)
              </h2>
              <form onSubmit={handleCreateUser} className="grid grid-cols-1 md:grid-cols-5 gap-3">
                <input
                  type="email"
                  required
                  aria-label="Email pengguna baru"
                  value={userEmail}
                  onChange={(e) => setUserEmail(e.target.value)}
                  placeholder="operator@perusahaan.id"
                  className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
                />
                <input
                  type="text"
                  required
                  aria-label="Nama pengguna baru"
                  value={userDisplay}
                  onChange={(e) => setUserDisplay(e.target.value)}
                  placeholder="Nama Operator"
                  className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
                />
                <input
                  type="password"
                  required
                  minLength={8}
                  aria-label="Password pengguna baru"
                  value={userPassword}
                  onChange={(e) => setUserPassword(e.target.value)}
                  placeholder="Password min 8 karakter"
                  className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120]"
                />
                <select
                  aria-label="Role pengguna baru"
                  value={userRole}
                  onChange={(e) => setUserRole(e.target.value as UserRole)}
                  className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
                >
                  <option value="operator">Operator</option>
                  <option value="viewer">Viewer</option>
                  <option value="super_admin">Super Admin</option>
                </select>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120]"
                >
                  Buat Akun
                </button>
              </form>
            </section>

            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {users.map((u) => (
                  <div key={u.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-slate-900 dark:text-white">{u.displayName}</div>
                      <div className="text-xs text-slate-500">
                        {u.email} · Role: <span className="font-mono">{u.role}</span> · Status:{' '}
                        <span className="font-mono">{u.status}</span>
                      </div>
                    </div>
                    {u.id !== currentUser.id && (
                      <div className="flex items-center gap-3">
                        <select
                          aria-label={`Ubah role ${u.email}`}
                          value={u.role}
                          onChange={async (e) => {
                            try {
                              await apiRequest(`/api/users/${u.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ role: e.target.value }),
                              });
                              notify(`Role ${u.email} diperbarui.`);
                              await onRefresh();
                            } catch (err) {
                              notify(err instanceof Error ? err.message : 'Gagal mengubah role pengguna.', true);
                            }
                          }}
                          className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
                        >
                          <option value="operator">operator</option>
                          <option value="viewer">viewer</option>
                          <option value="super_admin">super_admin</option>
                        </select>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/users/${u.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({
                                  status: u.status === 'active' ? 'disabled' : 'active',
                                }),
                              });
                              await onRefresh();
                            } catch (err) {
                              notify(err instanceof Error ? err.message : 'Gagal mengubah status pengguna.', true);
                            }
                          }}
                          className="text-xs font-medium underline text-slate-700 dark:text-slate-300"
                        >
                          {u.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    );
  }

  // activeMenu === 'logs'
  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
      <div className="p-5 border-b border-slate-200 dark:border-slate-800">
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
          Log Audit &amp; Aktivitas Sistem ({auditLogs.length})
        </h2>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 bg-slate-50 dark:bg-[#0B1120]">
              <th className="py-2.5 px-4 font-medium">Waktu (WIB)</th>
              <th className="py-2.5 px-4 font-medium">Aktor</th>
              <th className="py-2.5 px-4 font-medium">Aksi</th>
              <th className="py-2.5 px-4 font-medium">Entitas</th>
              <th className="py-2.5 px-4 font-medium">Detail</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {auditLogs.map((log) => (
              <tr key={log.id}>
                <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-slate-500 whitespace-nowrap">
                  {formatJakartaDateTime(log.createdAt)}
                </td>
                <td className="py-2.5 px-4 text-xs text-slate-700 dark:text-slate-300">
                  {log.userEmail || 'system'}
                </td>
                <td className="py-2.5 px-4 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                  {log.action}
                </td>
                <td className="py-2.5 px-4 font-mono text-xs text-slate-500">{log.entityType}</td>
                <td className="py-2.5 px-4 font-mono text-xs text-slate-500 max-w-md truncate">
                  {JSON.stringify(log.metadata)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

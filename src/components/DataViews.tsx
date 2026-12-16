import { useMemo, useState, type FormEvent } from 'react';
import {
  Download,
  ExternalLink,
  Search,
  Play,
  Pause,
  RotateCcw,
  Square,
  Sparkles,
  CheckCircle2,
} from 'lucide-react';
import { apiRequest, downloadExportFile } from '../lib/api';
import { formatJakartaDateTime, formatLifecycleStatusLabel } from '../shared/scoring';
import type {
  CommentAnalysisResult,
  CommentRecord,
  ContentRecord,
  DashboardSummary,
  LeadLifecycleStatus,
  LeadProfileRecord,
  NotificationRecord,
  WorkerRecord,
} from '../shared/types';
import { ScoreDisplay } from './ScoreBadge';

interface DataViewsProps {
  activeMenu: 'dashboard' | 'leads' | 'comments' | 'videos' | 'analytics';
  summary: DashboardSummary;
  leads: LeadProfileRecord[];
  comments: CommentRecord[];
  contents: ContentRecord[];
  workers: WorkerRecord[];
  notifications: NotificationRecord[];
  greenThreshold: number;
  onSelectLead: (lead: LeadProfileRecord) => void;
  onBotControl: (action: 'START' | 'PAUSE' | 'RESUME' | 'STOP' | 'EMERGENCY_STOP') => Promise<void>;
  onRefresh: () => Promise<void>;
  onMarkNotificationRead: (id: string) => Promise<void>;
}

export function DataViews({
  activeMenu,
  summary,
  leads,
  comments,
  contents,
  workers,
  notifications,
  greenThreshold,
  onSelectLead,
  onBotControl,
  onRefresh,
  onMarkNotificationRead,
}: DataViewsProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [onlyGreen, setOnlyGreen] = useState(false);
  const [sortBy, setSortBy] = useState<'score' | 'recent'>('score');
  const [page, setPage] = useState(1);
  const pageSize = 8;

  // Sandbox uji analisis komentar AI
  const [testComment, setTestComment] = useState(
    'Min, rumah subsidi daerah Sungai Kakap DP berapa ya? Masih ada unit?'
  );
  const [testDate, setTestDate] = useState(() => new Date().toISOString().slice(0, 16));
  const [saveSandbox, setSaveSandbox] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [sandboxResult, setSandboxResult] = useState<{
    analysis: CommentAnalysisResult;
    usedGemini: boolean;
    estimatedCostIdr: number;
  } | null>(null);

  // Inspeksi URL publik di Data Video
  const [inspectPlatform, setInspectPlatform] = useState('youtube');
  const [inspectUrl, setInspectUrl] = useState('');
  const [fetchCommentsOnInspect, setFetchCommentsOnInspect] = useState(true);
  const [inspecting, setInspecting] = useState(false);
  const [inspectMessage, setInspectMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [sandboxError, setSandboxError] = useState<string | null>(null);

  const filteredLeads = useMemo(() => {
    return leads
      .filter((l) => {
        if (platformFilter !== 'all' && l.platformCode !== platformFilter) return false;
        if (statusFilter !== 'all' && l.lifecycleStatus !== statusFilter) return false;
        if (onlyGreen && !l.isGreenThreshold) return false;
        if (searchTerm.trim()) {
          const q = searchTerm.toLowerCase();
          return (
            l.displayLabel.toLowerCase().includes(q) ||
            l.latestCommentText.toLowerCase().includes(q) ||
            (l.explicitRegion || '').toLowerCase().includes(q) ||
            l.latestContentTitle.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'recent') {
          return (
            new Date(b.latestCommentAt || b.lastSeenAt).getTime() -
            new Date(a.latestCommentAt || a.lastSeenAt).getTime()
          );
        }
        return (b.latestScore ?? -1) - (a.latestScore ?? -1);
      });
  }, [leads, platformFilter, statusFilter, onlyGreen, searchTerm, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredLeads.length / pageSize));
  const pagedLeads = filteredLeads.slice((page - 1) * pageSize, page * pageSize);

  const handleAnalyzeSandbox = async (e: FormEvent) => {
    e.preventDefault();
    setAnalyzing(true);
    setSandboxError(null);
    try {
      const res = await apiRequest<{
        analysis: CommentAnalysisResult;
        usedGemini: boolean;
        estimatedCostIdr: number;
      }>('/api/ai/analyze-comment', {
        method: 'POST',
        body: JSON.stringify({
          text: testComment,
          publishedAt: testDate ? new Date(testDate).toISOString() : null,
          saveAsDemoLead: saveSandbox,
        }),
      });
      setSandboxResult(res);
      if (saveSandbox) await onRefresh();
    } catch (err) {
      setSandboxError(err instanceof Error ? err.message : 'Gagal menganalisis komentar.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleInspectUrl = async (e: FormEvent) => {
    e.preventDefault();
    setInspecting(true);
    setInspectMessage(null);
    try {
      const res = await apiRequest<{
        status: string;
        reason: string;
        commentsImported: number;
      }>(`/api/platforms/${inspectPlatform}/inspect-url`, {
        method: 'POST',
        body: JSON.stringify({ url: inspectUrl, fetchComments: fetchCommentsOnInspect }),
      });
      setInspectMessage(
        `Status: ${res.status} — ${res.reason} (${res.commentsImported} komentar diproses)`
      );
      await onRefresh();
    } catch (err) {
      setInspectMessage(err instanceof Error ? err.message : 'Gagal memeriksa URL.');
    } finally {
      setInspecting(false);
    }
  };

  const handleExport = async (format: 'csv' | 'xlsx', greenOnly = false) => {
    setExportError(null);
    try {
      await downloadExportFile(format, greenOnly ? greenThreshold : undefined);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Ekspor gagal');
    }
  };

  if (activeMenu === 'dashboard') {
    const budgetPercent = Math.min(
      100,
      Math.round((summary.estimatedSpendIdr / Math.max(1, summary.monthlyBudgetCapIdr)) * 100)
    );
    return (
      <div className="space-y-6">
        {summary.storageMode === 'neon_postgres' ? (
          <div
            data-testid="storage-mode-banner"
            className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-sm text-slate-800 dark:text-slate-100 flex flex-wrap items-center justify-between gap-3"
          >
            <div>
              <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                Neon PostgreSQL Aktif · Data Aktual
              </span>
              {summary.storageTarget && (
                <span className="ml-2 font-mono text-xs text-slate-600 dark:text-slate-300">
                  ({summary.storageTarget})
                </span>
              )}
              <span className="ml-2 text-xs text-slate-600 dark:text-slate-300">
                Seluruh hasil capture &amp; prospek persisten tanpa fallback ke demo.
              </span>
            </div>
            <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
              Gemini: {summary.geminiConfigured ? 'Siap' : 'Fallback Aturan'} · YouTube API:{' '}
              {summary.youtubeApiConfigured ? 'Siap' : 'oEmbed / Manual'}
            </span>
          </div>
        ) : (
          <div
            data-testid="storage-mode-banner"
            className="p-4 rounded-xl border border-[#C9A96E]/50 bg-[#C9A96E]/10 text-sm text-slate-800 dark:text-slate-100 flex flex-wrap items-center justify-between gap-3"
          >
            <div>
              <span className="font-semibold text-[#9A7B3E] dark:text-[#C9A96E]">
                Mode Penyimpanan DEMO Lokal:
              </span>{' '}
              <code>DATABASE_URL</code> Neon PostgreSQL belum dikonfigurasi. Data awal diberi label{' '}
              <strong>DEMO</strong> agar Anda dapat menguji seluruh alur tanpa menyaru sebagai data aktual.
            </div>
            <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
              Gemini: {summary.geminiConfigured ? 'Siap' : 'Fallback Aturan'} · YouTube API:{' '}
              {summary.youtubeApiConfigured ? 'Siap' : 'oEmbed / Manual'}
            </span>
          </div>
        )}

        {/* Kontrol Bot Cepat & Budget */}
        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onBotControl('START')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] hover:bg-[#d6b87f] whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Start</span>
            </button>
            <button
              type="button"
              onClick={() => onBotControl('PAUSE')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Pause className="w-3.5 h-3.5" />
              <span>Pause</span>
            </button>
            <button
              type="button"
              onClick={() => onBotControl('RESUME')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Resume</span>
            </button>
            <button
              type="button"
              onClick={() => onBotControl('STOP')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5" />
              <span>Stop</span>
            </button>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <div>
              <span className="text-slate-500 dark:text-slate-400">Estimasi Biaya AI: </span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                Rp {summary.estimatedSpendIdr.toLocaleString('id-ID')} / Rp{' '}
                {summary.monthlyBudgetCapIdr.toLocaleString('id-ID')}
              </span>
            </div>
            <div className="w-28 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-[#C9A96E]"
                style={{ width: `${budgetPercent}%` }}
              />
            </div>
          </div>
        </section>

        {/* Kartu Ringkasan Aktual */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <div className="text-xs text-slate-500 dark:text-slate-400">Total Profil Prospek</div>
            <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-white">
              {summary.totalLeads}
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Tergrup per akun publik
            </div>
          </div>

          <div className="p-5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-white dark:bg-[#0F172A]">
            <div className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">
              Prospek Skor &ge; {greenThreshold}%
            </div>
            <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-emerald-700 dark:text-emerald-300">
              {summary.greenLeads}
            </div>
            <div className="mt-1 text-xs text-emerald-700/80 dark:text-emerald-400">
              Memenuhi ambang hijau
            </div>
          </div>

          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <div className="text-xs text-slate-500 dark:text-slate-400">Komentar Dianalisis</div>
            <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-white">
              {summary.analyzedComments}
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Cache hit {summary.cacheHitRatePercent}% · Video relevan {summary.relevantVideos}
            </div>
          </div>

          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <div className="text-xs text-slate-500 dark:text-slate-400">Worker & Antrean</div>
            <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-white">
              {summary.onlineWorkers} Online
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Antrean {summary.queuedTasks} · Gagal/Putus {summary.failedTasks}
            </div>
          </div>
        </section>

        {/* Notifikasi & Distribusi Intent */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-3">
              Notifikasi Prospek & Sistem
            </h2>
            {notifications.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Belum ada notifikasi baru.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {notifications.slice(0, 5).map((n) => (
                  <div key={n.id} className="py-3 flex items-start justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {n.title}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{n.body}</p>
                      <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-1">
                        {formatJakartaDateTime(n.createdAt)}
                      </div>
                    </div>
                    {n.status === 'unread' && (
                      <button
                        type="button"
                        onClick={() => onMarkNotificationRead(n.id)}
                        className="text-xs text-[#9A7B3E] dark:text-[#C9A96E] hover:underline whitespace-nowrap shrink-0"
                      >
                        Tandai dibaca
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-3">
              Distribusi Intent Komentar
            </h2>
            <div className="space-y-3">
              {summary.intentBreakdown.map((item) => (
                <div key={item.intent}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {item.intent}
                    </span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {item.count} ({item.percentage}%)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-[#0F172A] dark:bg-[#C9A96E]"
                      style={{ width: `${item.percentage}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Grafik Perkembangan Prospek 7 Hari & Distribusi Platform / Worker */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Perkembangan Prospek &amp; Komentar (7 Hari WIB)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Perbandingan volume komentar dianalisis dan prospek hijau (&ge; {greenThreshold}%) harian.
                </p>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#C9A96E] inline-block" />
                  Komentar
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" />
                  Prospek Hijau
                </span>
              </div>
            </div>
            {(() => {
              const trend = summary.dailyTrend ?? [];
              const maxVal = Math.max(1, ...trend.map((d) => Math.max(d.comments, d.leads, d.greenLeads)));
              return (
                <div className="grid grid-cols-7 gap-2 items-end h-40 pt-4 border-t border-slate-100 dark:border-slate-800">
                  {trend.map((d) => {
                    const commentPct = Math.round((d.comments / maxVal) * 100);
                    const greenPct = Math.round((d.greenLeads / maxVal) * 100);
                    const shortLabel = d.date.slice(5);
                    return (
                      <div key={d.date} className="flex flex-col items-center gap-1.5 h-full justify-end">
                        <div className="w-full flex items-end justify-center gap-1 flex-1">
                          <div
                            title={`${d.date}: ${d.comments} komentar`}
                            className="w-3 sm:w-4 rounded-t bg-[#C9A96E]/80 transition-all"
                            style={{ height: `${Math.max(4, commentPct)}%` }}
                          />
                          <div
                            title={`${d.date}: ${d.greenLeads} prospek hijau`}
                            className="w-3 sm:w-4 rounded-t bg-emerald-600 transition-all"
                            style={{ height: `${d.greenLeads > 0 ? Math.max(8, greenPct) : 2}%` }}
                          />
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {shortLabel}
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {d.comments}/{d.greenLeads}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          <div className="lg:col-span-5 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-2">
                Distribusi Platform &amp; Status Desktop Agent
              </h2>
              <div className="space-y-2">
                {summary.platformBreakdown.map((p) => (
                  <div
                    key={p.platformCode}
                    className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-0"
                  >
                    <span className="font-medium text-slate-800 dark:text-slate-200">{p.displayName}</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {p.leads} prospek · <strong className="text-emerald-700 dark:text-emerald-300">{p.greenLeads} hijau</strong>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 mb-2">
                Desktop Agent &amp; Aktivitas Terbaru
              </div>
              {workers.length === 0 && (summary.recentEvents?.length ?? 0) === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Belum ada Desktop Agent terhubung. Gunakan menu Browser &amp; Worker untuk pairing perangkat Windows.
                </p>
              ) : (
                <div className="space-y-1.5 text-xs">
                  {workers.slice(0, 2).map((w) => (
                    <div key={w.id} className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                      <span className="truncate font-medium">{w.deviceName} ({w.mode})</span>
                      <span className="font-mono text-[11px]">{w.status}</span>
                    </div>
                  ))}
                  {(summary.recentEvents ?? []).slice(0, 3).map((ev) => (
                    <div key={ev.id} className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      <span className="font-mono text-slate-700 dark:text-slate-300">[{ev.eventType}]</span>{' '}
                      {ev.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Tabel Ringkas Prospek Prioritas */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Prospek Prioritas Terbaru
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Hanya skor &ge; {greenThreshold}% yang ditandai hijau. Klik baris untuk meninjau bukti komentar.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleExport('csv')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekspor CSV</span>
              </button>
              <button
                type="button"
                onClick={() => handleExport('xlsx')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekspor XLSX</span>
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-[#0B1120]">
                  <th className="py-2.5 px-4 font-medium">Akun Publik</th>
                  <th className="py-2.5 px-4 font-medium">Komentar Terakhir</th>
                  <th className="py-2.5 px-4 font-medium">Wilayah</th>
                  <th className="py-2.5 px-4 font-medium">Skor &amp; Ambang</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {leads.slice(0, 6).map((lead) => (
                  <tr
                    key={lead.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {lead.displayLabel}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {lead.platformName} · {lead.commentCount} komentar
                      </div>
                    </td>
                    <td className="py-3 px-4 max-w-md">
                      <div className="text-slate-800 dark:text-slate-200 line-clamp-2">
                        {lead.latestCommentText}
                      </div>
                      <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                        {formatJakartaDateTime(lead.latestCommentAt)}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 dark:text-slate-300">
                      {lead.explicitRegion || 'Unknown'}
                    </td>
                    <td className="py-3 px-4">
                      <ScoreDisplay
                        score={lead.latestScore}
                        label={lead.scoreLabel}
                        threshold={greenThreshold}
                      />
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-slate-700 dark:text-slate-300">
                      {formatLifecycleStatusLabel(lead.lifecycleStatus)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onSelectLead(lead)}
                        className="text-xs font-semibold text-[#9A7B3E] dark:text-[#C9A96E] hover:underline whitespace-nowrap"
                      >
                        Detail
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  if (activeMenu === 'leads') {
    const statuses: Array<'all' | LeadLifecycleStatus> = [
      'all',
      'Baru',
      'Ditinjau',
      'Dihubungi Manual',
      'Potensial',
      'Tertarik',
      'Tidak Tertarik',
      'Konversi',
    ];
    return (
      <div className="space-y-4">
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="search"
                aria-label="Cari prospek"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari nama akun, komentar, wilayah..."
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
              />
            </div>

            <select
              aria-label="Filter platform"
              value={platformFilter}
              onChange={(e) => {
                setPlatformFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
            >
              <option value="all">Semua Platform</option>
              <option value="youtube">YouTube</option>
              <option value="tiktok">TikTok</option>
              <option value="instagram">Instagram</option>
              <option value="facebook">Facebook</option>
            </select>

            <select
              aria-label="Filter status tindak lanjut"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
            >
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {s === 'all' ? 'Semua Status' : formatLifecycleStatusLabel(s)}
                </option>
              ))}
            </select>

            <select
              aria-label="Urutkan prospek"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'score' | 'recent')}
              className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
            >
              <option value="score">Skor Tertinggi</option>
              <option value="recent">Komentar Terbaru</option>
            </select>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 px-2">
              <input
                type="checkbox"
                checked={onlyGreen}
                onChange={(e) => {
                  setOnlyGreen(e.target.checked);
                  setPage(1);
                }}
              />
              <span>Hanya Skor &ge; {greenThreshold}%</span>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-[#0F172A] dark:bg-[#C9A96E] text-white dark:text-[#0B1120] hover:opacity-90 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>XLSX</span>
            </button>
          </div>
        </div>

        {exportError && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {exportError}
          </div>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-[#0B1120]">
                  <th className="py-3 px-4 font-medium">Akun &amp; Platform</th>
                  <th className="py-3 px-4 font-medium">Komentar &amp; Sumber</th>
                  <th className="py-3 px-4 font-medium">Wilayah</th>
                  <th className="py-3 px-4 font-medium">Skor &amp; Confidence</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {pagedLeads.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-sm text-slate-500">
                      Tidak ada prospek yang cocok dengan filter saat ini.
                    </td>
                  </tr>
                ) : (
                  pagedLeads.map((l) => (
                    <tr
                      key={l.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {l.displayLabel}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {l.platformName} · {l.commentCount} komentar ·{' '}
                          {l.isDemo ? 'DEMO' : 'Aktual'}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-md">
                        <div className="text-slate-800 dark:text-slate-200 line-clamp-2">
                          {l.latestCommentText}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          <span className="font-mono tabular-nums">
                            {formatJakartaDateTime(l.latestCommentAt)}
                          </span>{' '}
                          · {l.latestContentTitle}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 dark:text-slate-300">
                        {l.explicitRegion || 'Unknown'}
                      </td>
                      <td className="py-3 px-4">
                        <ScoreDisplay
                          score={l.latestScore}
                          label={l.scoreLabel}
                          threshold={greenThreshold}
                        />
                        <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-1">
                          Confidence {l.confidence.toFixed(2)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-700 dark:text-slate-300">
                        {formatLifecycleStatusLabel(l.lifecycleStatus)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onSelectLead(l)}
                          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          Kelola
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono tabular-nums">
              Menampilkan {pagedLeads.length} dari {filteredLeads.length} prospek
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
              >
                Sebelumnya
              </button>
              <span className="font-mono tabular-nums">
                Hal {page}/{totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 disabled:opacity-40"
              >
                Berikutnya
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (activeMenu === 'comments') {
    return (
      <div className="space-y-6">
        {/* Sandbox Uji AI Komentar */}
        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#9A7B3E] dark:text-[#C9A96E] mb-1">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Uji Analisis AI &amp; Aturan Skor 40 / 35 / 25</span>
          </div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Simulasi Penilaian Komentar Publik
          </h2>
          {sandboxError && (
            <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {sandboxError}
            </div>
          )}
          <form onSubmit={handleAnalyzeSandbox} className="mt-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6">
              <label
                htmlFor="sandbox-comment"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Teks Komentar
              </label>
              <input
                id="sandbox-comment"
                type="text"
                required
                value={testComment}
                onChange={(e) => setTestComment(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="lg:col-span-3">
              <label
                htmlFor="sandbox-date"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Timestamp Komentar
              </label>
              <input
                id="sandbox-date"
                type="datetime-local"
                value={testDate}
                onChange={(e) => setTestDate(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
            <div className="lg:col-span-3 flex flex-col justify-end gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={saveSandbox}
                  onChange={(e) => setSaveSandbox(e.target.checked)}
                />
                <span>Simpan sebagai data DEMO</span>
              </label>
              <button
                type="submit"
                disabled={analyzing}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] hover:bg-[#d6b87f] disabled:opacity-60 whitespace-nowrap"
              >
                {analyzing ? 'Menganalisis...' : 'Analisis Komentar'}
              </button>
            </div>
          </form>

          {sandboxResult && (
            <div className="mt-4 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <ScoreDisplay
                  score={sandboxResult.analysis.totalScore}
                  label={sandboxResult.analysis.scoreLabel}
                  threshold={greenThreshold}
                />
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Intent: <strong>{sandboxResult.analysis.intentCategory}</strong> · Alasan:{' '}
                  {sandboxResult.analysis.reason}
                </p>
                {sandboxResult.analysis.locationEvidence && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Bukti wilayah: {sandboxResult.analysis.locationEvidence}
                  </p>
                )}
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 text-right">
                <div>
                  Isi {sandboxResult.analysis.contentScore ?? 'N/A'} · Wilayah{' '}
                  {sandboxResult.analysis.locationScore ?? 'N/A'} · Waktu{' '}
                  {sandboxResult.analysis.recencyScore ?? 'N/A'}
                </div>
                <div>
                  Model: {sandboxResult.analysis.modelVersion}{' '}
                  {sandboxResult.analysis.cached ? '(Cache Hit)' : ''}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Tabel Komentar Mentah */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Daftar Komentar &amp; Status Pengambilan ({comments.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-[#0B1120]">
                  <th className="py-2.5 px-4 font-medium">Akun</th>
                  <th className="py-2.5 px-4 font-medium">Isi Komentar</th>
                  <th className="py-2.5 px-4 font-medium">Waktu (WIB)</th>
                  <th className="py-2.5 px-4 font-medium">Capture</th>
                  <th className="py-2.5 px-4 font-medium">Skor AI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {comments.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {c.accountDisplayName || 'Akun Tanpa Nama'}
                      </div>
                      <div className="text-xs text-slate-500">{c.platformCode}</div>
                    </td>
                    <td className="py-3 px-4 max-w-md">
                      <div className="text-slate-800 dark:text-slate-200">{c.text}</div>
                      <div className="text-xs text-slate-400 mt-0.5 truncate">{c.contentTitle}</div>
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-500">
                      <div>{formatJakartaDateTime(c.publishedAt)}</div>
                      <div>{c.timestampStatus}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {c.captureStatus}
                    </td>
                    <td className="py-3 px-4">
                      {c.analysis ? (
                        <ScoreDisplay
                          score={c.analysis.totalScore}
                          label={c.analysis.scoreLabel}
                          threshold={greenThreshold}
                        />
                      ) : (
                        <span className="text-xs text-slate-400">Belum dianalisis</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  if (activeMenu === 'videos') {
    return (
      <div className="space-y-6">
        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Inspeksi Tautan Konten Publik (Jalur Resmi &amp; Patuh)
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Masukkan URL video publik YouTube untuk memverifikasi metadata melalui API/oEmbed resmi.
            Platform dengan status UNAVAILABLE akan ditolak aman tanpa bypass.
          </p>
          <form onSubmit={handleInspectUrl} className="mt-4 flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor="inspect-platform"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Platform
              </label>
              <select
                id="inspect-platform"
                value={inspectPlatform}
                onChange={(e) => setInspectPlatform(e.target.value)}
                className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
              >
                <option value="youtube">YouTube (Tervalidasi)</option>
                <option value="tiktok">TikTok (Manual Only)</option>
                <option value="instagram">Instagram (Unavailable)</option>
                <option value="facebook">Facebook (Unavailable)</option>
              </select>
            </div>
            <div className="flex-1 min-w-[260px]">
              <label
                htmlFor="inspect-url-input"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                URL Video Publik
              </label>
              <input
                id="inspect-url-input"
                type="url"
                required
                value={inspectUrl}
                onChange={(e) => setInspectUrl(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
              />
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 pb-2">
              <input
                type="checkbox"
                checked={fetchCommentsOnInspect}
                onChange={(e) => setFetchCommentsOnInspect(e.target.checked)}
              />
              <span>Ambil &amp; skor komentar (bila API tersedia)</span>
            </label>
            <button
              type="submit"
              disabled={inspecting}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#0F172A] dark:bg-[#C9A96E] text-white dark:text-[#0B1120] whitespace-nowrap"
            >
              {inspecting ? 'Memeriksa...' : 'Periksa Tautan'}
            </button>
          </form>
          {inspectMessage && (
            <div className="mt-3 p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] text-xs text-slate-700 dark:text-slate-200">
              {inspectMessage}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Konten / Video Ditemukan ({contents.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-[#0B1120]">
                  <th className="py-2.5 px-4 font-medium">Platform</th>
                  <th className="py-2.5 px-4 font-medium">Judul &amp; Tautan</th>
                  <th className="py-2.5 px-4 font-medium">Status Relevansi</th>
                  <th className="py-2.5 px-4 font-medium">Alasan</th>
                  <th className="py-2.5 px-4 font-medium">Terakhir Dilihat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {contents.map((v) => (
                  <tr key={v.id}>
                    <td className="py-3 px-4 text-xs font-medium text-slate-700 dark:text-slate-300">
                      {v.platformName}
                    </td>
                    <td className="py-3 px-4 max-w-md">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{v.title}</div>
                      {/^https?:\/\//i.test(v.url) && (
                        <a
                          href={v.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-[#9A7B3E] dark:text-[#C9A96E] hover:underline mt-0.5"
                        >
                          <span>{v.externalId}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-slate-700 dark:text-slate-300">
                      {v.relevanceStatus}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400 max-w-sm">
                      {v.relevanceReason}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-500">
                      {formatJakartaDateTime(v.lastSeenAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  // activeMenu === 'analytics'
  return (
    <div className="space-y-6">
      <section className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Pusat Analitik &amp; Ekspor Laporan Prospek
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Unduh seluruh prospek atau khusus prospek potensial (skor &ge; {greenThreshold}%) dalam format CSV aman atau Microsoft Excel (.xlsx).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleExport('csv', true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 whitespace-nowrap"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>CSV Skor &ge; {greenThreshold}%</span>
          </button>
          <button
            type="button"
            onClick={() => handleExport('xlsx', true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] hover:bg-[#d6b87f] whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>XLSX Skor &ge; {greenThreshold}%</span>
          </button>
          <button
            type="button"
            onClick={() => handleExport('xlsx')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Semua Prospek XLSX</span>
          </button>
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-4">
            Performa per Platform
          </h3>
          <div className="space-y-4">
            {summary.platformBreakdown.map((p) => (
              <div
                key={p.platformCode}
                className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-slate-800 last:border-0"
              >
                <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {p.displayName}
                </span>
                <div className="font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400">
                  {p.leads} total ·{' '}
                  <span className="text-emerald-700 dark:text-emerald-300 font-semibold">
                    {p.greenLeads} hijau (&ge;{greenThreshold}%)
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-4">
            Efisiensi Biaya AI &amp; Target Rp100.000/Bln
          </h3>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500 dark:text-slate-400">Estimasi Terpakai</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                Rp {summary.estimatedSpendIdr.toLocaleString('id-ID')}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500 dark:text-slate-400">Batas Maksimum Bulanan</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                Rp {summary.monthlyBudgetCapIdr.toLocaleString('id-ID')}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500 dark:text-slate-400">Rasio Cache Hit</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                {summary.cacheHitRatePercent}%
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

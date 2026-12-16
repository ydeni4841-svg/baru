import { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Monitor,
  Users,
  MessageSquare,
  Video,
  Key,
  MapPin,
  Globe,
  Cpu,
  CalendarClock,
  BarChart3,
  Shield,
  ScrollText,
  AlertOctagon,
  Sun,
  Moon,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken } from './lib/api';
import { AuthScreen } from './components/AuthScreen';
import { DataViews } from './components/DataViews';
import { LeadDetailDrawer } from './components/LeadDetailDrawer';
import { OperationsViews } from './components/OperationsViews';
import type {
  AuditLogRecord,
  AuthUser,
  BotSettingsConfig,
  BotTaskRecord,
  CommentRecord,
  ContentRecord,
  DashboardSummary,
  KeywordRecord,
  KeywordSuggestionRecord,
  LeadProfileRecord,
  ManualCaptureSessionRecord,
  NotificationRecord,
  PlatformIntegrationOverview,
  PlatformRecord,
  PlatformSyncRunRecord,
  PlatformWebhookEventRecord,
  TargetLocationRecord,
  TaskEventRecord,
  WorkerRecord,
} from './shared/types';

type MenuKey =
  | 'dashboard'
  | 'workers'
  | 'leads'
  | 'comments'
  | 'videos'
  | 'keywords'
  | 'locations'
  | 'platforms'
  | 'ai-settings'
  | 'schedule'
  | 'analytics'
  | 'users'
  | 'logs';

const NAV_ITEMS: Array<{ key: MenuKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'workers', label: 'Browser & Worker', icon: Monitor },
  { key: 'leads', label: 'Data Prospek', icon: Users },
  { key: 'comments', label: 'Data Komentar', icon: MessageSquare },
  { key: 'videos', label: 'Data Video', icon: Video },
  { key: 'keywords', label: 'Kata Kunci', icon: Key },
  { key: 'locations', label: 'Wilayah Target', icon: MapPin },
  { key: 'platforms', label: 'Integrasi Platform', icon: Globe },
  { key: 'ai-settings', label: 'AI Settings', icon: Cpu },
  { key: 'schedule', label: 'Jadwal & Batas', icon: CalendarClock },
  { key: 'analytics', label: 'Analitik & Ekspor', icon: BarChart3 },
  { key: 'users', label: 'Pengguna & Role', icon: Shield },
  { key: 'logs', label: 'Log Sistem', icon: ScrollText },
];

export default function App() {
  const [authStatus, setAuthStatus] = useState<{
    loaded: boolean;
    bootstrapped: boolean;
    envPasscodeActive: boolean;
    storageMode: 'neon_postgres' | 'demo_memory';
  }>({
    loaded: false,
    bootstrapped: false,
    envPasscodeActive: false,
    storageMode: 'demo_memory',
  });

  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [activeMenu, setActiveMenu] = useState<MenuKey>('dashboard');
  const [darkMode, setDarkMode] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [leads, setLeads] = useState<LeadProfileRecord[]>([]);
  const [comments, setComments] = useState<CommentRecord[]>([]);
  const [contents, setContents] = useState<ContentRecord[]>([]);
  const [keywords, setKeywords] = useState<KeywordRecord[]>([]);
  const [suggestions, setSuggestions] = useState<KeywordSuggestionRecord[]>([]);
  const [locations, setLocations] = useState<TargetLocationRecord[]>([]);
  const [platforms, setPlatforms] = useState<PlatformRecord[]>([]);
  const [integrations, setIntegrations] = useState<PlatformIntegrationOverview[]>([]);
  const [syncRuns, setSyncRuns] = useState<PlatformSyncRunRecord[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<PlatformWebhookEventRecord[]>([]);
  const [manualSessions, setManualSessions] = useState<ManualCaptureSessionRecord[]>([]);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [tasks, setTasks] = useState<BotTaskRecord[]>([]);
  const [taskEvents, setTaskEvents] = useState<TaskEventRecord[]>([]);
  const [settings, setSettings] = useState<BotSettingsConfig | null>(null);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [selectedLead, setSelectedLead] = useState<LeadProfileRecord | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    apiRequest<{
      bootstrapped: boolean;
      envPasscodeActive: boolean;
      storageMode: 'neon_postgres' | 'demo_memory';
    }>('/api/auth/status')
      .then((res) => setAuthStatus({ loaded: true, ...res }))
      .catch(() =>
        setAuthStatus({
          loaded: true,
          bootstrapped: false,
          envPasscodeActive: false,
          storageMode: 'demo_memory',
        })
      );
  }, []);

  const loadAllData = useCallback(async (user: AuthUser) => {
    try {
      const [
        sumRes,
        leadsRes,
        cmtRes,
        cntRes,
        kwRes,
        locRes,
        platRes,
        integRes,
        wrkRes,
        setRes,
        notifRes,
        logRes,
      ] = await Promise.all([
        apiRequest<DashboardSummary>('/api/dashboard/summary'),
        apiRequest<{ leads: LeadProfileRecord[] }>('/api/leads'),
        apiRequest<{ comments: CommentRecord[] }>('/api/comments'),
        apiRequest<{ contents: ContentRecord[] }>('/api/contents'),
        apiRequest<{ keywords: KeywordRecord[]; suggestions: KeywordSuggestionRecord[] }>(
          '/api/keywords'
        ),
        apiRequest<{ locations: TargetLocationRecord[] }>('/api/locations'),
        apiRequest<{ platforms: PlatformRecord[] }>('/api/platforms'),
        apiRequest<{
          integrations: PlatformIntegrationOverview[];
          syncRuns: PlatformSyncRunRecord[];
          webhookEvents: PlatformWebhookEventRecord[];
          manualSessions: ManualCaptureSessionRecord[];
        }>('/api/integrations'),
        apiRequest<{ workers: WorkerRecord[]; tasks: BotTaskRecord[]; taskEvents?: TaskEventRecord[] }>('/api/workers'),
        apiRequest<{ settings: BotSettingsConfig }>('/api/settings'),
        apiRequest<{ notifications: NotificationRecord[] }>('/api/notifications'),
        apiRequest<{ logs: AuditLogRecord[] }>('/api/audit-logs'),
      ]);

      setSummary(sumRes);
      setLeads(leadsRes.leads);
      setComments(cmtRes.comments);
      setContents(cntRes.contents);
      setKeywords(kwRes.keywords);
      setSuggestions(kwRes.suggestions);
      setLocations(locRes.locations);
      setPlatforms(platRes.platforms);
      setIntegrations(integRes.integrations);
      setSyncRuns(integRes.syncRuns);
      setWebhookEvents(integRes.webhookEvents);
      setManualSessions(integRes.manualSessions);
      setWorkers(wrkRes.workers);
      setTasks(wrkRes.tasks);
      setTaskEvents(wrkRes.taskEvents ?? []);
      setSettings(setRes.settings);
      setNotifications(notifRes.notifications);
      setAuditLogs(logRes.logs);

      if (user.role === 'super_admin') {
        const uRes = await apiRequest<{ users: AuthUser[] }>('/api/users');
        setUsers(uRes.users);
      }
      setBannerError(null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Gagal memuat data.');
    }
  }, []);

  const handleAuthSuccess = async (user: AuthUser, token: string) => {
    setAuthToken(token);
    setCurrentUser(user);
    await loadAllData(user);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Abaikan kegagalan jaringan saat logout; tetap bersihkan sesi lokal
    }
    setAuthToken(null);
    setCurrentUser(null);
    setSelectedLead(null);
  };

  const handleBotControl = async (
    action: 'START' | 'PAUSE' | 'RESUME' | 'STOP' | 'EMERGENCY_STOP'
  ) => {
    if (!currentUser) return;
    try {
      await apiRequest('/api/bot/control', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await loadAllData(currentUser);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Gagal mengontrol status bot.');
    }
  };

  if (!authStatus.loaded) {
    return (
      <div className="min-h-screen bg-[#0B1120] text-slate-300 flex items-center justify-center text-sm">
        Memuat Control Plane...
      </div>
    );
  }

  if (!currentUser) {
    return (
      <AuthScreen
        bootstrapped={authStatus.bootstrapped}
        envPasscodeActive={authStatus.envPasscodeActive}
        storageMode={authStatus.storageMode}
        onSuccess={handleAuthSuccess}
      />
    );
  }

  const activeNavLabel = NAV_ITEMS.find((i) => i.key === activeMenu)?.label ?? 'Dashboard';

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#080D1A] text-slate-900 dark:text-slate-100">
      {/* Sidebar Navy */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-[252px] bg-[#0B1120] text-slate-200 border-r border-slate-800 flex flex-col transition-transform lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 border-b border-slate-800 flex items-center justify-between">
          <span className="font-display font-semibold text-sm tracking-tight text-white whitespace-nowrap">
            Lead Hunter
          </span>
          <button
            type="button"
            aria-label="Tutup menu navigasi"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden p-1.5 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1" aria-label="Menu utama">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeMenu === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setActiveMenu(item.key);
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#162036] text-[#C9A96E] border border-[#C9A96E]/30'
                    : 'text-slate-300 hover:bg-slate-800/60 hover:text-white border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs text-slate-400 space-y-2">
          <div className="font-medium text-slate-200 truncate">{currentUser.displayName}</div>
          <div className="font-mono text-[11px] text-slate-400 truncate">
            {currentUser.role} · {currentUser.email}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white pt-1"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Keluar</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb — Status Bot — Emergency Stop & Theme */}
        <header className="h-16 px-4 lg:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Buka menu navigasi"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-700"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm font-display font-semibold text-slate-900 dark:text-white truncate">
              {activeNavLabel}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {summary && (
              <div className="hidden sm:flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 font-mono tabular-nums whitespace-nowrap">
                <span>Bot: {summary.botState}</span>
                <span aria-hidden="true">·</span>
                <span>Worker: {summary.onlineWorkers} online</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Aktifkan mode siang' : 'Aktifkan mode malam'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => handleBotControl('EMERGENCY_STOP')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 whitespace-nowrap shrink-0"
            >
              <AlertOctagon className="w-3.5 h-3.5" />
              <span>Emergency Stop</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1360px] w-full mx-auto">
          {bannerError && (
            <div
              role="alert"
              className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700"
            >
              {bannerError}
            </div>
          )}

          {!summary || !settings ? (
            <div className="p-8 text-sm text-slate-500">Memuat data workspace...</div>
          ) : activeMenu === 'dashboard' ||
            activeMenu === 'leads' ||
            activeMenu === 'comments' ||
            activeMenu === 'videos' ||
            activeMenu === 'analytics' ? (
            <DataViews
              activeMenu={activeMenu}
              summary={summary}
              leads={leads}
              comments={comments}
              contents={contents}
              workers={workers}
              notifications={notifications}
              greenThreshold={settings.greenThreshold}
              onSelectLead={(l) => setSelectedLead(l)}
              onBotControl={handleBotControl}
              onRefresh={() => loadAllData(currentUser)}
              onMarkNotificationRead={async (id) => {
                try {
                  await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
                  await loadAllData(currentUser);
                } catch (err) {
                  setBannerError(err instanceof Error ? err.message : 'Gagal memperbarui notifikasi.');
                }
              }}
            />
          ) : (
            <OperationsViews
              activeMenu={activeMenu}
              currentUser={currentUser}
              workers={workers}
              tasks={tasks}
              taskEvents={taskEvents}
              keywords={keywords}
              suggestions={suggestions}
              locations={locations}
              platforms={platforms}
              integrations={integrations}
              syncRuns={syncRuns}
              webhookEvents={webhookEvents}
              manualSessions={manualSessions}
              settings={settings}
              users={users}
              auditLogs={auditLogs}
              onRefresh={() => loadAllData(currentUser)}
              onBotControl={handleBotControl}
            />
          )}
        </main>
      </div>

      {selectedLead && settings && (
        <LeadDetailDrawer
          lead={selectedLead}
          allLeads={leads}
          comments={comments}
          threshold={settings.greenThreshold}
          cloudinaryConfigured={Boolean(summary?.cloudinaryConfigured)}
          onClose={() => setSelectedLead(null)}
          onUpdated={async () => {
            await loadAllData(currentUser);
            const updatedList = await apiRequest<{ leads: LeadProfileRecord[] }>('/api/leads');
            const refreshed = updatedList.leads.find((l) => l.id === selectedLead.id) ?? null;
            setSelectedLead(refreshed);
          }}
        />
      )}
    </div>
  );
}

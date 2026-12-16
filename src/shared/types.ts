export type UserRole = 'super_admin' | 'operator' | 'viewer';

export type IntentCategory =
  | 'price'
  | 'down_payment'
  | 'location'
  | 'financing'
  | 'availability'
  | 'purchase_intent'
  | 'general'
  | 'spam'
  | 'unknown';

export type LeadLifecycleStatus =
  | 'Baru'
  | 'Ditinjau'
  | 'Dihubungi Manual'
  | 'Potensial'
  | 'Tertarik'
  | 'Tidak Tertarik'
  | 'Konversi';

export type PlatformSupportStatus =
  | 'AVAILABLE'
  | 'MANUAL_SESSION_ONLY'
  | 'UNAVAILABLE'
  | 'NOT_SUPPORTED';

export type BotRunState = 'idle' | 'running' | 'paused' | 'stopped' | 'emergency_stopped';

export type WorkerStatus = 'online' | 'busy' | 'paused' | 'offline' | 'revoked';

export type TaskStatus =
  | 'queued'
  | 'leased'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'stopped';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: 'active' | 'disabled';
}

export interface PlatformRecord {
  id: string;
  code: string;
  displayName: string;
  adapterKey: string;
  enabled: boolean;
  supportStatus: PlatformSupportStatus;
  capability: {
    searchSupported: boolean;
    commentsSupported: boolean;
    newestSortVerified: boolean;
    requiresManualLogin: boolean;
    officialApiAvailable: boolean;
    quotaNote: string;
    reason: string;
  };
}

export interface KeywordRecord {
  id: string;
  phrase: string;
  category: string;
  language: string;
  targetRegion: string;
  platformCode: string;
  priority: number;
  approvalMode: 'manual' | 'approval' | 'auto';
  maxResults: number;
  active: boolean;
  createdAt: string;
}

export interface KeywordSuggestionRecord {
  id: string;
  keywordId: string;
  basePhrase?: string;
  suggestedPhrase: string;
  rationale: string;
  status: 'pending' | 'approved' | 'rejected';
  modelVersion: string;
  createdAt: string;
}

export interface TargetLocationRecord {
  id: string;
  name: string;
  regionCode: string;
  synonyms: string[];
  areaNotes: string;
  active: boolean;
}

export interface ContentRecord {
  id: string;
  platformCode: string;
  platformName: string;
  externalId: string;
  url: string;
  title: string;
  caption: string;
  publishedAt: string | null;
  relevanceStatus: 'pending' | 'relevant' | 'irrelevant' | 'skipped' | 'unavailable';
  relevanceReason: string;
  isDemo: boolean;
  lastSeenAt: string;
}

export interface CommentAnalysisResult {
  intentCategory: IntentCategory;
  contentScore: number | null;
  locationScore: number | null;
  recencyScore: number | null;
  totalScore: number | null;
  isGreenThreshold: boolean;
  scoreLabel: string;
  confidence: number;
  locationEvidence: string;
  reason: string;
  needsHumanReview: boolean;
  modelVersion: string;
  promptVersion: string;
  scoringVersion: string;
  cached?: boolean;
}

export interface CommentRecord {
  id: string;
  platformCode: string;
  externalId: string;
  contentId: string;
  contentTitle: string;
  contentUrl: string;
  socialAccountId: string | null;
  accountDisplayName: string | null;
  accountProfileUrl: string | null;
  leadProfileId: string | null;
  text: string;
  publishedAt: string | null;
  timestampStatus: 'verified' | 'timestamp_unknown';
  capturedAt: string;
  captureStatus: 'complete' | 'partial' | 'restricted' | 'unavailable';
  isDemo: boolean;
  analysis: CommentAnalysisResult | null;
}

export interface LeadProfileRecord {
  id: string;
  displayLabel: string;
  platformCode: string;
  platformName: string;
  profileUrl: string | null;
  lifecycleStatus: LeadLifecycleStatus;
  explicitRegion: string | null;
  adminNotes: string;
  latestCommentText: string;
  latestCommentAt: string | null;
  latestContentTitle: string;
  latestContentUrl: string;
  latestScore: number | null;
  isGreenThreshold: boolean;
  scoreLabel: string;
  confidence: number;
  commentCount: number;
  linkedIdentitiesCount: number;
  isDemo: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface WorkerRecord {
  id: string;
  deviceName: string;
  mode: 'local' | 'vps';
  status: WorkerStatus;
  agentVersion: string;
  browserInfo: string;
  lastHeartbeatAt: string;
  revokedAt: string | null;
}

export interface BotTaskRecord {
  id: string;
  correlationId: string;
  taskType: string;
  platformCode: string;
  payload: Record<string, unknown>;
  checkpoint: Record<string, unknown>;
  status: TaskStatus;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  retryCount: number;
  maxRetries: number;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BotSettingsConfig {
  aiModel: string;
  promptVersion: string;
  scoringWeights: {
    content: number;
    location: number;
    recency: number;
  };
  greenThreshold: number;
  monthlyBudgetCapIdr: number;
  dailyBudgetCapIdr: number;
  estimatedSpendIdr: number;
  totalAiRequests: number;
  cacheHitCount: number;
  commentWindowDays: number;
  maxVideosPerRun: number;
  maxCommentsPerVideo: number;
  scheduleIntervalMinutes: number;
  activeWorkerMode: 'local' | 'vps';
  botState: BotRunState;
  deduplicationPolicy: 'strict_same_platform' | 'manual_review_required';
  notificationPrefs: {
    notifyOnGreenLead: boolean;
    notifyOnWorkerOffline: boolean;
  };
}

export interface TaskEventRecord {
  id: string;
  taskId: string;
  correlationId?: string;
  eventType: string;
  message: string;
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  channel: 'dashboard' | 'email';
  title: string;
  body: string;
  status: 'unread' | 'read';
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  userEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface DashboardSummary {
  storageMode: 'neon_postgres' | 'demo_memory';
  storageTarget?: string;
  neonConfigured: boolean;
  geminiConfigured: boolean;
  youtubeApiConfigured: boolean;
  cloudinaryConfigured: boolean;
  totalLeads: number;
  greenLeads: number;
  analyzedComments: number;
  relevantVideos: number;
  failedTasks: number;
  queuedTasks: number;
  onlineWorkers: number;
  estimatedSpendIdr: number;
  monthlyBudgetCapIdr: number;
  cacheHitRatePercent: number;
  botState: BotRunState;
  activeWorkerMode: 'local' | 'vps';
  intentBreakdown: Array<{ intent: string; count: number; percentage: number }>;
  platformBreakdown: Array<{ platformCode: string; displayName: string; leads: number; greenLeads: number }>;
  dailyTrend: Array<{ date: string; leads: number; greenLeads: number; comments: number }>;
  recentEvents: TaskEventRecord[];
}

export interface EvidenceAssetRecord {
  id: string;
  leadProfileId: string | null;
  commentId: string | null;
  cloudinaryPublicId: string;
  secureUrl: string;
  resourceType: 'image' | 'raw';
  format: string;
  bytes: number;
  caption: string;
  isDemo: boolean;
  isOrphaned?: boolean;
  uploadedByEmail: string | null;
  createdAt: string;
}

export type PlatformCode = 'youtube' | 'facebook' | 'instagram' | 'tiktok';

export type PlatformConnectionStatus =
  | 'NOT_CONNECTED'
  | 'NEEDS_CONFIGURATION'
  | 'PENDING_PERMISSION'
  | 'CONNECTED'
  | 'ERROR'
  | 'DISCONNECTED';

export interface PlatformConnectionRecord {
  id: string;
  platformCode: PlatformCode;
  externalAccountId: string | null;
  accountDisplayName: string | null;
  accountType: string;
  connectionStatus: PlatformConnectionStatus;
  permissions: string[];
  connectedAt: string | null;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  hasEncryptedCredential: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformWebhookEventRecord {
  id: string;
  platformCode: PlatformCode;
  externalEventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  processingStatus: 'received' | 'processed' | 'ignored' | 'failed';
  receivedAt: string;
  processedAt: string | null;
}

export interface PlatformSyncRunRecord {
  id: string;
  platformCode: PlatformCode;
  connectionId: string | null;
  syncMethod: 'official_api' | 'oauth_graph_api' | 'webhook' | 'desktop_agent' | 'manual_capture';
  status: 'running' | 'completed' | 'partial' | 'failed';
  itemsReceived: number;
  itemsSaved: number;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ManualCaptureSessionRecord {
  id: string;
  platformCode: PlatformCode;
  workerId: string | null;
  sourceUrl: string;
  status: 'previewed' | 'approved' | 'completed' | 'blocked' | 'failed';
  commentsCaptured: number;
  notes: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface PlatformIntegrationOverview {
  platform: PlatformRecord;
  connection: PlatformConnectionRecord;
  oauthConfigured: boolean;
  webhookConfigured: boolean;
  requiredEnvVars: string[];
  requiredScopes: string[];
  oauthCallbackUrlHint: string;
  webhookUrlHint: string;
  captureModes: {
    officialApi: boolean;
    oauthApi: boolean;
    webhook: boolean;
    desktopAgent: boolean;
    manualCapture: boolean;
  };
  complianceNote: string;
  lastSyncRun: PlatformSyncRunRecord | null;
}

export interface ManualCapturePreview {
  sessionId: string;
  platformCode: PlatformCode;
  normalizedUrl: string;
  externalId: string;
  title: string;
  caption: string;
  authorHandle: string | null;
  publishedAt: string | null;
  previewMethod: 'official_api' | 'oembed_public' | 'domain_verified_manual';
  complianceNotice: string;
  requiresManualEntry: boolean;
}



-- AI Social Media Lead Hunter - Platform Integrations Migration (004)
-- Mendukung koneksi OAuth resmi, penyimpanan token terenkripsi (AES-256-GCM),
-- webhook events, log sync runs, dan sesi capture manual hybrid untuk 4 platform.
-- Tidak pernah menyimpan password atau session cookie akun media sosial.

CREATE TABLE IF NOT EXISTS platform_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_code TEXT NOT NULL UNIQUE CHECK (platform_code IN ('youtube', 'facebook', 'instagram', 'tiktok')),
  external_account_id TEXT,
  account_display_name TEXT,
  account_type TEXT NOT NULL DEFAULT 'oauth_app',
  connection_status TEXT NOT NULL DEFAULT 'NOT_CONNECTED' CHECK (
    connection_status IN (
      'NOT_CONNECTED',
      'NEEDS_CONFIGURATION',
      'PENDING_PERMISSION',
      'CONNECTED',
      'ERROR',
      'DISCONNECTED'
    )
  ),
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  connected_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  last_verified_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id UUID NOT NULL UNIQUE REFERENCES platform_connections(id) ON DELETE CASCADE,
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT,
  token_expires_at TIMESTAMPTZ,
  encryption_version TEXT NOT NULL DEFAULT 'aes-256-gcm-v1',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_code TEXT NOT NULL CHECK (platform_code IN ('youtube', 'facebook', 'instagram', 'tiktok')),
  external_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processing_status TEXT NOT NULL DEFAULT 'received' CHECK (
    processing_status IN ('received', 'processed', 'ignored', 'failed')
  ),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  UNIQUE (platform_code, external_event_id)
);

CREATE TABLE IF NOT EXISTS platform_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_code TEXT NOT NULL CHECK (platform_code IN ('youtube', 'facebook', 'instagram', 'tiktok')),
  connection_id UUID REFERENCES platform_connections(id) ON DELETE SET NULL,
  sync_method TEXT NOT NULL CHECK (
    sync_method IN ('official_api', 'oauth_graph_api', 'webhook', 'desktop_agent', 'manual_capture')
  ),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'partial', 'failed')),
  items_received INTEGER NOT NULL DEFAULT 0 CHECK (items_received >= 0),
  items_saved INTEGER NOT NULL DEFAULT 0 CHECK (items_saved >= 0),
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS manual_capture_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_code TEXT NOT NULL CHECK (platform_code IN ('youtube', 'facebook', 'instagram', 'tiktok')),
  worker_id UUID REFERENCES workers(id) ON DELETE SET NULL,
  source_url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('previewed', 'approved', 'completed', 'blocked', 'failed')),
  comments_captured INTEGER NOT NULL DEFAULT 0 CHECK (comments_captured >= 0),
  notes TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_platform_connections_status
  ON platform_connections(platform_code, connection_status);

CREATE INDEX IF NOT EXISTS idx_platform_webhook_events_received
  ON platform_webhook_events(platform_code, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_platform_sync_runs_started
  ON platform_sync_runs(platform_code, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_manual_capture_sessions_started
  ON manual_capture_sessions(platform_code, started_at DESC);

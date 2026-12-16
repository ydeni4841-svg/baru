-- AI Social Media Lead Hunter - Initial Neon PostgreSQL Migration (001)
-- Kebijakan Privasi & Keamanan: Tidak menyimpan password atau session cookie platform media sosial.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'operator', 'viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platforms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  adapter_key TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  support_status TEXT NOT NULL CHECK (support_status IN ('AVAILABLE', 'MANUAL_SESSION_ONLY', 'UNAVAILABLE', 'NOT_SUPPORTED')),
  capability_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS keywords (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phrase TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'properti',
  language TEXT NOT NULL DEFAULT 'id',
  target_region TEXT NOT NULL DEFAULT 'Pontianak',
  platform_code TEXT NOT NULL DEFAULT 'youtube',
  priority INTEGER NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 10),
  approval_mode TEXT NOT NULL DEFAULT 'approval' CHECK (approval_mode IN ('manual', 'approval', 'auto')),
  max_results INTEGER NOT NULL DEFAULT 20 CHECK (max_results BETWEEN 1 AND 200),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS keyword_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  keyword_id UUID NOT NULL REFERENCES keywords(id) ON DELETE CASCADE,
  suggested_phrase TEXT NOT NULL,
  rationale TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  model_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS target_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  region_code TEXT NOT NULL,
  synonyms_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  area_notes TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS search_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_id UUID NOT NULL REFERENCES platforms(id) ON DELETE RESTRICT,
  keyword_id UUID REFERENCES keywords(id) ON DELETE SET NULL,
  location_id UUID REFERENCES target_locations(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'partial', 'failed', 'paused', 'stopped')),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS contents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_id UUID NOT NULL REFERENCES platforms(id) ON DELETE RESTRICT,
  search_run_id UUID REFERENCES search_runs(id) ON DELETE SET NULL,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  published_at TIMESTAMPTZ,
  relevance_status TEXT NOT NULL DEFAULT 'pending' CHECK (relevance_status IN ('pending', 'relevant', 'irrelevant', 'skipped', 'unavailable')),
  relevance_reason TEXT NOT NULL DEFAULT '',
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (platform_id, external_id)
);

CREATE TABLE IF NOT EXISTS social_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_id UUID NOT NULL REFERENCES platforms(id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL,
  display_name TEXT,
  profile_url TEXT,
  public_metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (platform_id, external_id)
);

CREATE TABLE IF NOT EXISTS lead_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  display_label TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL DEFAULT 'Baru' CHECK (lifecycle_status IN ('Baru', 'Ditinjau', 'Dihubungi Manual', 'Tertarik', 'Tidak Tertarik', 'Konversi')),
  explicit_region TEXT,
  admin_notes TEXT NOT NULL DEFAULT '',
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lead_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_profile_id UUID NOT NULL REFERENCES lead_profiles(id) ON DELETE CASCADE,
  social_account_id UUID NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  match_method TEXT NOT NULL CHECK (match_method IN ('same_platform_account', 'manual_admin_verified')),
  confidence NUMERIC(4,3) NOT NULL DEFAULT 1.000,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (lead_profile_id, social_account_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_id UUID NOT NULL REFERENCES platforms(id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL,
  content_id UUID NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  social_account_id UUID REFERENCES social_accounts(id) ON DELETE SET NULL,
  lead_profile_id UUID REFERENCES lead_profiles(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  published_at TIMESTAMPTZ,
  timestamp_status TEXT NOT NULL DEFAULT 'verified' CHECK (timestamp_status IN ('verified', 'timestamp_unknown')),
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  capture_status TEXT NOT NULL DEFAULT 'complete' CHECK (capture_status IN ('complete', 'partial', 'restricted', 'unavailable')),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (platform_id, external_id)
);

CREATE TABLE IF NOT EXISTS analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id UUID NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  intent TEXT NOT NULL CHECK (intent IN ('price', 'down_payment', 'location', 'financing', 'availability', 'purchase_intent', 'general', 'spam', 'unknown')),
  component_scores_json JSONB NOT NULL,
  total_score INTEGER CHECK (total_score IS NULL OR (total_score BETWEEN 0 AND 100)),
  is_green_threshold BOOLEAN NOT NULL DEFAULT FALSE,
  confidence NUMERIC(4,3) NOT NULL DEFAULT 0.000,
  location_evidence TEXT NOT NULL DEFAULT '',
  rationale TEXT NOT NULL DEFAULT '',
  needs_human_review BOOLEAN NOT NULL DEFAULT TRUE,
  model_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  scoring_version TEXT NOT NULL DEFAULT 'v1.0-40-35-25',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lead_scores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_profile_id UUID NOT NULL REFERENCES lead_profiles(id) ON DELETE CASCADE,
  score INTEGER CHECK (score IS NULL OR (score BETWEEN 0 AND 100)),
  threshold INTEGER NOT NULL DEFAULT 70,
  scoring_version TEXT NOT NULL DEFAULT 'v1.0-40-35-25',
  calculated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_analysis_cache (
  cache_hash TEXT PRIMARY KEY,
  response_json JSONB NOT NULL,
  token_usage_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  model_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'local' CHECK (mode IN ('local', 'vps')),
  status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'busy', 'paused', 'offline', 'revoked')),
  device_token_hash TEXT NOT NULL,
  agent_version TEXT NOT NULL DEFAULT '1.0.0',
  browser_info TEXT NOT NULL DEFAULT 'Playwright Chromium',
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS worker_pairings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL DEFAULT 'local' CHECK (mode IN ('local', 'vps')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bot_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  correlation_id TEXT NOT NULL,
  task_type TEXT NOT NULL,
  platform_code TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  checkpoint_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'leased', 'running', 'paused', 'completed', 'failed', 'interrupted', 'stopped')),
  lease_owner UUID REFERENCES workers(id) ON DELETE SET NULL,
  lease_expires_at TIMESTAMPTZ,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS task_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES bot_tasks(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bot_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value_json JSONB NOT NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'dashboard' CHECK (channel IN ('dashboard', 'email')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read')),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_comments_published_at ON comments(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_content_id ON comments(content_id);
CREATE INDEX IF NOT EXISTS idx_comments_lead_profile_id ON comments(lead_profile_id);
CREATE INDEX IF NOT EXISTS idx_analyses_total_score ON analyses(total_score DESC);
CREATE INDEX IF NOT EXISTS idx_analyses_comment_id ON analyses(comment_id);
CREATE INDEX IF NOT EXISTS idx_lead_profiles_lifecycle_status ON lead_profiles(lifecycle_status);
CREATE INDEX IF NOT EXISTS idx_bot_tasks_status_lease ON bot_tasks(status, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_task_events_task_id ON task_events(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);

-- AI Social Media Lead Hunter - Audit Hardening & Lifecycle Migration (003)
-- Non-destructive migration: adds cache/task indexes and extends lifecycle_status safely.

CREATE INDEX IF NOT EXISTS idx_ai_analysis_cache_created_at ON ai_analysis_cache(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_tasks_created_at ON bot_tasks(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_evidence_assets_created_at ON evidence_assets(created_at DESC);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE table_name = 'lead_profiles'
      AND constraint_name = 'lead_profiles_lifecycle_status_check'
  ) THEN
    ALTER TABLE lead_profiles DROP CONSTRAINT lead_profiles_lifecycle_status_check;
  END IF;

  ALTER TABLE lead_profiles
    ADD CONSTRAINT lead_profiles_lifecycle_status_check
    CHECK (lifecycle_status IN (
      'Baru',
      'Ditinjau',
      'Dihubungi Manual',
      'Potensial',
      'Tertarik',
      'Tidak Tertarik',
      'Konversi'
    ));
END $$;

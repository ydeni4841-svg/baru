-- AI Social Media Lead Hunter - Audit & Hardening Migration (002)
-- Menambahkan tabel evidence_assets (Cloudinary) dan indeks pemisahan data DEMO vs aktual.
-- Tidak menyimpan kata sandi, cookie, atau token sensitif media sosial.

CREATE TABLE IF NOT EXISTS evidence_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_profile_id UUID REFERENCES lead_profiles(id) ON DELETE CASCADE,
  comment_id UUID REFERENCES comments(id) ON DELETE SET NULL,
  cloudinary_public_id TEXT NOT NULL,
  secure_url TEXT NOT NULL,
  resource_type TEXT NOT NULL DEFAULT 'image' CHECK (resource_type IN ('image', 'raw')),
  format TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  caption TEXT NOT NULL DEFAULT '',
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_evidence_assets_lead ON evidence_assets(lead_profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_profiles_is_demo ON lead_profiles(is_demo);
CREATE INDEX IF NOT EXISTS idx_comments_is_demo ON comments(is_demo);
CREATE INDEX IF NOT EXISTS idx_contents_is_demo ON contents(is_demo);

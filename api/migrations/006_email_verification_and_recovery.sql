-- Email verification and secure password recovery.
-- Existing users are grandfathered as verified; new self-registrations explicitly remain unverified.
BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ DEFAULT NOW(), ADD COLUMN IF NOT EXISTS auth_token_version INTEGER NOT NULL DEFAULT 0;
UPDATE users SET email_verified_at = NOW() WHERE email_verified_at IS NULL;
ALTER TABLE users ALTER COLUMN email_verified_at SET DEFAULT NOW();
CREATE TABLE IF NOT EXISTS auth_email_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email','password_reset')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_email_tokens_user_purpose ON auth_email_tokens(user_id,purpose,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_email_tokens_expiry ON auth_email_tokens(expires_at) WHERE used_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_email_tokens_one_active_purpose ON auth_email_tokens(user_id,purpose) WHERE used_at IS NULL;
COMMIT;

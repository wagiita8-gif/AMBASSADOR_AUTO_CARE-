-- Provider-neutral subscription invoices and verified payment-event ledger.
-- Do not enable billing enforcement until a real payment adapter is configured and staging passes.

BEGIN;

ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS paid_through_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS billing_enforcement_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS business_subscription_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  invoice_reference TEXT NOT NULL UNIQUE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  active_branch_count INTEGER NOT NULL CHECK (active_branch_count >= 0),
  amount_kes INTEGER NOT NULL CHECK (amount_kes >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'KES' CHECK (currency = 'KES'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','void','failed')),
  provider TEXT,
  provider_reference TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, period_start, period_end),
  CHECK (period_end > period_start)
);

CREATE INDEX IF NOT EXISTS idx_business_subscription_invoices_business
  ON business_subscription_invoices (business_id, created_at DESC);

CREATE TABLE IF NOT EXISTS business_payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  invoice_id UUID NOT NULL REFERENCES business_subscription_invoices(id) ON DELETE RESTRICT,
  payload_hash CHAR(64) NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes >= 0),
  currency CHAR(3) NOT NULL CHECK (currency = 'KES'),
  event_status TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_event_id)
);

COMMIT;

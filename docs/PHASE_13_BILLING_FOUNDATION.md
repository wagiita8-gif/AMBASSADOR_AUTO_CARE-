# Phase 13 — subscription billing foundation

## Implemented on development branch

- Adds migration 007 for monthly subscription invoices and an idempotent payment-event ledger.
- Owner-only invoice creation snapshots active branch count and applies the agreed price: first three branches at KSh 50 each, additional branches at KSh 40 each.
- The original Ambassadors business remains exempt through its immutable billing exemption flag.
- Owner/manager billing summary endpoint returns trial state, monthly estimate and recent invoices.
- Adds HMAC-SHA256 webhook verification, event-id idempotency and exact invoice amount/currency matching.
- A verified payment updates the invoice, business billing status and paid-through date.
- Adds opt-in API access enforcement. It remains disabled until a real payment provider has been connected and verified.

## Not yet complete

- No provider-specific checkout/STK push integration is connected.
- No provider credentials, merchant account or webhook adapter have been configured.
- Invoice creation is not payment collection. The API can optionally return operator-configured payment instructions.
- Do not set `BILLING_ENFORCEMENT_ENABLED=true` until provider callbacks, reconciliation and staging tests pass.

## Required configuration after provider selection

- `PAYMENT_WEBHOOK_SECRET` — at least 32 characters.
- Provider-specific credentials and callback URL, to be added by the selected adapter.
- Optional `PAYMENT_INSTRUCTIONS_TEXT` for manual payment instructions.
- `BILLING_ENFORCEMENT_ENABLED=true` only after end-to-end payment tests and an explicit rollout decision.

Migration 007 has not been applied to any database. No payment has been collected and no business access has been restricted.

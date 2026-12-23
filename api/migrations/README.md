# Business-account migration runbook

Migration: `001_business_accounts.sql`

## Important

This migration is **not run automatically by the API**. Do not run it against production until:

1. A fresh PostgreSQL backup has been created.
2. Restore of that backup has been tested.
3. The schema preflight has been checked against the actual database.
4. The migration has been tested on a restored staging copy.
5. The existing Ambassadors owner membership has been confirmed.

The migration is additive. It creates business-account tables, adds a nullable `shops.business_id`, assigns the existing Ambassadors shop to its first business account, and copies existing owner/manager memberships into `business_users`. It does not delete or rewrite shop-scoped sales, stock, purchase, expense, customer, supplier or transfer records.

## Apply

From a PostgreSQL client connected to the intended database, run:

```sql
\i api/migrations/001_business_accounts.sql
```

Do not execute against production from an unreviewed shell or an application startup hook.

## Verify

```sql
SELECT id, name, slug, status
FROM businesses
ORDER BY created_at;

SELECT id, name, business_id
FROM shops
ORDER BY name;

SELECT b.name AS business_name, u.email, bu.role, bu.status
FROM business_users bu
JOIN businesses b ON b.id = bu.business_id
JOIN users u ON u.id = bu.user_id
ORDER BY b.name, bu.role, u.email;
```

Expected for the current single-shop setup: one Ambassadors business, the existing Ambassadors shop linked to it, and the existing owner (plus any existing managers) present in `business_users`.

The migration deliberately leaves `shops.business_id` nullable until every pre-existing shop has been reviewed and assigned to the correct business. Do not force it NOT NULL until that audit is complete.

## API deployment order

1. Apply and verify the migration on staging.
2. Deploy this branch's API code to staging.
3. Test legacy `/api/auth/session` and new `/api/auth/platform-session`.
4. Verify owner/manager access to every branch in their business and staff access only to assigned branches.
5. Test existing POS endpoints and offline queue reconciliation.
6. Only then plan production rollout.

This runbook does not authorize production database changes or deployment.


## Phase 3 registration API

The public endpoint `POST /api/auth/register` is implemented in the development branch. It accepts a business name, first branch name, email and password. It creates the business, first shop, user and owner membership in one database transaction. Passwords are bcrypt-hashed; the API never accepts a requested role or business ID from the browser. The endpoint depends on migration `001_business_accounts.sql` and must not be enabled in production until that migration has been reviewed and applied through the approved staging-first process.


## Phase 3 registration

The public endpoint `POST /api/auth/register` creates a business, its first branch, a user account, and owner memberships in both `business_users` and the legacy `shop_users` table in one transaction. It requires `businesses`, `business_users`, and `shops.business_id` from migration `001_business_accounts.sql`. The sign-up form must remain unavailable in production until the migration is applied and verified on staging. Before public launch, add edge/shared-store rate limiting, abuse monitoring, and an email-verification/account-recovery flow.


## Phase 4 — branch invitations and archival

Apply `002_branch_management.sql` only after `001_business_accounts.sql` has been reviewed and successfully tested on a restored staging database. Invitation codes have no expiry and are single-use. Their separate cancellation codes can cancel only unused invitations. Branch-removal confirmation codes are one-time and expire after 15 minutes. Branch removal sets `shops.archived_at`; it does not delete the shop or any transaction history. A business cannot archive its last active branch.


## Phase 5 — staff approval and trial foundation

Apply `003_staff_approval_and_billing.sql` only after migrations 001 and 002 have been reviewed and tested on a restored staging database.

- Existing staff are backfilled as approved to avoid locking out current users.
- Manager-created staff accounts are pending until the business owner approves them in Staff Management.
- Only an owner can approve. API access is blocked for pending staff even if they attempt to call endpoints directly.
- Staff accounts created by the owner are authorised immediately as the owner's creation action is the approval.
- New businesses receive a 14-day trial window. The existing Ambassadors business is marked exempt based on its fixed business identity, not its name.
- Subscription pricing is confirmed: KSh 50 per active branch per month for the first three branches, then KSh 40 per additional active branch (KSh 10 discount). The original Ambassadors business is exempt by immutable business ID. Payment collection and paid-access enforcement are not implemented.

Migration order is 001, then 002, then 003. The development-branch migrations are additive and have not been run against staging or production.


## Phase 5 foundation — staff approval and trial billing

Apply `003_staff_approval_and_billing.sql` only after migrations 001 and 002 have passed on a restored staging copy.

- Creates `staff_account_approvals`, used by the existing API owner-review flow.
- Staff accounts created by a manager remain pending until the business owner approves them.
- Staff accounts created directly by the owner are recorded as approved.
- Pending staff are excluded from accessible branch sessions and the shop-role middleware blocks their POS API access.
- Adds a 14-day trial window and billing-state fields to each business.
- The original Ambassadors business is marked permanently exempt by matching the immutable existing Ambassadors shop UUID, not its business name. Every branch connected to that same business inherits the exemption.
- `monthly_price_kes` defaults to KSh 50. Every active branch after the third receives a KSh 10 discount (KSh 40 per branch). The original Ambassadors business is exempt by immutable business ID. Payment collection and paid-access enforcement are not implemented.

This migration does not connect a payment provider and does not yet enforce paid subscription expiry. Do not treat the billing fields as proof that payments are active.


## Phase 8 — staging security and regression gate

Before rollout, use an isolated staging database restored from a verified backup. Apply migrations 001, 002 and 003 there in order, then deploy only the development branch to a separate staging service. Follow docs/PHASE_8_SECURITY_STAGING_CHECKLIST.md and docs/OFFLINE_MULTI_BRANCH_TEST_PLAN.md.

Required evidence includes cross-business access-denial checks, branch-level staff permissions, owner-only staff approval, invitation single-use and cancellation, archived-branch denial, billing exemption identity, branch pricing totals, offline retry idempotency, and CSV export scope. Do not use production customer data in test exports; mask any copied data.

No production deployment, production migration, or PR merge is authorised by this checklist. Each requires separate explicit approval after staging passes and rollback has been rehearsed.


## Phase 9 — staff branch reassignment

Apply `004_staff_branch_assignment_history.sql` only after migrations 001–003 have been applied and verified on an isolated staging database.

- The owner-only endpoint `POST /api/businesses/:businessId/staff/reassign` accepts one staff move or a two-person swap.
- A two-person swap is one database transaction; failure of either assignment rolls back the entire operation.
- Source and destination branches must be active and belong to the same business.
- Only users with the business-level `owner` role may reassign; managers are denied by the API.
- Staff role and approval status are preserved. Pending staff remain pending after a move.
- By default the source `shop_users` membership is moved, immediately revoking old-branch access after commit. The owner can explicitly choose **Keep source access** for a single move; this adds the destination membership without removing the source membership.
- A retained assignment copies the exact approval state and review metadata; pending staff remain pending at the destination.
- `staff_branch_assignment_history` records who moved whom, from/to branches, the previous approval state and whether source access was retained. The owner can read the latest 100 records.
- The migration has not been applied to staging or production. Do not deploy the endpoint until migration 004 is applied and verified on staging.

Migration 004 is additive. To reverse it in a disposable staging environment, restore the pre-migration snapshot; dropping the history table would erase the audit trail. Never roll it back in production without a separately reviewed data-retention plan.


## Phase 11 — shared authentication rate limits

Apply `005_auth_rate_limits.sql` only after migrations 001–004 have passed on a restored staging database.

- Creates a shared PostgreSQL counter store; limits are shared across API instances rather than held only in one process.
- Login: 40 attempts per client IP and 8 attempts per client-IP/email pair per 15 minutes.
- Registration: 5 attempts per client IP and 3 attempts per client-IP/email pair per hour.
- Legacy owner setup: 5 attempts per client IP per hour.
- Identifiers are HMAC-SHA256 hashed before storage. The HMAC key uses `RATE_LIMIT_SECRET` or falls back to the existing `JWT_SECRET`; configure a strong secret (at least 32 characters).
- Rate limiting fails closed with HTTP 503 if the shared store is unavailable; over-limit requests receive HTTP 429 and `Retry-After`.
- Express trusts one proxy hop for client IP attribution; verify this matches the staging/Render ingress topology before deployment.
- Expired counters older than 48 hours are cleaned opportunistically every 500 allowed requests per API process. This is request throttling, not email verification, account recovery, bot detection, or a full abuse-monitoring system.


## Phase 12 — email verification and password recovery

Apply `006_email_verification_and_recovery.sql` after migrations 001–005 on a restored staging database.

- Existing users are backfilled as verified to preserve current access. New self-registered business owners are explicitly unverified until they use a single-use 24-hour email link.
- Staff and legacy owner accounts created through existing owner-controlled flows inherit the verified default.
- Password reset uses hashed, single-use tokens that expire after 30 minutes. Reset requests use generic responses to reduce account enumeration.
- Successful password resets increment the user's auth token version, invalidating all existing JWT sessions.
- Email delivery uses SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and `PUBLIC_APP_URL` (HTTPS required outside localhost).
- Add `RATE_LIMIT_SECRET` (recommended) or the existing `JWT_SECRET`; resend and recovery endpoints use the shared PostgreSQL rate limiter.
- No SMTP credentials are stored in the repository. Without SMTP configuration, registration can create an unverified account but delivery fails; configure SMTP and use the resend-verification action.


## Phase 13 — subscription invoices and payment events

Apply `007_subscription_invoices_and_payments.sql` after migrations 001–006 on a restored staging database.

- Adds a subscription invoice ledger with KSh-denominated monthly periods, active-branch snapshot, exact amount and unique invoice reference.
- Adds a payment-event ledger with provider event idempotency and payload hashes.
- Adds signed webhook verification using `PAYMENT_WEBHOOK_SECRET` (minimum 32 characters). A provider-specific adapter must translate its verified callback into the normalized event format documented in `api/routes/billing.js`.
- Adds owner-only invoice creation and owner/manager billing summary endpoints.
- The original Ambassadors business remains exempt because invoice creation checks the immutable `billing_exempt` field.
- Billing access enforcement is opt-in. Set `BILLING_ENFORCEMENT_ENABLED=true` only after a real provider adapter, webhook secret, payment reconciliation and staging tests are in place. A business that has received a verified payment is also marked for future expiry enforcement.
- **No payment provider is connected yet.** Invoice creation records what is due and can return `PAYMENT_INSTRUCTIONS_TEXT`, but it does not collect money. Provider selection and credentials are still required.

Migration 007 has been applied to the isolated staging database. The staging database contains synthetic fixtures and schema only; no production customer or transaction rows were copied. Production migrations 001–007 remain unapplied and require a verified backup, restore rehearsal, preflight, and explicit release sign-off.


## Staging execution record — 2026-12-23

- A separate Neon project (`AMBASSADOR_AUTO_CARE_STAGING`) was created for staging.
- The staging database was initialized with synthetic platform fixtures and the existing POS table structures reconstructed from production schema metadata only. No production business, customer, sale, stock, or financial rows were copied.
- Migrations 001–007 were applied in order and verified on staging.
- A separate free Render API service was deployed from `platform/multi-business-foundation` and reached the live state.
- This staging record is not evidence of a production backup restore, full functional acceptance, or production migration readiness.
- Production API, production database, and production frontend remain on their prior release until the production backup/restore and migration gates are completed.

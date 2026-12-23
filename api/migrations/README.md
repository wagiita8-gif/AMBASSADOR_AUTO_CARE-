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

Apply `003_staff_approval_and_trials.sql` only after migrations 001 and 002 have been reviewed and tested on a restored staging database.

- Existing staff are backfilled as approved to avoid locking out current users.
- Manager-created staff accounts are pending until the business owner approves them in Staff Management.
- Only an owner can approve. API access is blocked for pending staff even if they attempt to call endpoints directly.
- Staff accounts created by the owner are authorised immediately as the owner's creation action is the approval.
- New businesses receive a 14-day trial window. The existing Ambassadors business is marked exempt based on its fixed business identity, not its name.
- The KSh 50/KSh 70 monthly amount is not selected. `monthly_price_kes` remains unset until the decision is made; payment enforcement is not enabled.

Migration order is 001, then 002, then 003. This migration is additive and has not been run against staging or production.

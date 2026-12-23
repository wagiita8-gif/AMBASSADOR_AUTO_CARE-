# Multi-Business Auto-Care POS Platform

Status: foundation blueprint (planning artifact only)
Target branch: `platform/multi-business-foundation`
Baseline: `main` as inspected on 2026-12-23

## 1. Product definition

A multi-tenant POS platform for auto-care retail businesses. Each independent business has its own account, data, branding and settings. A business may operate one shop or multiple branches. Each branch runs an independent POS with its own inventory, sales, purchases, expenses, customers, cash register and staff assignment. Owners and managers can switch between all branches in their business; ordinary staff are limited to their assigned branch(es).

Initial scope is auto-care retail. Garage/service job management is explicitly out of scope for the first release.

## 2. Decisions already agreed

- Any auto-care business can self-register.
- A business can start with one branch and add branches later.
- Different businesses remain isolated, even though they use the same platform.
- Every branch has its own POS and operational records.
- Owner chooses which available features are enabled.
- Owner and manager have equal operational and branch-access authority.
- Owner remains the primary business owner/account holder; manager does not become the legal/business owner merely by having operational authority.
- Staff are restricted to assigned branch access.
- Products and categories are created and managed by the business; no mandatory shared catalogue.
- Each business/shop can customise its identity: name, logo, colours, receipt presentation, contact details and location.
- Offline POS operation is required. Sales can be queued locally and synchronised after connectivity returns.
- A branch can be connected to a business using a one-time invitation code. It does not expire automatically; it remains valid until redeemed or cancelled. Successful redemption permanently consumes it.
- A separate cancellation action/code can kill an unused invitation.
- Branch removal is a separate controlled action. Removal must not erase historical financial or stock records.

## 3. What exists in the inspected repository

The repository is `wagiita8-gif/AMBASSADOR_AUTO_CARE-`, default branch `main`.

- Frontend: static HTML, CSS and JavaScript PWA.
- Backend: Express API in `api/server.js`, PostgreSQL via `pg`, JWT authentication and bcrypt password hashing.
- Current data access is shop-scoped through routes such as `/api/shops/:shopId/...`.
- Current schema uses `shops`, `users` and `shop_users` (the session endpoint joins these tables).
- Existing API modules cover sales, purchases, expenses, parties, analytics and transfers.
- The frontend authentication file `auth.js` contains a hard-coded `SHOP_ID` and only accepts that one shop from the session response.
- The frontend has offline sale queuing in IndexedDB, scoped by shop ID. Queue records include a request ID and sync state.
- Some frontend copy still describes local prototype/device-only storage, while the backend already has cloud routes. This needs a separate reality check before changing sync behaviour.
- Owner setup is a one-time endpoint tied to the existing Ambassadors shop UUID.
- Server startup runs table/column initialisation functions from route modules. There is no reviewed, versioned migration framework visible in the inspected root/API structure.

Important: the live database has not been queried or changed as part of this blueprint. Existing schema details beyond what code references must be verified against a safe database snapshot before writing migrations.

## 4. Target domain model

### Core tables

1. `businesses`
   - `id` UUID primary key
   - `name`, `slug` (unique), `logo_url`, `brand_settings` JSONB
   - `contact_details`, `location_details`
   - `status`, `created_at`, `updated_at`

2. `shops` (existing table, evolved into branches)
   - Add nullable `business_id` during migration, then enforce NOT NULL after backfill.
   - Keep each branch's existing UUID unchanged.
   - Add branch display name, address/contact overrides, active/archived state as needed.
   - Keep all existing shop-scoped records linked to the same shop IDs.

3. `business_users`
   - `business_id`, `user_id`, `role` (`owner` or `manager`), status and timestamps.
   - Unique membership per business/user.
   - Owner and manager share operational permissions and access to all active branches.
   - Only the owner role controls ownership transfer/closure and primary owner identity.

4. `shop_users` (existing)
   - Retain for ordinary staff-to-branch assignments and compatibility during transition.
   - Staff membership must be validated against the branch's business.
   - Do not allow a staff membership to grant access to another business.

5. `business_invitations`
   - Store a cryptographic hash of the invitation code, never the plaintext code.
   - Include `business_id`, optional intended branch metadata, creator, created time, redeemed time/user/branch and revoked time/user.
   - No expires_at value for the agreed non-expiring invitation behaviour.
   - Unique hash; atomic single-use redemption under a database transaction/row lock.
   - Revoked or redeemed codes cannot be reused.

6. `business_feature_settings` (or business-level JSONB with validated keys)
   - Explicit allowlisted feature keys and enabled state.
   - Initial defaults defined centrally; business owner/manager can toggle features.
   - UI hiding is not security: disabled features must also be enforced by API routes.
   - Branch-specific overrides are not assumed in v1; begin with business-wide settings unless product requirements later demand per-branch variation.

7. `business_audit_events`
   - Record invitation creation/revocation/redemption, branch creation/archive, membership and feature changes.
   - Include actor, business, branch when applicable, event type, timestamp and safe metadata.

### Existing shop-scoped data

Products, stock movements, sales, sale items, purchases, expenses, customers, suppliers, cash-register records and transfers remain scoped by `shop_id`. Do not move stock or merge records merely because branches share a business. Cross-branch stock movement must be an explicit transfer with source, destination, quantities, actor, status and history.

## 5. Access-control rules

- Resolve business membership server-side from the authenticated user; never trust a business ID supplied by the browser without membership verification.
- Owner and manager: list and switch between all active branches belonging to their business; operate on each branch using its shop ID.
- Staff: access only explicitly assigned branch(es), and only allowed staff operations.
- Every data query must remain tenant-scoped. A valid branch ID alone must never grant access.
- Managers have the agreed operational authority, but ownership-only actions remain owner-only.
- A business must never read another business's records.
- Removing a branch should archive/deactivate it and revoke active access, not cascade-delete sales, stock movements or financial history.

## 6. Invitation and branch lifecycle

### Connect a branch
1. An owner or manager creates an invitation for their business.
2. Generate a high-entropy random code; display it once.
3. Store only a secure hash of the code.
4. The code has no automatic expiry.
5. A branch setup flow submits the code and branch details.
6. In one transaction, lock and validate the invitation, create or attach the branch to the invited business, record redemption and invalidate the code.
7. If the code was already redeemed or revoked, reject it.

The same mechanism may connect a newly opened branch or an existing unassigned branch. Reassigning a branch already attached to another business must be treated as a separate, high-risk ownership transfer flow, not silently allowed by a normal invite.

### Kill an invitation
- A separate revoke operation invalidates an unused invitation immediately.
- The revoke operation is auditable and idempotent.
- No daily refresh or scheduled expiry.

### Remove a branch
- Use a separate, explicit branch-removal confirmation flow and one-time authorisation code if retained as the chosen UX.
- Require owner/manager authority according to the agreed operational model; ownership-only account closure remains owner-only.
- Archive branch, block new transactions, revoke branch memberships and retain historical records.
- If the branch has pending offline transactions, warn and require reconciliation before final archival.

## 7. Offline and synchronisation requirements

- Continue using a local queue for offline sales.
- Every queued operation carries a client-generated idempotency/request ID, business ID and branch/shop ID.
- Server enforces a unique idempotency key per branch and operation type so retries cannot create duplicate sales.
- Queue records are never replayed under a different branch or business.
- Branch inventory is independent. Two branches selling the same SKU offline affect their own stock ledgers; they must not overwrite one another.
- When a transaction is rejected or conflicts with server state, keep it visible as a failed/needs-attention item; do not silently discard it.
- Branch switching must change the active data context while retaining separate pending queues.
- Test reconnect, retries, duplicate delivery, expired sessions, branch switching and two devices operating offline.

## 8. Safe migration strategy

No production database migration is authorised by this document alone.

1. Obtain and inspect a current database schema snapshot and backup/restore proof.
2. Add a versioned migration mechanism; stop relying on ad-hoc schema changes in server startup.
3. Create one business record for the existing Ambassadors Auto Care shop.
4. Set the existing shop's `business_id` without changing its UUID.
5. Identify the existing owner from current `shop_users` and create the corresponding `business_users` owner membership.
6. Preserve existing managers/staff and map them to business-wide manager access or branch-only staff access according to their current roles.
7. Add constraints/indexes only after checking existing data for duplicates/orphans.
8. Deploy additive backend compatibility first; keep existing login and shop endpoints working.
9. Update session response to return businesses and accessible branches; remove the hard-coded frontend `SHOP_ID` only after the API supports the new session model.
10. Add branch switcher, invitations, feature settings and registration incrementally.
11. Verify all existing Ambassadors records before and after migration.
12. Apply and verify the business-account migration on staging before enabling public registration.
13. Roll out to a test business before opening public registration.

Rollback must be documented for every migration. Never drop or rewrite historical shop data as part of the initial tenant conversion.

## 9. Delivery phases

- Phase 0: repository/schema audit, backup verification, migration design.
- Phase 1: business tables, safe Ambassadors backfill, business membership and tenant-aware session API.
- Phase 2: multi-branch listing/switcher, role enforcement and branch-specific POS data context.
- Phase 3: self-service business registration and first-branch creation.
- Phase 4: one-time invitations for already-opened unlinked branches, separate cancellation codes, one-time removal confirmation codes and soft archival.
- Phase 5: feature settings and business/branch branding.
- Phase 6: offline multi-branch isolation/idempotent sync hardening.
- Phase 7: end-to-end regression tests and controlled rollout.

## 10. Acceptance criteria for the first usable multi-business foundation

- Existing Ambassadors login and branch data continue to work.
- A user can belong to more than one business only through explicit membership/invitation flows.
- An owner/manager sees every branch in their business and no branches from another business.
- Staff cannot switch into unassigned branches.
- Branch-specific sales and inventory remain isolated.
- A redeemed invitation cannot be reused; an unused invitation can be revoked; neither expires automatically.
- Branch archival retains historical records.
- No feature can be accessed through the API when disabled, even if a user manually calls its endpoint.
- Offline sale retries cannot duplicate transactions or cross branch boundaries.

## 11. Current limitations / decisions to revisit before implementation

- Confirm the actual production schema and constraints from a database snapshot.
- Confirm how a pre-existing branch currently linked to another business is proven eligible for attachment. A normal invitation must not permit stealing a branch from another business.
- Decide whether feature toggles are business-wide only or can be overridden per branch. This blueprint starts business-wide.
- Confirm exact staff permissions per feature before API/UI enforcement.
- Confirm the branch removal code UX and recovery policy before implementing irreversible-looking controls.
- Confirm the current offline queue and cloud sync implementation end-to-end; do not assume every data module is already safely synchronised.

---
This file records the product and technical direction agreed in conversation. It is not a production migration script and does not change the live database or deployment.


## Phase 4 implementation notes

- Business owners/managers can create a branch invitation. The invitation code is single-use and has no automatic expiry.
- A separate cancellation code is returned once with the invitation; it can cancel only that still-pending invitation.
- Redemption must be performed by an owner/manager already assigned to the unlinked branch. The branch must have no business assignment and must not be archived. This prevents invitations from moving a branch out of another business.
- Successful redemption attaches the branch to the inviting business and grants the redeeming branch manager business-manager membership. Existing shop users and historical records are retained.
- Branch removal is a soft archive, not a DELETE. It requires a separately generated, single-use confirmation code that expires after 15 minutes. A business must retain at least one active branch.
- Archived branches are excluded from platform sessions and blocked by shop authorization middleware.
- Migration `002_branch_management.sql` adds the invitation/challenge tables and `shops.archived_at`. It has not been run against any database.


## Phase 5 — staff authorisation and trial identity

- A manager may create a staff account, but that account remains pending and receives no POS branch access until the business owner approves it.
- A manager cannot approve staff. The owner approves from Staff Management; approval is enforced by API session and shop-role middleware, not only by hiding the UI.
- When the owner personally creates a staff account, that action is treated as the owner's authorisation.
- Existing staff are backfilled as approved so the migration does not unexpectedly lock out current users.
- New business registrations receive a 14-day trial window from database defaults.
- The existing Ambassadors business is exempt by its permanent business UUID derived from the original Ambassadors shop, not by its display name. Every Ambassadors branch linked to that business inherits the exemption.
- Businesses with identical display names remain distinct because business IDs, memberships, branches, subscriptions and records are keyed by unique business UUIDs. Names and slugs are labels, never tenant identity.
- Subscription price is KSh 50 per active branch per month. The first three active branches are charged at KSh 50 each; each additional branch receives a KSh 10 discount and costs KSh 40 per month. The original Ambassadors business remains exempt by immutable business ID.
- Migration `003_staff_approval_and_billing.sql` depends on migrations 001 and 002. It has not been run against any database.


## Phase 5 commercial and account-authorisation decisions

- Business names are display labels only. The immutable business UUID is the account identity and tenant boundary; duplicate business names are allowed and never merge accounts.
- The owner remains responsible for authorising staff access. A manager may create a staff account, but it remains pending until the business owner approves it. An owner-created staff account is approved immediately. Managers cannot create owner accounts.
- New businesses receive a 14-day trial window.
- After the 14-day trial, subscription pricing is KSh 50 per active branch per month. The first three active branches cost KSh 50 each; branches beyond the third cost KSh 40 each (KSh 10 discount per additional branch).
- The original Ambassadors business is permanently exempt. Exemption is attached to its immutable business ID, resolved from the existing Ambassadors shop UUID during migration—not to the text of the business name. Every branch linked to that business shares the exemption.
- The current Phase 5 billing work is foundational only: trial dates and billing state are stored, but payment collection, reminders, subscription enforcement and automated renewals are not implemented.
- Business profile API supports editing the business display name, logo URL, brand settings, contact details and location details. The business UUID and slug remain unchanged when the display name changes.


### Phase 5 implementation progress

- Migration `003_staff_approval_and_billing.sql` adds the owner-review table and trial/billing fields. It is not applied to any database.
- The existing staff API now exposes the pending/approved status; manager-created staff require owner approval, while owner-created staff are approved immediately. Pending staff are excluded from new platform sessions and blocked by shop authorization middleware. Legacy staff without an approval record retain their existing access.
- Staff Management now displays approval status and gives the owner an Approve action.
- The business profile API and Settings form support editing the business display name, HTTPS logo URL, contact details, location and basic brand/receipt settings.
- Platform session includes trial and exemption metadata. The Settings profile displays the 14-day trial end or the permanent Ambassadors exemption.
- Business name changes do not change the immutable business UUID or branch names.
- Still outstanding: data export coverage and deeper UI/role testing. Payment collection and paid-access enforcement remain disabled until the payment workflow is designed and tested.


### Phase 5 — business profile, branding and optional POS modules

- Business owners and managers can edit the business display name, HTTPS logo URL, contact phone/email, business location, primary brand colour and receipt footer.
- The business ID and slug remain stable when the display name changes. Branch names remain branch-level and are not renamed by editing the business profile.
- Receipt headers use the business name and contact/location details, with the active branch name shown separately. The business logo and custom footer are included on printed receipts.
- Business branding is applied to the POS shell and logo mark after login and branch switching.
- Optional modules can be enabled/disabled at business level: suppliers, purchases, stock transfers, customers/credit, expenses, cash register and reports.
- Dashboard, products, sales and inventory remain core POS modules and cannot be disabled from these controls.
- A disabled module is removed from navigation and quick actions, and direct in-app navigation is guarded. Existing records are retained; disabling a module does not delete its data.
- Missing feature flags default to enabled for backward compatibility with existing businesses.
- The existing `businesses.feature_settings` JSONB column stores the switches; no new database migration is required for this profile/settings layer.
- Feature changes apply to the current session immediately and are included in subsequent authenticated sessions for every branch in the business.


### Confirmed branch subscription pricing

- Standard price: KSh 50 per active branch per month after the 14-day trial.
- The first three active branches are charged at KSh 50 each.
- Every active branch after the third receives a KSh 10 discount and costs KSh 40 per month.
- Formula: (min(active branches, 3) x 50) + (max(active branches - 3, 0) x 40).
- The original Ambassadors business and every branch under its immutable business ID remain permanently exempt.
- A different business with the same display name is not exempt.
- Migration 003 stores the base branch price and discount policy; payment collection and access enforcement are not implemented.

### Phase 6 progress — export and offline queue hardening

- Settings supports CSV exports for products, sales, customers, suppliers, purchases, expenses, customer payments and supplier payments, alongside the full JSON backup.
- Export filenames identify the active branch. Exports use the active branch's local dataset; they do not combine other branches or businesses.
- Offline sale queue records include the business ID as well as the branch/shop ID. Replay checks both IDs against the currently authenticated session before sending.
- The server sales route already stores a unique (shop_id, request_id) key and checks for an existing request before creating another sale. This provides branch-scoped retry idempotency.
- Browser/device and database integration testing remains pending; see docs/OFFLINE_MULTI_BRANCH_TEST_PLAN.md.


## Phase 7 — automated subscription policy tests

- Added a pure subscription pricing calculator used by the platform-session response to expose the estimated monthly branch total to authorised business users.
- The count is computed from all active branches belonging to the business, not merely the branches visible to a staff member. Archived branches are excluded.
- Original Ambassadors exemption is respected by immutable `billing_exempt` state.
- Added Node's built-in test runner (`npm test`) with coverage for 0–3 branches, discounted branches 4+, exemption, configurable policy inputs, and invalid pricing inputs.
- These unit tests do not replace staging integration/browser tests. Migrations remain unapplied and no deployment has occurred.

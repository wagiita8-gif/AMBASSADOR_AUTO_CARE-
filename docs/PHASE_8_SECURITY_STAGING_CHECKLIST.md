# Phase 8 — security and staging regression checklist

## Purpose and safety boundary

This phase verifies the multi-business platform on an isolated staging environment. It is not permission to run migrations against production, deploy production services, or merge PR #1.

## Staging setup

1. Create a separate staging database. Prefer a verified restore with sensitive customer data masked; otherwise use synthetic data.
2. Confirm the staging database URL is not the production URL.
3. Take a staging snapshot before migration testing.
4. Apply migrations in strict order: 001 through 007, after reviewing each additive migration and the final billing/authentication changes.
5. Verify each migration's expected tables, columns, constraints and indexes before proceeding.
6. Deploy the development branch to a separate staging API/frontend.
7. Use separate test accounts and browser profiles for each business and role.

## Test identity matrix

Create:
- Business A with branches A1 and A2.
- Business B with branches B1 and B2.
- An owner and manager for each business.
- A staff user assigned only to A1.
- A manager-created pending staff account for A2.
- An owner-created approved staff account for A2.
- One unlinked legacy branch with its own owner/manager for invitation redemption.

Use unique synthetic products, customers, suppliers, sales and expenses in every branch so leakage is obvious.

## Security and authorization scenarios

| ID | Actor / action | Expected result |
|---|---|---|
| SEC-01 | A owner opens A1 and A2 | Allowed; both branches visible. |
| SEC-02 | A manager opens A1 and A2 | Allowed; operational access across A branches. |
| SEC-03 | A staff opens A1 | Allowed only after approval. |
| SEC-04 | A staff requests A2 or either B branch directly by API | Denied (403); no data returned. |
| SEC-05 | A user requests B profile, invitations or branch management endpoints | Denied (403); no B data returned. |
| SEC-06 | B user requests A endpoints | Denied (403); no A data returned. |
| SEC-07 | Manager creates a staff account | Account remains pending and cannot use POS endpoints before owner approval. |
| SEC-08 | Manager attempts to approve pending staff | Denied; only business owner can approve. |
| SEC-09 | Manager attempts to create an owner | Denied by API even if request is manually altered. |
| SEC-10 | Owner creates staff | Account is approved as part of the owner's creation action. |
| SEC-11 | Pending staff calls POS API directly with a valid JWT | Denied; hiding the account in the UI is not sufficient. |
| SEC-12 | User accesses an archived branch | Denied by session and shop-role middleware. |
| SEC-13 | Invite is redeemed once, then reused | First redemption succeeds; second attempt is rejected. |
| SEC-14 | Cancelled invitation is redeemed | Rejected. |
| SEC-15 | Invitation cancellation code is used against another invitation | Rejected. |
| SEC-16 | Attempt to archive the final active branch | Rejected; branch history remains intact. |
| SEC-17 | Two independent businesses use the same display name | Their business IDs, branches, users and records remain separate. |
| SEC-18 | A new business is named Ambassadors | It is not billing-exempt. |
| SEC-19 | Original Ambassadors business has several active branches | All remain exempt because exemption follows the original immutable business ID. |
| SEC-20 | Archived branch is excluded from billing count | Excluded from active branch count. |

## Pricing assertions

For non-exempt businesses, verify the business session estimate against these examples:

| Active branches | Expected monthly total |
|---:|---:|
| 0 | KSh 0 |
| 1 | KSh 50 |
| 2 | KSh 100 |
| 3 | KSh 150 |
| 4 | KSh 190 |
| 5 | KSh 230 |
| 6 | KSh 270 |

Confirm the count is across all active branches in that business, not just branches visible to the currently signed-in staff user. Confirm archived branches do not count.

## Data isolation assertions

For each business and branch:
- Create different products with deliberately overlapping names/SKUs.
- Create a sale, purchase, expense, customer balance and supplier record.
- Query every corresponding API endpoint as the other business and as staff assigned to another branch.
- Confirm both list and detail endpoints reject unauthorized access.
- Confirm no cross-business IDs can be supplied to create/update/delete endpoints to bypass scope checks.
- Confirm branch-specific local data and queued sales never replay under a different branch or business session.

## Migration verification

After each migration:
- Record migration filename, execution time and database environment.
- Verify shops.business_id assignment and the original Ambassadors business ID.
- Verify owner/manager backfill in business_users.
- Verify existing staff are backfilled as approved.
- Verify trial defaults and the immutable Ambassadors exemption.
- Verify monthly branch price and discount defaults.
- Verify invitation hashes are stored, not plaintext codes.
- After migration 004, verify staff branch assignment history records actor, user, source, destination and preserved approval status.
- Verify branch archive is soft-delete only and historical transaction rows remain.
- Compare pre-migration and post-migration row counts for existing shop-scoped transactional tables.

## Release gate

A staging test is passed only with captured request/response evidence and database assertions. Do not infer success from hidden UI controls or a successful page load.

Do not merge, deploy to production, or apply production migrations until:
1. All required security and offline tests pass.
2. Existing Ambassadors login, sales, stock, purchases, expenses and reports pass regression tests.
3. Migration restore and rollback procedures have been rehearsed.
4. The user explicitly authorises the next production action.

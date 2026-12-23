# Phase 9 — owner-controlled staff reassignment and staging execution

## Scope

Phase 9 adds an owner-only way to move staff between branches, then validates the complete multi-business platform in an isolated staging environment.

No production deployment, production migration, merge, or live customer-data testing is authorised by this phase plan.

## Owner-controlled staff reassignment

The business owner must be able to:
- Move an existing staff account from one active branch to another branch in the same business.
- Swap staff assignments between two branches (two moves committed atomically).
- Move a staff member to a different branch without changing their login identity or password.
- See each staff member's current branch assignment(s).

Security and consistency requirements:
- Only the business owner can perform a reassignment. Managers may create staff accounts but cannot move, swap, or reassign staff.
- The API must verify that every source and destination branch belongs to the same business and is active.
- The API must verify that each moved account is a staff account assigned to the stated source branch.
- A swap must run in one database transaction: either every assignment changes or none do.
- A successful move removes the old branch membership and grants access to the destination branch.
- Access to the old branch must be revoked immediately after commit. A staff member must not retain access there unless separately assigned there.
- Reassignment must not promote staff to manager/owner, bypass pending owner approval, alter another business, or change historical sales and audit records.
- If a staff member already has other branch assignments, moving one assignment changes only the specified source branch; other explicit assignments remain unchanged.
- The UI must clearly show source and destination branch names and require confirmation before submitting a swap/move.

Implementation note: existing `shop_users` branch memberships and `staff_account_approvals` are the current access-control records. Implement against their actual constraints and preserve the owner-approval rule. If the current schema cannot safely retain an approval/reassignment history, add an additive migration and document its rollback before using it.

## Required reassignment tests

| ID | Scenario | Expected result |
|---|---|---|
| STAFF-MOVE-01 | Owner moves staff from A1 to A2 | Membership changes; login remains the same. |
| STAFF-MOVE-02 | Moved staff calls A1 API after move | 403; old access revoked. |
| STAFF-MOVE-03 | Moved staff calls A2 API | Allowed only if approved for A2. |
| STAFF-MOVE-04 | Owner swaps two staff between A1 and A2 | Both moves commit together. |
| STAFF-MOVE-05 | One side of a swap is invalid | Entire transaction rolls back; neither assignment changes. |
| STAFF-MOVE-06 | Manager attempts a move or swap | 403; no membership changes. |
| STAFF-MOVE-07 | Owner targets a branch in another business | 403/404; no cross-business assignment. |
| STAFF-MOVE-08 | Owner targets an archived branch | Rejected. |
| STAFF-MOVE-09 | Owner tries to move a manager/owner account as staff | Rejected. |
| STAFF-MOVE-10 | Pending staff is reassigned | Remains blocked until owner approval; reassignment cannot silently approve it. |
| STAFF-MOVE-11 | Staff has another explicit branch assignment | Moving one assignment does not remove the other. |
| STAFF-MOVE-12 | Staff signs in with an old cached branch selection after move | Session verification no longer returns the removed branch. |

## Staging environment preflight

1. Provision a separate staging database and separate staging API/frontend service.
2. Verify staging credentials and service URLs are not production credentials or URLs.
3. Use synthetic test data, or a verified backup with personal/customer data masked.
4. Take a staging snapshot and record restore instructions.
5. Apply migrations 001, 002, 003 and 004 in order; migration 004 creates the staff branch assignment audit table.
6. Run migration verification from Phase 8 and record table/index/constraint checks.
7. Seed the two-business/four-branch role matrix described in the Phase 8 checklist.
8. Record the exact commit SHA deployed to staging.

## Execution order

1. Implement and review owner-only staff move/swap API and UI.
2. Add automated tests for role enforcement, same-business checks, atomic swaps, approval state and old-branch revocation.
3. Confirm API unit-test workflow is green.
4. Run migrations on staging only and verify row counts and constraints.
5. Run all Phase 8 security and data-isolation scenarios.
6. Run all Phase 6 offline, retry/idempotency and export scenarios.
7. Run existing Ambassadors regression scenarios: login, product/stock, sales, purchases, expenses, customers, suppliers, reports and receipts.
8. Capture request/response and database evidence; fix and rerun every failure.
9. Rehearse staging restore/rollback.

## Release gate

Phase 9 is complete only when:
- Staff move/swap tests pass, including immediate loss of old-branch access.
- All Phase 8 security tests pass.
- Offline and existing Ambassadors regression tests pass.
- Migration restore and rollback are demonstrated.
- Staging evidence is reviewed.

Passing staging does not automatically authorise a merge, production migration, or production deployment. Each production action requires separate explicit approval.


## Implementation status — development branch

Implemented in the development branch:
- Owner-only API for one staff move or an atomic two-person swap.
- Business-owner verification against `business_users`; managers cannot use the endpoint.
- Active same-business source/destination validation.
- Staff-role validation; managers and owners cannot be moved as staff.
- Staff approval status is preserved, including pending status.
- Source membership and approval row move together in a transaction, immediately removing access to the old branch.
- Assignment history table and owner-only history endpoint.
- Staff UI lists assignments across the owner's branches, supports individual moves, and lets the owner select exactly two staff members for a swap.

Added migration `004_staff_branch_assignment_history.sql`; it is not applied anywhere yet. Unit tests cover request validation (one move, two-person swap, invalid IDs and duplicate assignments). They do not replace PostgreSQL integration tests. The endpoint and UI still require the staging scenarios above before rollout.


## Phase 10 — explicit retained access and assignment audit visibility

- Refines the owner move action with an explicit **Keep source access** option. Default remains off, so an ordinary move revokes source-branch access immediately.
- If the owner deliberately enables it, the API creates the destination branch membership and approval record while preserving the original branch assignment. Approval status and reviewer metadata are copied exactly; pending accounts remain pending.
- Records the keep/revoke choice in the assignment history.
- Adds an owner-only assignment history table showing staff email, source/destination branches, prior approval state, retained/revoked source access and timestamp.
- Adds validation tests for the default revoke behavior, explicit retention, and invalid retention flags.
- Migration 004 now includes the audit flag. It remains unapplied; update the staging database from a fresh verified restore before any deployment.


### Phase 10 staging checks to add

- Confirm default move revokes old branch access immediately after commit.
- Confirm explicit source-access retention creates a second branch membership and does not revoke the original.
- Confirm the destination approval record exactly preserves pending/approved/rejected state and review metadata.
- Confirm a pending staff member remains blocked from both branches until owner approval.
- Confirm history records the retention choice and is visible only to the business owner.
- Confirm a two-person swap remains atomic and a failed second assignment rolls back the first.
- Verify migration 004 on a restored staging database before deploying the API/UI.

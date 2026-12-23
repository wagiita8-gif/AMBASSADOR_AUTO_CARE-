# Offline and multi-branch synchronization test plan

This is a staging-only test plan. Do not run against production records.

## Preconditions

- Restore a recent production backup into an isolated staging database and verify the restore.
- Apply migrations 001, 002 and 003 to staging only.
- Create two independent businesses (A and B), with at least two branches each.
- Create an owner/manager for each business and staff assigned to only one branch.
- Use separate browser profiles or devices for independent sessions.
- Seed distinct products and stock quantities per branch.

## Required scenarios

| ID | Scenario | Expected result |
|---|---|---|
| OFF-01 | Record a sale while offline in branch A1 | Sale remains queued locally with request ID, business ID and shop ID. |
| OFF-02 | Reload the app while still offline | Queued sale remains visible as pending; it is not lost. |
| OFF-03 | Reconnect while signed into A1 | Sale syncs once; cloud sale and stock movement are created once. |
| OFF-04 | Replay the same request ID | API returns the existing sale; no duplicate sale or stock deduction. |
| OFF-05 | Switch to A2 before syncing A1's queued sale | A1 queue item is not sent under A2 credentials. |
| OFF-06 | Switch to business B before syncing A's queued sale | A's queue item is not sent under B credentials. |
| OFF-07 | Two branches sell the same SKU offline | Each branch's stock ledger remains independent. |
| OFF-08 | Expired/invalid session during reconnect | Queue item remains blocked/needs attention; no silent deletion. |
| OFF-09 | Server returns a validation error | Queue item remains failed with its error for owner/manager review. |
| OFF-10 | Network drops during a request, then reconnects | Retrying the same request ID produces one sale only. |
| OFF-11 | Two devices sync the same request ID for one branch | Unique branch/request constraint prevents duplicate sale. |
| OFF-12 | Archived branch attempts to sync | Server rejects access; transaction remains queued for review. |
| OFF-13 | Export each data type while on A1, then A2 | Each CSV contains only the selected active branch's data. |
| OFF-14 | Staff user exports data | Export is limited to the branch data already available to that staff session. |

## Evidence to capture

- Browser console and network logs for each scenario.
- IndexedDB queue records before and after sync.
- Database counts for sales and stock movements before and after replay.
- Authenticated user ID, business ID and shop ID for every request.
- Export samples with sensitive customer data masked.

## Release gate

Do not merge, deploy, or apply migrations to production until all required scenarios pass in staging, existing Ambassadors data is verified, and rollback/restore procedures are proven.

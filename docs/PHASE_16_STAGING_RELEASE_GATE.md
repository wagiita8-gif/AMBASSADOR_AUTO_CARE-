# Phase 16 — staging deployment and production-readiness gate

## Staging status

No dedicated staging Render service or staging PostgreSQL database exists in the connected Render workspace at this checkpoint. The workspace currently contains the existing NOVA services and the existing Ambassadors Auto Care API service; the latter is the live service and must not be repurposed as staging.

## Deployment prerequisites

1. Select a payment provider and configure its merchant account and callback credentials.
2. Configure SMTP and the public frontend URL for email verification and recovery.
3. Provision an isolated staging database (or a separately isolated Neon branch) and a separate staging API service. Confirm resource plan/cost before creation.
4. Apply migrations 001–007 to staging only, in order, after a verified backup/restore or synthetic seed.
5. Deploy `platform/multi-business-foundation` to staging, never to the live service.
6. Run the Phase 8 security checklist, Phase 9 reassignment checks, offline test plan, email tests and payment callback/reconciliation tests.
7. Verify original Ambassadors sign-in and all existing POS workflows remain intact.
8. Capture deploy IDs, migration checksums, database row-count comparisons, browser/network evidence and rollback rehearsal.
9. Obtain explicit approval before merging or deploying to production.

## Current gate

- No Render service or database has been created or changed for staging.
- No migrations have been applied to staging or production.
- No production deploy, PR merge, payment collection or paid-access restriction has occurred.
- A staging deployment is blocked pending provider choice, SMTP credentials, staging resource approval and confirmation of the target environment.

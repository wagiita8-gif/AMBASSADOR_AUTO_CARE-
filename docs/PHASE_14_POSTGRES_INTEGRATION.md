# Phase 14 — PostgreSQL integration and migration verification

## Implemented on development branch

- CI now starts an isolated PostgreSQL 16 service for every API test run.
- Validates migrations 005, 006 and 007 individually against minimal isolated fixtures.
- Runs the complete ordered migration chain 001–007 in a disposable schema with a synthetic Ambassadors seed account.
- Asserts that the original Ambassadors business is linked to its original shop, remains billing-exempt, retains the owner membership, and that existing accounts are grandfathered as email-verified.
- Asserts that invitation, staff approval/history, rate-limit, email-token, subscription-invoice and payment-event tables are present after migration.
- JavaScript syntax checks include the API server, business routes, billing routes, frontend auth, POS script and service worker.
- Unit tests cover pricing, reassignment validation, rate limiting, token generation/hashing, SMTP configuration and payment webhook signatures.

## CI boundary

These tests use synthetic data in an ephemeral PostgreSQL service. They do not prove production backup integrity, every API authorization branch, real SMTP delivery, real provider payment callbacks, or live offline sync across devices.

## Required staging verification

- Restore a verified masked backup or create fully synthetic businesses.
- Execute the 20 security scenarios in Phase 8 and the 12 staff reassignment scenarios.
- Exercise registration, staff approval, invitation redemption, archival and billing endpoints against PostgreSQL.
- Capture row counts and confirm no historical Ambassadors records were changed.
- Migration chain CI passing is necessary, not sufficient, for production rollout.

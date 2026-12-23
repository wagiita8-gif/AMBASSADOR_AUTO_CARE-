# Phase 12 — email verification and password recovery

## Implemented on development branch

- Adds migration 006 with email verification state, JWT auth-token versioning and hashed single-use account-action tokens.
- Existing users are backfilled as verified to preserve access; newly self-registered business owners must verify their email before login.
- Verification links expire after 24 hours. Resend verification is rate-limited and returns a generic response.
- Adds forgot-password and reset-password endpoints. Reset links expire after 30 minutes, are hashed at rest and consumed once.
- Successful password reset increments auth token version, invalidating all existing JWT sessions.
- SMTP delivery uses Nodemailer. Frontend handles verification links, password-reset links, resend and recovery.
- Staff and legacy owner accounts created through established owner-controlled flows inherit the verified database default.

## Required environment

- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
- `PUBLIC_APP_URL` — deployed POS frontend URL (HTTPS)
- Existing `JWT_SECRET` and recommended `RATE_LIMIT_SECRET`

## Verification still required

- Configure SMTP in staging and test actual delivery.
- Test expired, reused and malformed tokens.
- Confirm existing users can log in after migration.
- Confirm new owners cannot log in before verification.
- Test password reset, token single-use, and session invalidation.
- Migration 006 has not been applied to any database; no deployment occurred.

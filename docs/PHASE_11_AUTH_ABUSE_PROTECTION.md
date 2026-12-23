# Phase 11 — authentication abuse protection

## Implemented on development branch

- Adds a PostgreSQL-backed shared rate limiter so limits are consistent across multiple Render API instances.
- Login limits: 40 requests per IP and 8 per IP/email pair per 15 minutes.
- Registration limits: 5 requests per IP and 3 per IP/email pair per hour.
- Legacy owner setup limits: 5 requests per IP per hour.
- Uses HMAC-SHA256 pseudonymous keys; raw email addresses and IP addresses are not stored in the rate-limit table.
- Returns HTTP 429 with a Retry-After header when a bucket is exceeded.
- Fails closed with HTTP 503 if the shared limiter store cannot be reached.
- Sets Express trust proxy to one hop for client IP attribution. Confirm the actual ingress chain in staging before deployment.

## Migration

- Adds `api/migrations/005_auth_rate_limits.sql`.
- Depends on migrations 001–004 only because it is the next ordered additive migration; it creates a separate table and does not alter business data.
- Migration is not applied to staging or production.

## Automated tests

- Unit tests cover normal requests, over-limit responses, Retry-After, database-store failure and invalid configuration.
- A PostgreSQL integration test checks concurrent increments, exact limit enforcement, and reset after the window expires. It skips automatically when DATABASE_URL is not configured.
- CI validates the new migration on its disposable PostgreSQL service, then drops the test table.
- No production database, Render service, or deployment is changed.

## Remaining security work

- Email verification and account recovery.
- Abuse monitoring/alerting remains outstanding. Expired counters are deleted opportunistically after 48 hours as requests pass through the limiter.
- Verify proxy trust and forwarded-IP behaviour on staging.
- Integration tests with actual PostgreSQL and concurrent requests.
- Security review of authentication endpoints before public registration launch.

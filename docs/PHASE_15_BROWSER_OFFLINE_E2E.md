# Phase 15 — browser and offline end-to-end test foundation

## Implemented on development branch

- Adds Playwright Chromium smoke tests for:
  - New business registration showing verification-required state rather than creating an authenticated session.
  - Email verification query links posting the one-time token and removing it from the browser URL.
  - Password reset links showing the reset form, submitting the new password and displaying success.
- Adds Playwright to API development dependencies and runs browser tests in GitHub Actions.
- CI also checks JavaScript syntax and runs the API and PostgreSQL migration tests.

## Still requires staging/device testing

- Offline sale creation, reload persistence, reconnect replay and duplicate request handling.
- Branch/business switching while queued sales exist.
- IndexedDB isolation across multiple browser profiles/devices.
- Full POS regression: stock, purchases, expenses, cash, transfers, reports, returns and exports.
- Real mobile browser testing and service-worker upgrade behavior.

Use `docs/OFFLINE_MULTI_BRANCH_TEST_PLAN.md` as the evidence checklist. Do not claim the offline suite has passed until actual browser/device evidence is captured.

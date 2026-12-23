"use strict";

const crypto = require("crypto");

function createDbRateLimiter({ pool, secret, scope, maxRequests, windowMs, key }) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A database pool is required.");
  if (typeof secret !== "string" || secret.length < 32) throw new TypeError("A rate-limit secret of at least 32 characters is required.");
  if (typeof scope !== "string" || !scope.trim()) throw new TypeError("A rate-limit scope is required.");
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1) throw new TypeError("maxRequests must be a positive integer.");
  if (!Number.isSafeInteger(windowMs) || windowMs < 1000) throw new TypeError("windowMs must be at least 1000 milliseconds.");
  if (typeof key !== "function") throw new TypeError("A request key function is required.");

  let cleanupCounter = 0;

  return async function databaseRateLimit(req, res, next) {
    try {
      const rawKey = key(req);
      if (typeof rawKey !== "string" || !rawKey.trim()) {
        return res.status(400).json({ error: "Unable to validate this request." });
      }

      const keyHash = crypto.createHmac("sha256", secret)
        .update(scope + ":" + rawKey.trim().toLowerCase())
        .digest("hex");

      const result = await pool.query(
        `INSERT INTO api_rate_limits
           (scope, key_hash, window_started_at, request_count, updated_at)
         VALUES ($1, $2, NOW(), 1, NOW())
         ON CONFLICT (scope, key_hash) DO UPDATE SET
           request_count = CASE
             WHEN api_rate_limits.window_started_at <= NOW() - ($3::bigint * INTERVAL '1 millisecond')
             THEN 1 ELSE api_rate_limits.request_count + 1 END,
           window_started_at = CASE
             WHEN api_rate_limits.window_started_at <= NOW() - ($3::bigint * INTERVAL '1 millisecond')
             THEN NOW() ELSE api_rate_limits.window_started_at END,
           updated_at = NOW()
         RETURNING request_count,
           GREATEST(1, CEIL(EXTRACT(EPOCH FROM (
             window_started_at + ($3::bigint * INTERVAL '1 millisecond') - NOW()
           ))))::integer AS retry_after_seconds`,
        [scope, keyHash, windowMs]
      );

      const row = result.rows[0];
      if (!row) {
        return res.status(503).json({ error: "Request protection is temporarily unavailable. Please try again." });
      }
      if (Number(row.request_count) > maxRequests) {
        res.set("Retry-After", String(Math.max(1, Number(row.retry_after_seconds) || Math.ceil(windowMs / 1000))));
        return res.status(429).json({ error: "Too many attempts. Please wait before trying again." });
      }
      cleanupCounter += 1;
      if (cleanupCounter % 500 === 0) {
        pool.query("DELETE FROM api_rate_limits WHERE updated_at < NOW() - INTERVAL '48 hours'")
          .catch(error => console.error("Rate-limit cleanup failed:", error.message));
      }
      return next();
    } catch (error) {
      // Fail closed: if the shared limiter store is unavailable, do not expose
      // public authentication endpoints without their abuse controls.
      console.error("Database rate limiter unavailable:", error.message);
      return res.status(503).json({ error: "Request protection is temporarily unavailable. Please try again." });
    }
  };
}

module.exports = { createDbRateLimiter };

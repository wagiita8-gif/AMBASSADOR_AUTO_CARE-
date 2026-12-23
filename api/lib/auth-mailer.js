"use strict";
function createAuthMailer({ env = process.env, createTransport } = {}) {
  if (typeof createTransport !== "function") createTransport = require("nodemailer").createTransport;
  function getConfig() {
    const port = Number(env.SMTP_PORT || 587);
    if (!env.SMTP_HOST || !Number.isInteger(port) || port < 1 || port > 65535 ||
        !env.SMTP_USER || !env.SMTP_PASS || !env.SMTP_FROM) throw new Error("Email delivery is not configured.");
    return { host: env.SMTP_HOST, port, secure: port === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } };
  }
  async function send(message) {
    const transport = createTransport(getConfig());
    return transport.sendMail({ from: env.SMTP_FROM, ...message });
  }
  function publicAppUrl() {
    if (!env.PUBLIC_APP_URL) throw new Error("PUBLIC_APP_URL is not configured.");
    const url = new URL(env.PUBLIC_APP_URL);
    if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("PUBLIC_APP_URL must use HTTPS.");
    return url.toString().replace(/\/$/, "");
  }
  return { send, publicAppUrl };
}
module.exports = { createAuthMailer };

const { test, expect } = require("@playwright/test");
const path = require("path");

async function openAuth(page, query = "") {
  await page.route("https://pos.test/**", route => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><html><head></head><body><main class='app'></main></body></html>"
  }));
  await page.goto("https://pos.test/" + query);
  await page.addScriptTag({ path: path.resolve(__dirname, "../../auth.js") });
}

test("new business registration requires email verification", async ({ page }) => {
  await page.route("https://ambassador-auto-care.onrender.com/api/auth/register", route => route.fulfill({
    status: 202, contentType: "application/json",
    body: JSON.stringify({ verificationRequired: true, message: "Check your inbox to verify your email." })
  }));
  await openAuth(page);
  await page.locator("#showRegister").click();
  await page.locator("#registerBusinessName").fill("Test Auto Care");
  await page.locator("#registerBranchName").fill("Main Branch");
  await page.locator("#registerEmail").fill("owner@example.test");
  await page.locator("#registerPassword").fill("Long-Password-123!");
  await page.locator("#registerPasswordConfirm").fill("Long-Password-123!");
  await page.locator("#registerSubmit").click();
  await expect(page.locator("#authRegisterMessage")).toContainText("verify your email");
});

test("verification links are submitted and the query token is removed", async ({ page }) => {
  let submitted;
  await page.route("https://ambassador-auto-care.onrender.com/api/auth/verify-email", async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "Email verified. You can now sign in." }) });
  });
  await openAuth(page, "?verifyToken=" + "a".repeat(64));
  await expect.poll(() => submitted?.token).toBe("a".repeat(64));
  await expect(page.locator("#authMessage")).toContainText("Email verified");
  await expect(page).toHaveURL("https://pos.test/");
});

test("password reset links display the reset form and submit the new password", async ({ page }) => {
  let submitted;
  await page.route("https://ambassador-auto-care.onrender.com/api/auth/reset-password", async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message: "Password updated. Sign in with your new password." }) });
  });
  await openAuth(page, "?resetToken=" + "b".repeat(64));
  await expect(page.locator("#authResetForm")).toBeVisible();
  await page.locator("#authResetPassword").fill("New-Long-Password-456!");
  await page.locator("#authResetConfirm").fill("New-Long-Password-456!");
  await page.locator("#authResetForm button[type=submit]").click();
  await expect.poll(() => submitted?.token).toBe("b".repeat(64));
  expect(submitted.password).toBe("New-Long-Password-456!");
  await expect(page.locator("#authMessage")).toContainText("Password updated");
});

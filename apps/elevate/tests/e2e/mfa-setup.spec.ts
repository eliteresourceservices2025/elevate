import { expect, test } from "@playwright/test";
import { createEmployeeAccount, totp } from "./helpers";

// A phone often reloads the setup page when the person switches to the authenticator app and back.
test("reloading the setup page keeps the same code, and the first scan still signs in", async ({ page }) => {
  const account = await createEmployeeAccount("E2E", "Reload");
  await page.goto("/login");
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/mfa(\?|$)/);

  const key = page.locator("span.font-mono");
  await expect(key).toBeVisible();
  await expect(page.getByRole("img", { name: "QR code for your authenticator app" })).toBeVisible();
  const scanned = (await key.textContent())!.trim();

  await page.reload();
  await expect(key).toHaveText(scanned);

  await page.getByLabel("6-digit code").fill(totp(scanned));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL("**/dashboard");
});

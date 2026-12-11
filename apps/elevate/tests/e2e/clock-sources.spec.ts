import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { createEmployeeAccount, createHrAccount, signInEnrollingMfa } from "./helpers";

// Needs the local Supabase with migrations applied (0207, 0208).
// HR turns Jibble off for people on the ELEVATE clock, ticks the phase-out checklist and cleans up Jibble time that arrived after the switch.
// Set SHOTS_DIR to also save pictures of each tab.

test.use({ ...(process.env.MOBILE ? { viewport: { width: 390, height: 844 } } : {}), ...(process.env.DARK ? { colorScheme: "dark" as const } : {}) });

const shot = async (page: import("@playwright/test").Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: true });
};

test("HR turns Jibble off, ticks the checklist and removes Jibble time from after the switch", async ({ page }) => {
  test.setTimeout(180_000);
  const hr = await createHrAccount();
  const stamp = Date.now().toString(36);
  const waiting = await createEmployeeAccount("Waiting", `Switch${stamp}`);
  const cleaned = await createEmployeeAccount("Leftover", `Time${stamp}`);

  const sql = postgres(process.env.DATABASE_URL_DIRECT!, { prepare: false, onnotice: () => {} });
  try {
    const [u] = await sql<{ id: string }[]>`select id from core.users where lower(email) = ${hr.email.toLowerCase()}`;
    for (const [p, tag] of [[waiting, "w"], [cleaned, "c"]] as const) await sql`insert into time.jibble_people (employee_id, jibble_person_id, matched_by) values (${p.employeeId}, ${`e2e-${tag}-${stamp}`}, 'manual')`;
    // "Leftover" was switched two hours ago and Jibble still produced an entry after that.
    await sql`insert into time.jibble_retirement (employee_id, retired, reason, set_by, set_at) values (${cleaned.employeeId}, true, 'switched', ${u.id}, now() - interval '2 hours')`;
    await sql`insert into time.clock_events (employee_id, type, occurred_at, source, jibble_entry_id) values (${cleaned.employeeId}, 'clock_in', now() - interval '1 hour', 'jibble', ${`e2e-entry-${stamp}`})`;
  } finally {
    await sql.end();
  }

  await signInEnrollingMfa(page, hr);
  await page.goto("/clock-sources");
  await expect(page.getByRole("heading", { name: "Clock sources", level: 1 })).toBeVisible();
  const waitingRow = page.getByRole("row", { name: new RegExp(`Switch${stamp}`) });
  await expect(waitingRow.getByText("Jibble not off yet")).toBeVisible();
  await shot(page, "01-phase-out");

  await page.getByRole("button", { name: /^Turn Jibble off for \d+/ }).click();
  await page.getByRole("button", { name: "Turn Jibble off", exact: true }).click();
  await expect(waitingRow.getByText("Off: remove in Jibble")).toBeVisible({ timeout: 30_000 });

  await waitingRow.getByLabel("Removed in Jibble").click();
  await expect(waitingRow.getByText("Off: uninstall the app")).toBeVisible();
  await waitingRow.getByLabel("App uninstalled").click();
  await expect(waitingRow.getByText("Done")).toBeVisible();
  await shot(page, "02-phase-out-done");

  await page.getByRole("link", { name: "Cleanup" }).click();
  const row = page.getByRole("row", { name: new RegExp(`Time${stamp}`) });
  await expect(row.getByText("1 entry")).toBeVisible();
  await shot(page, "03-cleanup");
  await row.getByRole("button", { name: "Remove Jibble time" }).click();
  await page.getByRole("button", { name: "Remove Jibble time", exact: true }).click();
  await expect(page.getByRole("row", { name: new RegExp(`Time${stamp}`) })).toHaveCount(0, { timeout: 30_000 });

  await page.getByRole("link", { name: "Hours from Jibble" }).click();
  await expect(page.getByText("Jibble clock", { exact: false }).first()).toBeVisible();
  await shot(page, "04-hours");
  await page.getByRole("link", { name: "Connection and calls" }).click();
  await expect(page.getByRole("button", { name: "Test connection" })).toBeVisible();
  await shot(page, "05-connection");

  // The old address still works.
  await page.goto("/jibble");
  await expect(page).toHaveURL(/\/clock-sources/);
});

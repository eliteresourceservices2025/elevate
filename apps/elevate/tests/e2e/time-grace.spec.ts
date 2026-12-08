import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { createEmployeeAccount, hydrated, signInEnrollingMfa } from "./helpers";

// Needs the local Supabase with migrations applied. Grace and billable timesheets (2026-12-07): a clock-in a few minutes after the shift
// starts is on time, the finish moves by the same minutes, leaving early asks first, and My time keeps the real clicks behind "Actual".
// E2E_SHOTS=<folder> also saves screenshots.

const hhmm = (offsetMs: number) => new Date(Date.now() + offsetMs).toLocaleTimeString("en-GB", { timeZone: "America/Phoenix", hour: "2-digit", minute: "2-digit", hour12: false });
const phoenixHour = () => Number(new Date().toLocaleString("en-GB", { timeZone: "America/Phoenix", hour: "2-digit", hour12: false }));
const slow = { timeout: 30_000 };

/** A shift that started 3 minutes ago and ends in three hours, every day. */
async function shiftStartedJustNow(employeeId: string) {
  const sql = postgres(process.env.DATABASE_URL_DIRECT!, { prepare: false, onnotice: () => {} });
  try {
    await sql`insert into time.schedules (employee_id, effective_from, start_time, end_time, weekdays, break_minutes, zone)
      values (${employeeId}, current_date - 5, ${hhmm(-3 * 60_000)}, ${hhmm(3 * 3_600_000)}, array[1,2,3,4,5,6,7]::smallint[], 30, 'America/Phoenix')`;
  } finally {
    await sql.end();
  }
}

test("a start within grace moves the finish, leaving early asks first, and the real clicks stay behind Actual", async ({ browser }) => {
  test.skip(phoenixHour() < 1 || phoenixHour() >= 20, "The shift would cross midnight Phoenix time.");
  test.setTimeout(240_000);
  const va = await createEmployeeAccount("Grace", `Clock${Date.now()}`);
  await shiftStartedJustNow(va.employeeId);

  const page = await (await browser.newContext()).newPage();
  const shot = async (name: string) => {
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
  };
  await signInEnrollingMfa(page, va);
  await page.goto("/attendance");
  await (await hydrated(page.getByRole("button", { name: "Clock in" }))).click();

  await expect(page.getByText(/^Finish at \d/).first()).toBeVisible(slow);
  const today = page.getByRole("region", { name: "Today" });
  await expect(today.getByText("Counting from")).toBeVisible(slow);
  await expect(today.getByText(/on time/)).toBeVisible();
  await expect(today.getByText(/\+\d min added/)).toBeVisible();
  await shot("1-today-light");

  await page.getByRole("button", { name: "Clock out" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Clock out early?" });
  await expect(confirm).toContainText("as leaving early");
  await shot("2-leaving-early");
  await confirm.getByRole("button", { name: "Keep working" }).click();
  await expect(confirm).toBeHidden();

  await page.getByRole("button", { name: "Clock out" }).click();
  await confirm.getByRole("button", { name: "Clock out anyway" }).click();
  await (await hydrated(page.getByRole("button", { name: "Skip" }))).click();

  const actual = page.getByRole("button", { name: /^Actual times/ }).first();
  await expect(actual).toBeVisible(slow);
  await (await hydrated(actual)).click();
  await expect(page.getByText(/^Clocked in \d.*, out \d/)).toBeVisible();
  await shot("3-actual");
  await page.keyboard.press("Escape");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(page.getByRole("region", { name: "Today" })).toBeVisible(slow);
  await shot("4-today-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Clock in" })).toBeVisible();
  await shot("5-phone-dark");
});

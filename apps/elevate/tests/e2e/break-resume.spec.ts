import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { createEmployeeAccount, hydrated, signInEnrollingMfa } from "./helpers";

// Needs the local Supabase with migrations applied. A break ended early is finished first (owner decision 2026-12-08).

test("after 5 minutes of a 15 minute break, the menu offers the other 10", async ({ browser }) => {
  test.setTimeout(240_000);
  const va = await createEmployeeAccount("Bea", `Break${Date.now()}`);
  const sql = postgres(process.env.DATABASE_URL_DIRECT!, { prepare: false, onnotice: () => {} });
  try {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    await sql`insert into time.clock_events (employee_id, type, occurred_at) values (${va.employeeId}, 'clock_in', ${ago(30)})`;
    await sql`insert into time.clock_events (employee_id, type, occurred_at, planned_break_minutes) values (${va.employeeId}, 'break_start', ${ago(20)}, 15)`;
    await sql`insert into time.clock_events (employee_id, type, occurred_at) values (${va.employeeId}, 'break_end', ${ago(15)})`;

    const page = await (await browser.newContext()).newPage();
    await signInEnrollingMfa(page, va);
    await (await hydrated(page.getByRole("button", { name: "Break", exact: true }))).click();
    const menu = page.getByRole("menu", { name: "Choose a break" });
    await expect(menu.getByRole("menuitem", { name: "30 minutes", exact: true })).toBeVisible();
    await menu.getByRole("menuitem", { name: "15 minutes · 10 min left" }).click();

    await expect(page.getByText("Break started.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Break left")).toBeVisible();
    await expect(page.getByText(/^0:(10:00|09:\d\d)$/)).toBeVisible();
  } finally {
    await sql.end();
  }
});

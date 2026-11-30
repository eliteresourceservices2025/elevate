import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { createEmployeeAccount, createHrAccount, hydrated, signInEnrollingMfa, waitForHydration, attachClientApproval } from "./helpers";

// Needs the local Supabase with migrations applied. The dashboard adapts to a person's roles; the search follows their access.

test("a person with two roles gets both views and the buttons for each", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await (await browser.newContext()).newPage();
  const account = await createEmployeeAccount("Dual", `Roles${Date.now().toString(36)}`, { roles: ["super_admin", "team_lead"] });
  await signInEnrollingMfa(page, account);

  await expect(page.getByRole("heading", { level: 1, name: /Good (morning|afternoon|evening)|Working late/ })).toContainText("Dual");
  const views = page.getByRole("navigation", { name: "Dashboard view" });
  await expect(views.getByRole("link", { name: "Admin" })).toHaveAttribute("aria-current", "page");
  await expect(views.getByRole("link", { name: "My team" })).toBeVisible();
  await expect(views.getByRole("link", { name: "My work" })).toBeVisible();
  await expect(page.getByRole("region", { name: "System health" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add person" })).toBeVisible();

  // The team view leads with the lead's own buttons; the choice survives a reload.
  await views.getByRole("link", { name: "My team" }).click();
  await expect(views.getByRole("link", { name: "My team" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Review hours" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add person" })).toHaveCount(0);
  await page.goto("/dashboard");
  await expect(views.getByRole("link", { name: "My team" })).toHaveAttribute("aria-current", "page");
});

test("a plain employee sees one view, no HR buttons, and no manager numbers", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(page, await createEmployeeAccount("Plain", `Worker${Date.now().toString(36)}`));

  await expect(page.getByRole("navigation", { name: "Dashboard view" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Request time off" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add person" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Key numbers" })).toHaveCount(0);
});

test("search finds pages and people with Ctrl+K, and an employee never gets applicants", async ({ browser }) => {
  test.setTimeout(150_000);
  // A person made just for this test, so it does not depend on what else is in the local database
  const findable = `Findable${Date.now().toString(36)}`;
  await createEmployeeAccount("Seek", findable);
  const hr = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(hr, await createHrAccount());

  await waitForHydration(hr, 'button[aria-label="Search"]');
  await hr.keyboard.press("Control+k");
  const box = hr.getByRole("combobox", { name: "Search" });
  await expect(box).toBeFocused();
  await box.fill("org ch");
  await expect(hr.getByRole("option", { name: /Org chart/ })).toBeVisible({ timeout: 15_000 });
  await box.fill(findable);
  await expect(hr.getByRole("group", { name: "People" }).getByRole("option").first()).toBeVisible({ timeout: 15_000 });
  await hr.keyboard.press("Enter");
  await hr.waitForURL(/\/people\//);

  const emp = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(emp, await createEmployeeAccount("Finder", `Search${Date.now().toString(36)}`));
  await waitForHydration(emp, 'button[aria-label="Search"]');
  await emp.keyboard.press("Control+k");
  await emp.getByRole("combobox", { name: "Search" }).fill("a");
  await expect(emp.getByText("Type at least two letters.")).toBeVisible();
  await emp.getByRole("combobox", { name: "Search" }).fill(findable);
  // A contractor has no name search (owner decision 2026-11-24), so the person HR just found is not found here
  await expect(emp.getByText("Nothing found.")).toBeVisible({ timeout: 15_000 });
  await expect(emp.getByRole("group", { name: "People" })).toHaveCount(0);
  await expect(emp.getByRole("group", { name: "Applicants" })).toHaveCount(0);
  await expect(emp.getByRole("group", { name: "Equipment" })).toHaveCount(0);
});

test("a lead decides a request from the dashboard queue; declining needs a reason", async ({ browser }) => {
  test.setTimeout(240_000);
  const stamp = Date.now();
  const lead = await createEmployeeAccount("Lena", `Lead${stamp}`, { roles: ["team_lead"] });
  const employee = await createEmployeeAccount("Eddie", `Asks${stamp}`, { managerId: lead.employeeId });

  // Two working days a few weeks out that no holiday touches, and two prize days awarded last week
  const sql = postgres(process.env.DATABASE_URL_DIRECT!, { prepare: false, onnotice: () => {} });
  const days: string[] = [];
  try {
    const holidays = new Set((await sql<{ date: string }[]>`select date::text as date from time.holidays`).map((h) => h.date));
    let d = new Date(Date.now() + 21 * 86_400_000);
    while (days.length < 2) {
      const iso = d.toISOString().slice(0, 10);
      if ([2, 3, 4].includes(d.getUTCDay()) && !holidays.has(iso)) days.push(iso);
      d = new Date(d.getTime() + 86_400_000);
    }
    await sql`
      insert into time.leave_ledger (employee_id, leave_type_id, entry_type, days, effective_on, reason)
      select ${employee.employeeId}, id, 'award', 2, current_date - 7, 'E2E prize' from time.leave_types where slug = 'prize_day'`;
  } finally {
    await sql.end();
  }

  const empPage = await (await browser.newContext()).newPage();
  const leadPage = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(empPage, employee);
  await signInEnrollingMfa(leadPage, lead);

  for (const day of days) {
    await empPage.goto("/time-off?tab=requests");
    await (await hydrated(empPage.getByRole("button", { name: "Request time off" }))).click(); // the form opens in a modal
    await waitForHydration(empPage, "#rq-start");
    await empPage.getByLabel("First day").fill(day);
    await expect(empPage.getByText("This uses 1 day")).toBeVisible();
    await empPage.getByLabel("Note (optional)").fill("Dashboard test");
    await attachClientApproval(empPage);
    await empPage.getByRole("button", { name: "Send request" }).click();
    await expect(empPage.getByText("Request sent.")).toBeVisible();
  }

  await leadPage.goto("/dashboard");
  await expect(leadPage.getByRole("region", { name: "Needs your decision" })).toContainText(`Asks${stamp}`);
  await leadPage.goto("/approvals");
  const queue = leadPage.getByRole("region", { name: "Routine approval inbox" });
  const rows = queue.getByRole("listitem").filter({ hasText: `Asks${stamp}` });
  await expect(rows).toHaveCount(2);

  // Approve one right here
  await waitForHydration(leadPage, 'button[aria-label="Search"]');
  await rows.first().getByRole("button", { name: "Approve" }).click();
  await expect(leadPage.getByText("Approved.").first()).toBeVisible();
  await expect(rows).toHaveCount(1);

  // Decline needs a reason before the button works
  await rows.first().getByRole("button", { name: "Decline" }).click();
  const dialog = leadPage.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Decline" })).toBeDisabled();
  await dialog.getByLabel("Reason").fill("Coverage is short that day.");
  await dialog.getByRole("button", { name: "Decline" }).click();
  await expect(leadPage.getByText("Declined.").first()).toBeVisible();
  await expect(rows).toHaveCount(0);

  // Leave the shared local database as found: the approved first step would otherwise wait for HR forever and crowd the approvals list that other tests read.
  const cleanup = postgres(process.env.DATABASE_URL_DIRECT!, { prepare: false, onnotice: () => {} });
  try {
    await cleanup`update time.leave_requests set status = 'cancelled', cancelled_at = now(), cancel_reason = 'e2e cleanup' where employee_id = ${employee.employeeId} and status in ('pending_lead', 'pending_hr')`;
  } finally {
    await cleanup.end();
  }
});

test("the management panels show for HR and never for a plain employee", async ({ browser }) => {
  test.setTimeout(150_000);
  const hr = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(hr, await createHrAccount());
  await expect(hr.getByRole("region", { name: "Risks", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(hr.getByRole("region", { name: "Onboarding and offboarding" })).toBeVisible();
  await expect(hr.getByRole("region", { name: "Who is out" })).toBeVisible();
  await expect(hr.getByRole("region", { name: "Needs attention" })).toBeVisible();

  const emp = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(emp, await createEmployeeAccount("Plain", `Panels${Date.now().toString(36)}`));
  await expect(emp.getByRole("region", { name: "Who is out" })).toBeVisible({ timeout: 20_000 });
  for (const name of ["Early warnings", "Onboarding and offboarding", "Workforce overview", "Approval queue"]) await expect(emp.getByRole("region", { name })).toHaveCount(0);
});

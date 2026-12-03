import { mkdirSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { createEmployeeAccount, endPayLinesOf, pickFreePayrollPeriod, signInEnrollingMfa, waitForHydration } from "./helpers";

// Needs the local Supabase with migrations applied. Invented people only. The Payment section of an approved run (owner decision
// 2026-12-03): the internal team paid per FTE on its own list with its own Remitly file, and each payment's bank status (Pending,
// Cleared, Failed with a reason, then Pay again). Screenshots go to test-results/payment-status.
test("payment: two lists, bank status colours, a failure and pay again", async ({ browser }) => {
  test.setTimeout(420_000);
  mkdirSync("test-results/payment-status", { recursive: true });
  const stamp = Date.now().toString(36);
  const admin = await createEmployeeAccount("Sam", `Admin${stamp}`, { roles: ["super_admin"] });
  const preparer = await createEmployeeAccount("Pia", `Preparer${stamp}`);
  const approver = await createEmployeeAccount("Ari", `Approver${stamp}`);
  const va = await createEmployeeAccount("Vera", `Contractor${stamp}`);
  const team = await createEmployeeAccount("Ivan", `Internal${stamp}`);
  const period = await pickFreePayrollPeriod();
  const open = async () => (await (await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true })).newPage());
  const a = await open();
  const p = await open();
  const r = await open();
  await signInEnrollingMfa(a, admin);
  await signInEnrollingMfa(p, preparer);
  await signInEnrollingMfa(r, approver);
  try {
    for (const [who, level] of [[preparer, "Preparer"], [approver, "Approver"]] as const) {
      await a.goto("/settings/payroll-access");
      await a.locator("#payroll-access-filter").fill(who.email);
      await a.getByRole("row").filter({ hasText: who.email }).getByRole("combobox").selectOption({ label: level });
      await expect(a.getByText("Payroll access updated.")).toBeVisible();
    }

    const add = async (last: string, fill: (page: Page) => Promise<void>) => {
      await p.goto("/payroll/rates");
      await p.getByRole("button", { name: "Add contractor" }).click();
      await waitForHydration(p, "#add-person");
      await p.locator("#add-person").selectOption(await p.locator("#add-person option", { hasText: last }).getAttribute("value"));
      await fill(p);
      await p.getByRole("dialog").getByText("Pick another date").click();
      await p.locator("#add-from").fill(period.start);
      await p.getByRole("dialog").getByRole("button", { name: "Add contractor" }).click();
      await expect(p.getByText("Rate added.")).toBeVisible();
    };
    await add(`Contractor${stamp}`, async (page) => {
      await page.locator("#add-monthly").fill("20,000.00");
      await page.locator("#add-fte").selectOption("1");
    });
    await add(`Internal${stamp}`, async (page) => {
      await page.locator("#add-basis").selectOption("per_fte");
      await page.locator("#add-per-fte").fill("1,500.00");
    });

    await p.goto("/payroll");
    await p.getByRole("button", { name: "New run" }).click();
    await waitForHydration(p, "#run-start");
    await p.locator("#run-start").fill(period.start);
    await p.locator("#run-end").fill(period.end);
    await p.getByRole("button", { name: "Create run" }).click();
    await p.waitForURL(/\/payroll\/[0-9a-f-]{36}$/);
    const runUrl = p.url();
    await p.getByRole("button", { name: "Send for review" }).click();
    await expect(p.getByText("Sent for review. The Approvers have been told.")).toBeVisible();
    await r.goto(runUrl);
    await r.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(r.getByText("Run approved.").first()).toBeVisible();

    // Two lists, each with its own counts and its own Remitly file.
    await p.goto(runUrl);
    const payment = p.getByRole("region", { name: "Payment" });
    const contractors = payment.getByRole("region", { name: "Contractors" });
    const internal = payment.getByRole("region", { name: "Internal team (paid per FTE)" });
    await expect(contractors.getByRole("row").filter({ hasText: `Contractor${stamp}` })).toHaveCount(1);
    await expect(internal.getByRole("row").filter({ hasText: `Internal${stamp}` })).toHaveCount(1);
    await expect(contractors.getByRole("row").filter({ hasText: `Internal${stamp}` })).toHaveCount(0);
    await expect(payment.getByRole("button", { name: "Download Remitly list" })).toHaveCount(0);
    const [teamFile] = await Promise.all([p.waitForEvent("download"), internal.getByRole("button", { name: "Download internal team list" }).click()]);
    expect(teamFile.suggestedFilename()).toContain("internal-team");
    const teamCsv = readFileSync((await teamFile.path())!, "utf8");
    expect(teamCsv).toContain(`Internal${stamp}`);
    expect(teamCsv).not.toContain(`Contractor${stamp}`);
    const [vaFile] = await Promise.all([p.waitForEvent("download"), contractors.getByRole("button", { name: "Download contractors list" }).click()]);
    expect(readFileSync((await vaFile.path())!, "utf8")).not.toContain(`Internal${stamp}`);

    // Mark both paid: each starts Pending (yellow).
    const markPaid = async (section: typeof contractors, who: { employeeId: string }, last: string, ref: string, usd: string) => {
      await section.getByRole("row").filter({ hasText: last }).getByRole("button", { name: "Mark paid" }).click();
      await waitForHydration(p, `#ref-${who.employeeId}`);
      await p.locator(`#ref-${who.employeeId}`).fill(ref);
      await p.locator(`#usd-${who.employeeId}`).fill(usd);
      await p.getByRole("dialog").getByRole("button", { name: "Mark paid" }).click();
      await expect(p.getByText("Payment recorded.").first()).toBeVisible();
      await expect(p.getByRole("dialog")).toHaveCount(0);
    };
    await markPaid(contractors, va, `Contractor${stamp}`, `E2E-VA-${stamp}`, "351.66");
    await markPaid(internal, team, `Internal${stamp}`, `E2E-TEAM-${stamp}`, "75.00");
    const pill = (section: typeof contractors, last: string) => section.getByRole("row").filter({ hasText: last }).getByRole("button", { name: /^At the bank: / });
    await expect(pill(contractors, `Contractor${stamp}`)).toHaveAccessibleName(/^At the bank: Pending/);

    // Cleared (green) for the contractor; Failed (red) with a reason for the internal team member.
    await pill(contractors, `Contractor${stamp}`).click();
    await p.getByRole("menuitem", { name: "Cleared" }).click();
    await expect(p.getByText("Bank status saved.").first()).toBeVisible();
    await expect(pill(contractors, `Contractor${stamp}`)).toHaveAccessibleName(/^At the bank: Cleared/);
    await pill(internal, `Internal${stamp}`).click();
    await p.getByRole("menuitem", { name: "Failed…" }).click();
    await p.getByRole("dialog").getByLabel("What happened (optional)").fill("Account closed");
    await p.getByRole("dialog").getByRole("button", { name: "Mark as failed" }).click();
    await expect(p.getByRole("dialog")).toHaveCount(0);
    const teamRow = internal.getByRole("row").filter({ hasText: `Internal${stamp}` });
    await expect(teamRow).toContainText("Failed: Account closed");
    await expect(payment).toContainText("1 payment failed.");
    await expect(contractors).toContainText("1 of 1 paid · 1 cleared");
    await expect(internal).toContainText("1 of 1 paid · 1 failed");
    // The colours come from the status tokens: green, yellow and red surfaces.
    const bg = async (l: ReturnType<typeof pill>) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await bg(pill(contractors, `Contractor${stamp}`))).not.toBe(await bg(pill(internal, `Internal${stamp}`)));
    await payment.scrollIntoViewIfNeeded();
    await p.screenshot({ path: "test-results/payment-status/light.png", fullPage: true });
    await p.emulateMedia({ colorScheme: "dark" });
    await p.screenshot({ path: "test-results/payment-status/dark.png", fullPage: true });
    await p.emulateMedia({ colorScheme: "light" });

    // Pay again: a new payment with an empty form, which starts Pending; the reason goes away.
    await teamRow.getByRole("button", { name: "Pay again" }).click();
    await waitForHydration(p, `#ref-${team.employeeId}`);
    await expect(p.locator(`#ref-${team.employeeId}`)).toHaveValue("");
    await p.locator(`#ref-${team.employeeId}`).fill(`E2E-TEAM2-${stamp}`);
    await p.getByRole("dialog").getByRole("button", { name: "Mark paid" }).click();
    await expect(p.getByText("Payment recorded.").first()).toBeVisible();
    await expect(pill(internal, `Internal${stamp}`)).toHaveAccessibleName(/^At the bank: Pending/);
    await expect(teamRow).not.toContainText("Account closed");
    await expect(teamRow).toContainText(`E2E-TEAM2-${stamp}`);
    await expect(p.getByText("Everyone on this run is paid.")).toBeVisible();

    // On a phone the tables are cards and the pill still works.
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(runUrl);
    await expect(pill(contractors, `Contractor${stamp}`)).toBeVisible();
    await contractors.scrollIntoViewIfNeeded();
    await p.screenshot({ path: "test-results/payment-status/phone.png", fullPage: false });
  } finally {
    for (const w of [va, team]) await endPayLinesOf(w.employeeId);
  }
});

import { expect, test } from "@playwright/test";
import { createEmployeeAccount, endPayLinesOf, pickFreePayrollPeriod, signInEnrollingMfa, waitForHydration } from "./helpers";

// Needs the local Supabase with migrations applied. Invented people only. A workday of 7.5 hours can be typed on a rate (the box used to take
// whole numbers only), the Rates tab shows it as 7.5, and a value that is not a whole or quarter hour is refused by the box.
test("hours per day on a rate takes 7.5", async ({ browser }) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const admin = await createEmployeeAccount("Sam", `Admin${stamp}`, { roles: ["super_admin"] });
  const preparer = await createEmployeeAccount("Pia", `Preparer${stamp}`);
  const worker = await createEmployeeAccount("Hal", `Half${stamp}`);
  const period = await pickFreePayrollPeriod();
  const a = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signInEnrollingMfa(a, admin);
  await signInEnrollingMfa(p, preparer);
  try {
    await a.goto("/settings/payroll-access");
    await a.locator("#payroll-access-filter").fill(preparer.email);
    await a.getByRole("row").filter({ hasText: preparer.email }).getByRole("combobox").selectOption({ label: "Preparer" });
    await expect(a.getByText("Payroll access updated.")).toBeVisible();

    await p.goto("/payroll/rates");
    await p.getByRole("button", { name: "Add contractor" }).click();
    await waitForHydration(p, "#add-person");
    await p.locator("#add-person").selectOption(await p.locator("#add-person option", { hasText: `Half${stamp}` }).getAttribute("value"));
    await p.locator("#add-monthly").fill("22,000.00");
    await p.getByRole("dialog").getByText("Pick another date").click();
    await p.locator("#add-from").fill(period.start);
    await p.getByRole("dialog").getByText(/^More options/).click();

    const hours = p.locator("#add-hours");
    await expect(hours).toHaveAttribute("step", "0.25");
    await hours.fill("7.3"); // not a whole or quarter hour: the browser's own check stops it
    expect(await hours.evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(false);
    await hours.fill("7.5");
    expect(await hours.evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(true);
    await p.getByRole("dialog").getByRole("button", { name: "Add contractor" }).click();
    await expect(p.getByText("Rate added.")).toBeVisible();

    await p.goto("/payroll/rates");
    await p.getByLabel("Find a person, client or alias").fill(`Half${stamp}`);
    await expect(p.getByRole("row").filter({ hasText: `Half${stamp}` })).toContainText("7.5 hours a day");
  } finally {
    await endPayLinesOf(worker.employeeId);
    await a.context().close();
    await p.context().close();
  }
});

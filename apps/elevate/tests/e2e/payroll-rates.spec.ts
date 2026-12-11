import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { createEmployeeAccount, createTestClientRecord, endPayLinesOf, signInEnrollingMfa, waitForHydration } from "./helpers";

// Needs the local Supabase with migrations applied. Invented people only. The Rates tab without date boxes: add a contractor (the cutoff being
// prepared is chosen for you), update the rate, stop paying, remove a rate that was added by mistake, and the notice that points to
// "Update rate" instead of an error when the same job is added twice.

const SHOTS = "test-results/rates";

async function setLevel(page: Page, email: string, level: "Preparer" | "Approver") {
  await page.goto("/settings/payroll-access");
  await page.locator("#payroll-access-filter").fill(email);
  const row = page.getByRole("row").filter({ hasText: email });
  await expect(row).toHaveCount(1);
  await row.getByRole("combobox").selectOption({ label: level });
  await expect(page.getByText("Payroll access updated.")).toBeVisible();
}

test("payroll rates: add a contractor, update the rate, stop paying, remove a mistake", async ({ browser }) => {
  test.setTimeout(300_000);
  mkdirSync(SHOTS, { recursive: true });
  const stamp = Date.now().toString(36);
  const admin = await createEmployeeAccount("Sam", `Admin${stamp}`, { roles: ["super_admin"] });
  const preparer = await createEmployeeAccount("Pia", `Preparer${stamp}`);
  const ann = await createEmployeeAccount("Rate", `Ann${stamp}`);
  const bob = await createEmployeeAccount("Rate", `Bob${stamp}`);
  const cat = await createEmployeeAccount("Rate", `Cat${stamp}`);

  const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const a = await adminCtx.newPage();
  const p = await ctx.newPage();
  await signInEnrollingMfa(a, admin);
  await signInEnrollingMfa(p, preparer);

  const rowOf = (last: string) => p.getByRole("row").filter({ hasText: last });
  const add = async (last: string, rate: string) => {
    await p.goto("/payroll/rates");
    await p.getByRole("button", { name: "Add contractor" }).click();
    await waitForHydration(p, "#add-person");
    const option = p.locator("#add-person option", { hasText: last });
    await p.locator("#add-person").selectOption(await option.getAttribute("value"));
    await p.locator("#add-monthly").fill(rate);
    return p.getByRole("dialog");
  };

  try {
    await setLevel(a, preparer.email, "Preparer");

    // ---- Add: the cutoff being prepared is already chosen, and there is no date box in the way ----
    let dialog = await add(`Ann${stamp}`, "25,000.00");
    await expect(dialog.getByRole("radio", { name: /\(being prepared\)/ })).toBeChecked();
    await expect(dialog.getByLabel("Starts on")).toHaveCount(0);
    await p.screenshot({ path: `${SHOTS}/1-add-contractor.png` });
    await dialog.getByRole("button", { name: "Add contractor" }).click();
    await expect(p.getByText("Rate added.")).toBeVisible();
    await expect(rowOf(`Ann${stamp}`)).toContainText("25,000.00");

    // ---- The same job twice: a notice that points to Update rate, and the button is off (no server error) ----
    dialog = await add(`Ann${stamp}`, "26,000.00");
    await expect(dialog.getByText(/already has a rate for/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Add contractor" })).toBeDisabled();
    await p.keyboard.press("Escape");

    // ---- Update rate ----
    await p.goto("/payroll/rates");
    await rowOf(`Ann${stamp}`).getByRole("button", { name: "Update rate" }).click();
    dialog = p.getByRole("dialog");
    await expect(dialog.getByText(/Current rate: .*25,000.00/)).toBeVisible();
    await dialog.getByLabel("New monthly rate (pesos)").fill("27,500.00");
    await expect(dialog.getByRole("radio", { name: /\(being prepared\)/ })).toBeChecked();
    await p.screenshot({ path: `${SHOTS}/2-update-rate.png` });
    await dialog.getByRole("button", { name: "Update rate" }).click();
    await expect(p.getByText("Rate updated.")).toBeVisible();
    await expect(rowOf(`Ann${stamp}`)).toContainText("27,500.00");
    await expect(rowOf(`Ann${stamp}`)).not.toContainText("25,000.00");

    // ---- Stop paying ----
    await rowOf(`Ann${stamp}`).getByRole("button", { name: /^More for/ }).click();
    await p.getByRole("menuitem", { name: "Stop paying" }).click();
    dialog = p.getByRole("dialog");
    await expect(dialog.getByRole("radio", { name: /\(being prepared\)/ })).toBeChecked();
    await p.screenshot({ path: `${SHOTS}/3-stop-paying.png` });
    await dialog.getByRole("button", { name: "Stop paying" }).click();
    await expect(p.getByText(/Stopped\./)).toBeVisible();
    await p.goto("/payroll/rates?ended=1");
    await expect(rowOf(`Ann${stamp}`)).toContainText(/Stop(s|ped) after/);

    // ---- Remove a rate added by mistake: it disappears from the list ----
    dialog = await add(`Bob${stamp}`, "30,000.00");
    await dialog.getByRole("button", { name: "Add contractor" }).click();
    await expect(p.getByText("Rate added.")).toBeVisible();
    await expect(rowOf(`Bob${stamp}`)).toHaveCount(1);
    await rowOf(`Bob${stamp}`).getByRole("button", { name: /^More for/ }).click();
    await p.getByRole("menuitem", { name: /^Remove/ }).click();
    await p.getByRole("dialog").getByRole("button", { name: "Remove this rate" }).click();
    await expect(p.getByText("Rate removed.")).toBeVisible();
    await expect(rowOf(`Bob${stamp}`)).toHaveCount(0);
    await p.goto("/payroll/rates?ended=1");
    await expect(rowOf(`Bob${stamp}`)).toHaveCount(0);

    // ---- A stopped rate that was never paid can be removed from the stopped list, one by one ----
    await p.goto("/payroll/rates?ended=1");
    await expect(rowOf(`Ann${stamp}`)).toHaveCount(1);
    await rowOf(`Ann${stamp}`).getByRole("button", { name: "Remove", exact: true }).click();
    await p.getByRole("dialog").getByRole("button", { name: "Remove this rate" }).click();
    await expect(p.getByText("Rate removed.")).toBeVisible();
    await expect(rowOf(`Ann${stamp}`)).toHaveCount(0);
    // The bulk dialog counts first (it is not applied here: other stopped rates in this database are not ours to remove).
    await p.getByRole("button", { name: "Remove stopped rates" }).click();
    await expect(p.getByRole("dialog").getByText(/stopped rates? will be removed|No stopped rates to remove/)).toBeVisible();
    await p.keyboard.press("Escape");

    // ---- Doubled rates are tidied automatically: the same client with two aliases, the older one is taken away, and Restore brings it back ----
    await p.goto("/payroll/rates");
    for (const alias of ["Front desk", "Billing"]) {
      dialog = await add(`Cat${stamp}`, "21,000.00");
      await p.locator("#add-client").selectOption({ index: 1 });
      await dialog.getByText("More options").click();
      await p.locator("#add-alias").fill(alias);
      await dialog.getByRole("button", { name: "Add contractor" }).click();
      await expect(p.getByText("Rate added.")).toBeVisible();
    }
    // The page tidies the doubled rate by itself and says so; only the newest rate is left in the list.
    await expect(p.getByText(/Removed \d+ doubled rates? automatically/)).toBeVisible();
    await expect(rowOf(`Cat${stamp}`)).toHaveCount(1);
    await p.getByRole("button", { name: "Removed rates" }).click();
    dialog = p.getByRole("dialog");
    const ours = dialog.getByRole("listitem").filter({ hasText: `Cat${stamp}` });
    await expect(ours).toHaveCount(1);
    await expect(ours).toContainText("Front desk");
    await p.screenshot({ path: `${SHOTS}/5-removed.png` });
    await ours.getByRole("button", { name: /^Restore/ }).click();
    await expect(p.getByText(/Restored 1 rate/)).toBeVisible();
    await expect(rowOf(`Cat${stamp}`)).toHaveCount(2);
    // A restored rate stays: opening the page again does not take it away.
    await p.goto("/payroll/rates");
    await expect(rowOf(`Cat${stamp}`)).toHaveCount(2);

    // ---- A phone: the same actions, in cards ----
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto("/payroll/rates");
    await expect(p.getByRole("button", { name: "Add contractor" })).toBeVisible();
    await p.screenshot({ path: `${SHOTS}/4-phone.png` });
  } finally {
    for (const w of [ann, bob, cat]) await endPayLinesOf(w.employeeId);
  }
});

// Someone leaves the internal team: their rate paid per FTE becomes a fixed monthly rate on screen, while their other (client) rate stays.
test("payroll rates: change a rate from per FTE to a monthly rate", async ({ browser }) => {
  test.setTimeout(420_000);
  mkdirSync(SHOTS, { recursive: true });
  const stamp = Date.now().toString(36);
  const admin = await createEmployeeAccount("Sam", `Admin${stamp}`, { roles: ["super_admin"] });
  const preparer = await createEmployeeAccount("Pia", `Preparer${stamp}`);
  const approver = await createEmployeeAccount("Abe", `Approver${stamp}`);
  const leaver = await createEmployeeAccount("Noel", `Leaver${stamp}`);
  const [home, other] = [`Home ${stamp}`, `Other ${stamp}`];
  await createTestClientRecord(home);
  await createTestClientRecord(other);
  // A half month nothing else uses, new on every run: clean-up ends a rate on its first day with a copy that can't be read there.
  const first = new Date(Date.UTC(2060 + Math.floor(Math.random() * 30), Math.floor(Math.random() * 12), 1)).toISOString().slice(0, 8);
  const period = { start: `${first}01`, end: `${first}15` };

  const newPage = async () => (await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage());
  const a = await newPage();
  const p = await newPage();
  const ap = await newPage();
  await signInEnrollingMfa(a, admin);
  await signInEnrollingMfa(p, preparer);
  await signInEnrollingMfa(ap, approver);

  const rate = async (client: string, basis: "monthly" | "per_fte", amount: string) => {
    await p.goto("/payroll/rates");
    await p.getByRole("button", { name: "Add contractor" }).click();
    await waitForHydration(p, "#add-person");
    await p.locator("#add-person").selectOption(await p.locator("#add-person option", { hasText: `Leaver${stamp}` }).getAttribute("value"));
    await p.locator("#add-client").selectOption({ label: client });
    await p.locator("#add-basis").selectOption(basis);
    await p.locator(basis === "monthly" ? "#add-monthly" : "#add-per-fte").fill(amount);
    await p.getByRole("dialog").getByText("Pick another date").click();
    await p.locator("#add-from").fill(period.start);
    await p.getByRole("dialog").getByRole("button", { name: "Add contractor" }).click();
    await expect(p.getByText("Rate added.").last()).toBeVisible();
  };
  const ratesRow = (client: string) => p.getByRole("row").filter({ hasText: client });

  try {
    await setLevel(a, preparer.email, "Preparer");
    await setLevel(a, approver.email, "Approver");
    await rate(home, "per_fte", "1,100.00");
    await rate(other, "monthly", "22,000.00");

    await p.goto("/payroll/rates");
    await expect(ratesRow(home)).toContainText("per FTE");
    await ratesRow(home).getByRole("button", { name: "Update rate" }).click();
    const dialog = p.getByRole("dialog");
    await dialog.getByLabel("How is this person paid?").selectOption("monthly");
    // What the form offers when someone leaves the internal team: FTE 0, and no "Internal team" on the statement.
    await expect(dialog.getByLabel("FTE", { exact: true })).toHaveValue("0");
    await expect(dialog.getByLabel("Alias (optional)")).toHaveValue("");
    await dialog.getByLabel("New monthly rate (pesos)").fill("40,000.00");
    await p.screenshot({ path: `${SHOTS}/6-leave-internal-team.png` });

    // With neither a client nor an alias it would count as the same job as the other rate: refused, nothing saved.
    await dialog.getByLabel("Client (optional)").selectOption({ label: "No client" });
    await dialog.getByRole("button", { name: "Update rate" }).click();
    await expect(p.getByText(/count as the same job/)).toBeVisible();
    await p.getByRole("button", { name: "I understand" }).click();
    await dialog.getByLabel("Client (optional)").selectOption({ label: home });
    await dialog.getByRole("button", { name: "Update rate" }).click();
    await expect(p.getByText("Rate updated.")).toBeVisible();
    await expect(ratesRow(home)).toContainText("40,000.00");
    await expect(ratesRow(home)).not.toContainText("per FTE");
    await expect(ratesRow(other)).toContainText("22,000.00");

    // ---- The run pays both: 20,000 fixed and 11,000 for the other client ----
    await p.goto("/payroll");
    await p.getByRole("button", { name: "New run" }).click();
    await waitForHydration(p, "#run-start");
    await p.locator("#run-start").fill(period.start);
    await p.locator("#run-end").fill(period.end);
    await p.locator("#run-test").check();
    await p.getByRole("button", { name: "Create run" }).click();
    await p.waitForURL(/\/payroll\/[0-9a-f-]{36}$/);
    const runId = p.url().split("/").pop()!;
    const runRow = (client: string) => p.getByRole("row").filter({ hasText: client }).filter({ hasText: `Leaver${stamp}` });
    await expect(runRow(home)).toContainText("20,000.00");
    await expect(runRow(other)).toContainText("11,000.00");
    await p.screenshot({ path: `${SHOTS}/7-run.png` });

    await p.getByRole("button", { name: "Send for review" }).click();
    await expect(p.getByText("Sent for review. The Approvers have been told.")).toBeVisible();
    await ap.goto(`/payroll/${runId}`);
    await ap.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(ap.getByText("Run approved.").first()).toBeVisible();

    // ---- The statement: a monthly rate, and nothing about FTE or the internal team ----
    await p.goto(`/payroll/statements/${runId}`);
    await p.getByRole("link", { name: `View: Noel Leaver${stamp}` }).click();
    await expect(p.getByRole("heading", { level: 1, name: `Statement for Noel Leaver${stamp}` })).toBeVisible();
    await expect(p.getByText("40,000.00").first()).toBeVisible();
    await expect(p.getByText("31,000.00").first()).toBeVisible();
    await expect(p.getByRole("main")).not.toContainText(/\bFTE\b|Internal team/);
    await p.screenshot({ path: `${SHOTS}/8-statement.png`, fullPage: true });
    await p.emulateMedia({ colorScheme: "dark" });
    await p.screenshot({ path: `${SHOTS}/9-statement-dark.png` });
    await p.emulateMedia({ colorScheme: "light" });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto("/payroll/rates");
    await p.getByRole("row").filter({ hasText: home }).or(p.getByRole("listitem").filter({ hasText: home })).first().getByRole("button", { name: "Update rate" }).click();
    await p.getByRole("dialog").getByLabel("How is this person paid?").selectOption("per_fte");
    await p.screenshot({ path: `${SHOTS}/10-phone-update.png` });
  } finally {
    await endPayLinesOf(leaver.employeeId);
  }
});

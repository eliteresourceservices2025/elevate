import { expect, test } from "@playwright/test";
import { createEmployeeAccount, createHrAccount, hydrated, signInEnrollingMfa, waitForHydration } from "./helpers";

// Needs the local Supabase with migrations applied.
// HR adds a client with its first deal, moves it to "Waiting for contract" with a note (shown on hover), sees it on the board,
// then places a VA from People and creates the client in People from the Placed step.

test("a client deal moves from first meeting to placed", async ({ browser }) => {
  test.setTimeout(240_000);
  const slow = { timeout: 30_000 };
  const stamp = Date.now();
  const business = `E2E Clinic ${stamp}`;
  const va = await createEmployeeAccount("Ari", `Pipeline${stamp}`);

  const page = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(page, await createHrAccount());

  await page.goto("/client-pipeline");
  await expect(page.getByRole("heading", { name: "Client pipeline", level: 1 })).toBeVisible(slow);
  await page.getByRole("button", { name: "Add client" }).click();
  await waitForHydration(page, "#cp-name");
  await page.getByLabel("Client business name").fill(business);
  await page.getByLabel("Contact person").fill("Dana Reyes");
  await page.getByRole("button", { name: "Time zone" }).click();
  await page.getByRole("combobox", { name: "Search time zones" }).fill("America/Phoenix");
  await page.getByRole("option", { name: "America/Phoenix" }).first().click();
  await page.getByLabel("Role").fill("Medical VA, full time");
  await page.getByLabel("How many VAs needed").fill("3");
  await page.getByLabel("VAs for this request").fill("1.5");
  await page.getByRole("dialog").getByRole("button", { name: "Add client" }).click();
  await page.waitForURL(/\/client-pipeline\/[0-9a-f-]{36}$/, slow);
  await expect(page.getByRole("heading", { name: business, level: 1 })).toBeVisible(slow);
  await expect(page.getByText("3 VAs needed")).toBeVisible();

  // Waiting for contract, with a note that shows when someone points at the status.
  await page.getByRole("button", { name: "Change status" }).first().click();
  await waitForHydration(page, "#sd-status");
  await page.getByLabel("New status").selectOption("waiting_for_contract");
  await page.locator("#sd-note").fill("Their lawyer is reading it");
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByRole("dialog")).toBeHidden(slow);
  await page.goto("/client-pipeline");
  const row = page.getByRole("row", { name: new RegExp(business) });
  await (await hydrated(row.getByRole("button", { name: /Waiting for contract\. Show the note/ }))).hover();
  await expect(page.getByText("Their lawyer is reading it")).toBeVisible(slow);

  // A follow-up date set straight from the list.
  const later = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await (await hydrated(row.getByRole("button", { name: /Set a follow-up date for/ }))).click();
  await page.getByLabel("Next follow-up").fill(later);
  await page.getByRole("button", { name: "Save date" }).click();
  await expect(row.getByRole("button", { name: /Follow-up date for .*Change it/ })).toBeVisible(slow);

  // The board shows the deal in its column, and links to every deal in the table.
  await page.getByRole("link", { name: "Board" }).click();
  await page.waitForURL(/view=board/, slow);
  await expect(page.getByText(business).first()).toBeVisible(slow);
  await expect(page.getByRole("link", { name: "See every deal, older ones too, in the table" })).toHaveAttribute("href", /status=all/);

  // Placed: a VA from People, and the client created in People.
  await page.getByText(business).first().click();
  await page.waitForURL(/\/client-pipeline\/[0-9a-f-]{36}$/, slow);
  await page.getByRole("button", { name: "Change status" }).first().click();
  await waitForHydration(page, "#sd-status");
  await page.getByLabel("New status").selectOption("placed");
  const listId = await page.locator("#sd-person").getAttribute("list");
  const option = await page.locator(`datalist[id="${listId}"] option[value*="Pipeline${stamp}"]`).first().getAttribute("value");
  await page.locator("#sd-person").fill(option!);
  await expect(page.getByRole("list", { name: "VAs to place" })).toContainText(`Pipeline${stamp}`);
  await page.getByLabel(/Create it from this client/).check();
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByRole("dialog")).toBeHidden(slow);
  await page.reload();
  await expect(page.getByText(`Pipeline${stamp}`).first()).toBeVisible(slow);
  await expect(page.getByText("Not linked yet")).toHaveCount(0);
  await expect(page.getByText(business).first()).toBeVisible();
  // HR assigns the client on the person's Employment tab.
  await expect(page.getByRole("link", { name: /Assign to client/ })).toHaveAttribute("href", /\?tab=employment$/);

  // The guide is for the pipeline's roles only: HR reads it, a VA gets a not-found page.
  await page.goto("/help/clients/use-the-client-pipeline");
  await expect(page.getByRole("heading", { name: "Track clients and VA requests", level: 1 })).toBeVisible(slow);
  const vaPage = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(vaPage, va);
  await vaPage.goto("/help/clients/use-the-client-pipeline");
  await expect(vaPage.getByRole("heading", { name: "Page not found" })).toBeVisible(slow);
});

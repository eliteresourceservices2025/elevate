import { expect, test } from "@playwright/test";
import { createEmployeeAccount, createHrAccount, menuEntry, openMenu, signInEnrollingMfa, waitForHydration } from "./helpers";

// Needs the local Supabase with migrations applied. Fake people only.
// The applicant pool: HR adds someone, records their consent, sets a status, puts them in a folder and filters by it.
// An Executive can read the pool but not change it.

test("HR adds an applicant, records consent, sets a status and files them in a folder", async ({ browser }) => {
  test.setTimeout(300_000);
  const slow = { timeout: 30_000 };
  const stamp = Date.now();
  const name = `Maria Santos ${stamp}`;
  const folder = `Medical VA ${stamp}`;

  const hr = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(hr, await createHrAccount());

  // Its own menu item and page
  await (await openMenu(hr, "Applicant pool")).click();
  await hr.waitForURL("**/talent-pool", slow);
  await expect(hr.getByRole("heading", { level: 1, name: "Applicant pool" })).toBeVisible(slow);

  // Add her
  await hr.getByRole("button", { name: "Add applicant" }).click();
  await waitForHydration(hr, "input[name=fullName]");
  const dialog = hr.getByRole("dialog");
  await dialog.getByLabel("Full name").fill(name);
  await dialog.getByLabel("Email").fill(`maria.santos.${stamp}.e2e@example.com`);
  await dialog.getByLabel("Positions they fit").fill("Medical VA");
  await dialog.getByRole("button", { name: "Add to the pool" }).click();
  await expect(dialog).toBeHidden(slow);

  // A folder
  await hr.getByRole("button", { name: "New folder" }).click();
  await hr.getByRole("dialog").getByLabel("Folder name").fill(folder);
  await hr.getByRole("dialog").getByRole("button", { name: "Add folder" }).click();
  await expect(hr.getByRole("navigation", { name: "Folders" }).getByRole("link", { name: new RegExp(folder) })).toBeVisible(slow);

  // Her profile: consent, status, folder
  await hr.getByRole("link", { name }).first().click();
  await hr.waitForURL(/\/talent-pool\/[0-9a-f-]{36}/, slow);
  await expect(hr.getByRole("heading", { level: 1, name })).toBeVisible(slow);

  await hr.getByRole("button", { name: "Record consent" }).click();
  await waitForHydration(hr, "#consent-agreed");
  await hr.getByRole("dialog").getByLabel(/The applicant agreed/).check();
  await hr.getByRole("dialog").getByLabel("How they agreed").selectOption("phone");
  await hr.getByRole("dialog").getByRole("button", { name: "Record consent" }).click();
  await expect(hr.getByText("Lasts until")).toBeVisible(slow);

  await hr.getByRole("button", { name: "Change status" }).click();
  await waitForHydration(hr, "#status-to");
  await hr.getByRole("dialog").getByLabel("New status").selectOption("active_pool");
  await hr.getByRole("dialog").getByRole("button", { name: "Save status" }).click();
  await expect(hr.getByRole("region", { name: "Status history" }).getByText("Active pool")).toBeVisible(slow);

  const folders = hr.getByRole("region", { name: "Folders" });
  await folders.getByLabel(folder).check();
  await folders.getByRole("button", { name: "Save folders" }).click();
  await expect(folders.getByRole("button", { name: "Save folders" })).toBeDisabled(slow);

  // Back on the list, the folder holds just her
  await hr.goto("/talent-pool");
  await hr.getByRole("navigation", { name: "Folders" }).getByRole("link", { name: new RegExp(folder) }).click();
  await hr.waitForURL(/folder=/, slow);
  await expect(hr.getByRole("link", { name })).toHaveCount(1, slow);
  await expect(hr.getByText(`1 person in ${folder}`, { exact: true })).toBeVisible();

  // An Executive reads the pool but cannot add anyone
  const exec = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(exec, await createEmployeeAccount("Elena", `Reyes${stamp}`, { roles: ["executive"] }));
  await expect(menuEntry(exec, "Applicant pool")).toHaveCount(1, slow);
  await exec.goto("/talent-pool");
  await expect(exec.getByRole("heading", { level: 1, name: "Applicant pool" })).toBeVisible(slow);
  await expect(exec.getByRole("button", { name: "Add applicant" })).toHaveCount(0);
});

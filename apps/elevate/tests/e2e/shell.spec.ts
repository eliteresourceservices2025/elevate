import { expect, test } from "@playwright/test";
import { createHrAccount, signInEnrollingMfa, waitForHydration } from "./helpers";

// Needs the local Supabase with migrations applied. The menu and header stay put while the content scrolls, and the menu narrows to icons.

test("the menu and header stay fixed, and the menu can be narrowed to icons", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ viewport: { width: 1280, height: 600 } });
  const page = await context.newPage();
  await signInEnrollingMfa(page, await createHrAccount());
  await page.goto("/people");
  // Let the page hydrate before the test adds its own elements to it; a mismatch makes React redraw the shell and forget a click.
  await waitForHydration(page, 'button[aria-label="Hide menu labels"]');

  // Only the content area scrolls: the page itself never does.
  const metrics = () =>
    page.evaluate(() => ({
      pageScroll: document.documentElement.scrollHeight - window.innerHeight,
      headerTop: document.querySelector("header")!.getBoundingClientRect().top,
      navTop: document.querySelector("#main-nav")!.getBoundingClientRect().top,
    }));
  const before = await metrics();
  expect(before.pageScroll).toBeLessThanOrEqual(1);
  await page.locator("#main").evaluate((el) => {
    const box = el.parentElement!;
    const filler = document.createElement("div");
    filler.style.height = "3000px";
    el.appendChild(filler);
    box.scrollTop = box.scrollHeight;
  });
  const after = await metrics();
  expect(after.pageScroll).toBeLessThanOrEqual(1);
  expect(after.headerTop).toBe(before.headerTop);
  expect(after.navTop).toBe(before.navTop);
  expect(await page.locator("#main").evaluate((el) => el.parentElement!.scrollTop)).toBeGreaterThan(0);

  // Nothing but the content box and the menu list may ever scroll. A screen-reader-only field (the checkboxes and radio buttons our
  // component library draws) is absolutely positioned against the shell, so far down a long page it makes the shell itself scrollable;
  // focusing it then made the browser scroll the shell, which pushed the header and the top of the menu out of sight until a refresh.
  const stuck = await page.evaluate(() => {
    const shell = document.querySelector("[data-app-shell]") as HTMLElement;
    const column = document.querySelector("header")!.parentElement as HTMLElement;
    const menu = document.querySelector("#main-nav")!.closest("[data-slot=scroll-area]")!.parentElement as HTMLElement;
    const field = document.createElement("input");
    field.className = "sr-only";
    field.setAttribute("aria-label", "hidden field far down the page");
    document.querySelector("#main")!.appendChild(field);
    field.focus();
    for (const el of [shell, column, menu]) el.scrollTop = 150;
    return { shell: shell.scrollTop, column: column.scrollTop, menu: menu.scrollTop, headerTop: document.querySelector("header")!.getBoundingClientRect().top, logoTop: menu.getBoundingClientRect().top };
  });
  expect(stuck).toEqual({ shell: 0, column: 0, menu: 0, headerTop: 0, logoTop: 0 });

  // Narrow to icons: labels leave the screen, every icon link keeps its name, the choice survives a reload.
  const aside = page.locator("aside");
  await expect(aside).toBeVisible();
  await expect.poll(async () => (await aside.boundingBox())?.width ?? 0).toBeGreaterThan(200);
  await waitForHydration(page, 'button[aria-label="Hide menu labels"]');
  await page.getByRole("button", { name: "Hide menu labels" }).click();
  await expect.poll(async () => (await aside.boundingBox())?.width ?? 999).toBeLessThan(80);
  const people = page.locator("#main-nav").getByRole("link", { name: "People" });
  await expect(people).toBeVisible();
  await expect(people).toHaveAttribute("title", "People");
  await expect(people.locator("svg")).toBeVisible();
  await page.reload();
  await expect(aside).toBeVisible();
  await expect.poll(async () => (await aside.boundingBox())?.width ?? 999).toBeLessThan(80);
  await waitForHydration(page, 'button[aria-label="Show menu labels"]');
  await page.getByRole("button", { name: "Show menu labels" }).click();
  await expect.poll(async () => (await aside.boundingBox())?.width ?? 999).toBeGreaterThan(200);
});

test("the header shows a badge with initials, and Sign out asks first", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 700 } })).newPage();
  await signInEnrollingMfa(page, await createHrAccount());
  await page.goto("/dashboard");
  await waitForHydration(page, '[data-tour="account"]');

  // No email text sits in the header any more; the badge holds the initials.
  await expect(page.locator("header").getByText("@example.com")).toHaveCount(0);
  const badge = page.getByRole("button", { name: /Account menu for/ });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText(/^[A-Z?]{1,2}$/);

  // The menu names the person, then Sign out opens a question and Stay signed in keeps the session.
  await badge.click();
  await expect(page.getByRole("menuitem", { name: "My profile" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Quick tour" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Sign out of ELEVATE?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Stay signed in" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/dashboard/);

  // Confirming signs out.
  await badge.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
});

test("leaving a form with unsaved changes asks first; a clean form does not", async ({ browser }) => {
  test.setTimeout(150_000);
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 700 } })).newPage();
  await signInEnrollingMfa(page, await createHrAccount());
  const menuLink = page.locator("#main-nav").getByRole("link", { name: "People", exact: true });

  // Nothing typed: the menu link just goes.
  await page.goto("/announcements/new");
  await waitForHydration(page, "#an-title");
  await menuLink.click();
  await page.waitForURL(/\/people$/);

  // Typed something: the link stops and asks. Keep editing stays, Leave page goes.
  await page.goto("/announcements/new");
  await waitForHydration(page, "#an-title");
  await page.getByLabel("Title").fill("A half-written announcement");
  await menuLink.click();
  const dialog = page.getByRole("alertdialog", { name: "Leave without saving?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/announcements\/new/);
  await expect(page.getByLabel("Title")).toHaveValue("A half-written announcement");
  await menuLink.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Leave page" }).click();
  await page.waitForURL(/\/people$/);
});

test("email notification choices live in Settings and the account menu, not on the announcements page", async ({ browser }) => {
  test.setTimeout(150_000);
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await signInEnrollingMfa(page, await createHrAccount());

  // Not on the announcements page any more; a plain link points to the new place.
  await page.goto("/announcements");
  await expect(page.getByLabel(/Email me a weekday summary/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Settings, Email notifications" })).toBeVisible();

  // Settings has a card, and the account menu has a shortcut. Both open the same page.
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: /Email notifications/ })).toBeVisible();
  await page.goto("/dashboard");
  await waitForHydration(page, '[data-tour="account"]');
  await page.getByRole("button", { name: /Account menu for/ }).click();
  await page.getByRole("menuitem", { name: "Email notifications" }).click();
  await page.waitForURL(/\/settings\/notifications/);

  // The checkbox saves straight away and survives a reload.
  const box = page.getByLabel(/Email me a weekday summary/);
  await waitForHydration(page, "#digest-pref");
  // Email choices are opt-in (migration 0071): the box starts unchecked.
  await expect(box).not.toBeChecked();
  await box.click(); // it changes once the server has saved it
  await expect(page.getByText("Daily summary email turned on.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/Email me a weekday summary/)).toBeChecked();
});

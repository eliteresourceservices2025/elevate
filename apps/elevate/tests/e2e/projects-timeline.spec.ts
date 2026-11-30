import { expect, test, type Browser, type Locator, type Page, type Route } from "@playwright/test";
import postgres from "postgres";
import { createEmployeeAccount, createHrAccount, hydrated, signInEnrollingMfa, type TestAccount } from "./helpers";

// A board's timeline: bars from start to due date, changed from the keyboard or by dragging. Cards are put in with SQL, so the story is
// about the timeline and not about typing thirty titles.

test.describe.configure({ mode: "serial" });

const slow = { timeout: 90_000 };
const stamp = Date.now();
const boardName = `Timeline ${stamp}`;
const FROM = "2031-05-04"; // a Sunday

let hr: TestAccount;
let viewer: Awaited<ReturnType<typeof createEmployeeAccount>>;
let page: Page;
let url = "";
let boardId = "";

async function signedIn(browser: Browser, account: TestAccount): Promise<Page> {
  const made = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  made.setDefaultTimeout(90_000);
  await signInEnrollingMfa(made, account);
  return made;
}

async function database<T>(work: (sql: ReturnType<typeof postgres>) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL_DIRECT!, { prepare: false, onnotice: () => {} });
  try {
    return await work(sql);
  } finally {
    await sql.end();
  }
}
const setDates = (title: string, start: string | null, due: string | null) => database((sql) => sql`update ops.cards set start_date = ${start}, due_date = ${due} where board_id = ${boardId} and title = ${title}`);
const datesOf = (title: string) =>
  database(async (sql) => (await sql<{ s: string | null; d: string | null }[]>`select start_date::text as s, due_date::text as d from ops.cards where board_id = ${boardId} and title = ${title}`)[0]);

const timeline = () => page.getByRole("group", { name: "Timeline", exact: true });
const saved = () => expect(timeline()).toHaveAttribute("aria-busy", "false", slow);
const bar = (title: string) => page.locator(`[data-bar][data-title="${title}"]`);
const undated = () => page.getByRole("region", { name: /^No dates/ });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  hr = await createHrAccount();
  viewer = await createEmployeeAccount("Tina", `Timeline${stamp}`, { roles: ["team_lead", "employee"] });
  page = await signedIn(browser, hr);
  await page.goto("/projects");
  await (await hydrated(page.getByRole("button", { name: "New board" }))).click();
  await page.getByLabel("Board name").fill(boardName);
  await page.getByRole("button", { name: "Create board" }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}$/, slow);
  url = page.url();
  boardId = url.split("/").pop()!;
  await page.goto(`${url}/settings`);
  const members = page.getByRole("region", { name: "Members" });
  await (await hydrated(members.getByLabel("Person"))).selectOption({ label: `Tina Timeline${stamp}` });
  await members.getByLabel("Role", { exact: true }).selectOption("viewer");
  await members.getByRole("button", { name: "Add member" }).click();
  await expect(members.getByLabel(`Role of Tina Timeline${stamp}`)).toHaveValue("viewer", slow);
  await database(async (sql) => {
    const [column] = await sql<{ id: string }[]>`select id from ops.board_columns where board_id = ${boardId} order by rank limit 1`;
    const [owner] = await sql<{ created_by: string }[]>`select created_by from ops.boards where id = ${boardId}`;
    const titles = ["Plan A", "Plan B", ...Array.from({ length: 28 }, (_, i) => `Fill ${String(i + 1).padStart(2, "0")}`)];
    for (const [i, title] of titles.entries()) {
      await sql`insert into ops.cards (board_id, column_id, rank, title, created_by) values (${boardId}, ${column!.id}, ${`i${String(i).padStart(3, "0")}1`}, ${title}, ${owner!.created_by})`;
    }
  });
});

async function changeDates(title: string, values: { start?: string; due?: string }) {
  const button = await hydrated(timeline().getByRole("button", { name: `Change dates of ${title}`, exact: true }).first());
  await button.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Change dates" });
  if (values.start !== undefined) await dialog.getByLabel("Start date").fill(values.start);
  if (values.due !== undefined) await dialog.getByLabel("Due date").fill(values.due);
  await dialog.getByLabel("Due date").press("Enter");
  await expect(dialog).toHaveCount(0, slow);
  await saved();
}

test("the timeline shows bars by date, changes them from the keyboard, and groups and zooms", async ({ browser }) => {
  test.setTimeout(600_000);
  await page.goto(url);
  const tab = page.getByRole("link", { name: "Timeline", exact: true });
  await expect(tab).toBeVisible(slow);
  await tab.click();
  await page.waitForURL(/view=timeline/, slow);
  await page.goto(`${url}?view=timeline&from=${FROM}`);
  await expect(page.getByRole("heading", { level: 2, name: "May 4 to May 31, 2031" })).toBeVisible(slow);
  await expect(undated().getByRole("link", { name: "Plan A" })).toBeVisible();

  await changeDates("Plan A", { start: "2031-05-06", due: "2031-05-08" });
  await expect(bar("Plan A")).toHaveAttribute("data-offset", "2", slow);
  await expect(bar("Plan A")).toHaveAttribute("data-length", "3");
  await expect(bar("Plan A")).toContainText("Plan A, May 6, 2031 to May 8, 2031");
  // Sighted people read the dates off the bar, against lines for the weeks
  await expect(bar("Plan A")).toHaveAttribute("title", "Plan A, May 6, 2031 to May 8, 2031");
  await expect(page.locator("[data-grid]").first()).toHaveCSS("background-image", /gradient/);
  await expect(undated().getByRole("link", { name: "Plan A" })).toHaveCount(0);

  // A due date before the start moves the start with it
  await changeDates("Plan A", { due: "2031-05-05" });
  await expect(bar("Plan A")).toHaveAttribute("data-offset", "1", slow);
  await expect(bar("Plan A")).toHaveAttribute("data-length", "1");

  await (await hydrated(page.getByRole("link", { name: "Later" }))).click();
  await page.waitForURL(/from=2031-05-11/, slow);
  await page.getByRole("link", { name: "Months" }).click();
  await page.waitForURL(/zoom=months/, slow);
  await expect(page.getByRole("heading", { level: 2, name: "May 2031 to Nov 2031" })).toBeVisible(slow);
  await (await hydrated(page.getByLabel("Group by"))).selectOption({ label: "Assignee" });
  await page.waitForURL(/group=assignee/, slow);
  await page.goto(`${url}?view=timeline&from=${FROM}&group=assignee`);
  await expect(timeline().getByRole("rowheader", { name: "Nobody assigned" })).toBeVisible(slow);
  await (await hydrated(page.getByRole("link", { name: "Today" }))).click();
  await expect(page).not.toHaveURL(/from=/, slow);

  // A line marks today through the rows
  await database((sql) => sql`update ops.cards set due_date = current_date where board_id = ${boardId} and title = 'Plan B'`);
  await page.reload();
  await expect(page.locator("[data-today-line]").first()).toBeVisible(slow);
  await setDates("Plan B", null, null);

  // A long group shows 25, then the rest
  await database((sql) => sql`update ops.cards set due_date = '2031-05-07' where board_id = ${boardId} and title like 'Fill %'`);
  await page.goto(`${url}?view=timeline&from=${FROM}`);
  await expect(bar("Fill 01")).toHaveCount(1, slow);
  await expect(page.locator("[data-bar]")).toHaveCount(25);
  const showMore = await hydrated(timeline().getByRole("button", { name: "Show more (4 left)" }));
  await showMore.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-bar]")).toHaveCount(29);
  // Focus moves to the first task that appeared, so Tab goes on through the rest
  await expect(timeline().getByRole("link", { name: "Fill 25" })).toBeFocused();
  const last = timeline().getByRole("link", { name: "Fill 28" });
  await last.focus();
  await expect(last).toBeFocused();

  // Dates outside the shown weeks: the page says where the task went, and takes you there
  await changeDates("Fill 01", { due: "2031-09-01" });
  // (the drag library has a status region of its own, so the notice is found by its words)
  const notice = timeline().getByRole("status").filter({ hasText: "outside the weeks shown" });
  await expect(notice).toContainText("Fill 01 is now on Sep 1, 2031, outside the weeks shown.");
  await timeline().getByRole("link", { name: "Show it" }).click();
  await page.waitForURL(/from=2031-09-01/, slow);
  await expect(bar("Fill 01")).toHaveCount(1, slow);
  await expect(notice).toHaveCount(0);
  await setDates("Fill 01", null, "2031-05-07");
  await page.goto(`${url}?view=timeline&from=${FROM}`);

  // The panel opens over the same timeline and closes back to it
  await timeline().getByRole("link", { name: "Plan A" }).click();
  await page.waitForURL(/view=timeline.*card=/, slow);
  await (await hydrated(page.getByRole("dialog", { name: "Plan A" }).getByRole("button", { name: "Close" }))).click();
  await page.waitForURL((u) => u.search.includes("view=timeline") && !u.search.includes("card="), slow);

  const reader = await signedIn(browser, viewer);
  await reader.goto(`${url}?view=timeline&from=${FROM}`);
  await expect(reader.locator('[data-bar][data-title="Plan A"]')).toHaveCount(1, slow);
  await expect(reader.getByRole("button", { name: /^Change dates of/ })).toHaveCount(0);
  await expect(reader.locator("[data-grab]")).toHaveCount(0);

  // On a phone: a list by group, no bars
  await reader.setViewportSize({ width: 390, height: 844 });
  await expect(reader.getByRole("table")).toHaveCount(0);
  const todo = reader.getByRole("region", { name: "To do", exact: true });
  await expect(todo.getByRole("link", { name: "Plan A" })).toBeVisible(slow);
  await expect(todo.getByText("May 5, 2031", { exact: true }).first()).toBeVisible();
  await reader.context().close();
});

test("bars are dragged and resized, and go back when the change is not saved", async () => {
  test.setTimeout(600_000);
  await setDates("Plan A", null, null);
  await database((sql) => sql`update ops.cards set due_date = null where board_id = ${boardId} and title like 'Fill %'`);
  await setDates("Plan B", "2031-05-06", "2031-05-08");
  await page.goto(`${url}?view=timeline&from=${FROM}`);
  await expect(bar("Plan B")).toHaveAttribute("data-offset", "2", slow);
  await hydrated(timeline().getByRole("link", { name: "Plan B" }));

  async function drag(title: string, grab: "move" | "start" | "end", pixels: number) {
    await saved();
    const handle = bar(title).locator(`[data-grab="${grab}"]`);
    await handle.scrollIntoViewIfNeeded();
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + pixels, y, { steps: 10 });
    await page.mouse.up();
  }
  const becomes = async (title: string, s: string | null, d: string | null) => {
    await saved();
    await expect.poll(() => datesOf(title), slow).toEqual({ s, d });
  };

  // Days stretch to the width there is: measure one
  const DAY = (await timeline().locator("thead th").nth(1).boundingBox())!.width / 28;
  // All four weeks fit a laptop screen
  expect(await timeline().locator("table").evaluate((table) => table.scrollWidth <= table.parentElement!.clientWidth)).toBe(true);

  // While dragging, the dates it would get are written beside the title
  const grip = bar("Plan B").locator('[data-grab="move"]');
  const at = (await grip.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + 2 * DAY, at.y + at.height / 2, { steps: 10 });
  await expect(timeline().getByText("May 8, 2031 to May 10, 2031", { exact: true })).toBeVisible();
  await page.mouse.up();
  await becomes("Plan B", "2031-05-08", "2031-05-10");
  await page.reload();
  await expect(bar("Plan B")).toHaveAttribute("data-offset", "4", slow);
  await hydrated(timeline().getByRole("link", { name: "Plan B" }));

  await drag("Plan B", "end", DAY);
  await becomes("Plan B", "2031-05-08", "2031-05-11");
  await drag("Plan B", "start", -DAY);
  await becomes("Plan B", "2031-05-07", "2031-05-11");
  await drag("Plan B", "end", -10 * DAY);
  await becomes("Plan B", "2031-05-07", "2031-05-07");
  await expect(bar("Plan B")).toHaveAttribute("data-length", "1");
  // One day: grabbing it moves it; only its right end stretches it
  await expect(bar("Plan B").locator('[data-grab="start"]')).toHaveCount(0);
  await expect(bar("Plan B").locator('[data-grab="end"]')).toHaveCount(1);

  // Less than half a day: nothing is sent
  let writes = 0;
  const count = (request: { method(): string; postData(): string | null }) => {
    if (request.method() === "POST" && /Date/.test(request.postData() ?? "")) writes += 1;
  };
  page.on("request", count);
  await drag("Plan B", "move", DAY * 0.3);
  await page.waitForTimeout(1_000);
  page.off("request", count);
  expect(writes).toBe(0);

  // A bar that starts before the shown days moves its real dates, and cannot be resized from the cut end
  await setDates("Plan A", "2031-04-28", "2031-05-06");
  await page.reload();
  await expect(bar("Plan A")).toHaveAttribute("data-offset", "0", slow);
  await hydrated(timeline().getByRole("link", { name: "Plan A" }));
  await expect(bar("Plan A").locator('[data-grab="start"]')).toHaveCount(0);
  await expect(bar("Plan A").locator('[data-continues="before"]')).toBeVisible();
  await drag("Plan A", "move", 2 * DAY);
  await becomes("Plan A", "2031-04-30", "2031-05-08");

  // In "Months" a bar can be shortened past the width where its ends disappear, in one drag
  await setDates("Plan B", "2031-05-06", "2031-05-15");
  await page.goto(`${url}?view=timeline&from=${FROM}&zoom=months`);
  await expect(bar("Plan B")).toHaveAttribute("data-length", "10", slow);
  await hydrated(timeline().getByRole("link", { name: "Plan B" }));
  const monthDay = (await timeline().locator("thead th").nth(1).boundingBox())!.width / 182;
  await drag("Plan B", "end", -6 * monthDay);
  await becomes("Plan B", "2031-05-06", "2031-05-09");
  await setDates("Plan B", "2031-05-07", "2031-05-07");
  await page.goto(`${url}?view=timeline&from=${FROM}`);
  await expect(bar("Plan B")).toHaveAttribute("data-length", "1", slow);
  await hydrated(timeline().getByRole("link", { name: "Plan B" }));

  const lost = async (text: string) => {
    const message = page.getByRole("dialog", { name: "Something needs attention" }).or(page.getByRole("alertdialog", { name: "Something needs attention" }));
    await expect(message.getByText(text)).toBeVisible(slow);
    await message.getByRole("button", { name: "I understand" }).click();
  };
  const dropped = (route: Route) => (route.request().method() === "POST" && /Date/.test(route.request().postData() ?? "") ? route.abort() : route.continue());
  const offsetOf = (target: Locator) => target.getAttribute("data-offset");

  await saved();
  const before = await offsetOf(bar("Plan B"));
  await page.route("**/projects/**", dropped);
  await drag("Plan B", "move", 3 * DAY);
  await lost("No connection. Try again.");
  await expect(bar("Plan B")).toHaveAttribute("data-offset", before!, slow);
  await page.unroute("**/projects/**");

  // Archived while the timeline is open: refused, and the bar goes back
  const other = await page.context().newPage();
  await other.goto(`${url}/settings`);
  await (await hydrated(other.getByRole("button", { name: "Archive board" }))).click();
  await other.getByRole("alertdialog").getByRole("button", { name: "Archive board" }).click();
  await other.waitForURL(/\/projects$/, slow);
  await other.close();
  await drag("Plan B", "move", 3 * DAY);
  await lost("This board is archived.");
  await expect(bar("Plan B")).toHaveAttribute("data-offset", before!, slow);
  expect(await datesOf("Plan B")).toEqual({ s: "2031-05-07", d: "2031-05-07" });
});

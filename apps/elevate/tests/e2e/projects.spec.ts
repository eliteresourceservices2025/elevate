import { expect, test, type Browser, type Page } from "@playwright/test";
import { createEmployeeAccount, createHrAccount, hydrated, signInEnrollingMfa, type TestAccount } from "./helpers";

// Boards end to end: HR creates a board and sets it up; the team works on cards; a contractor/VA assigned to a card sees only that card;
// a support ticket becomes a task. One story, so the accounts and the board are made once.

test.describe.configure({ mode: "serial" });

const slow = { timeout: 30_000 };
const stamp = Date.now();
const boardName = `Onboarding wave ${stamp}`;

let hr: TestAccount;
let lead: Awaited<ReturnType<typeof createEmployeeAccount>>;
let va: Awaited<ReturnType<typeof createEmployeeAccount>>;
let hrPage: Page;
let vaPage: Page;
let boardUrl = "";

async function signedIn(browser: Browser, account: TestAccount): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signInEnrollingMfa(page, account);
  return page;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  hr = await createHrAccount();
  lead = await createEmployeeAccount("Lara", `Lead${stamp}`, { roles: ["team_lead", "employee"] });
  va = await createEmployeeAccount("Vina", `Va${stamp}`);
  hrPage = await signedIn(browser, hr);
  vaPage = await signedIn(browser, va);
});

test("HR creates a board, adds a team lead, renames a column and adds a label", async () => {
  test.setTimeout(300_000);
  await hrPage.goto("/projects");
  await (await hydrated(hrPage.getByRole("button", { name: "New board" }))).click();
  await hrPage.getByLabel("Board name").fill(boardName);
  await hrPage.getByLabel("What is this board for?").fill("Everything for the next group of new starters.");
  await hrPage.getByRole("button", { name: "Create board" }).click();
  await hrPage.waitForURL(/\/projects\/[0-9a-f-]{36}$/, slow);
  boardUrl = hrPage.url();
  await expect(hrPage.getByRole("heading", { level: 1, name: boardName })).toBeVisible(slow);

  await hrPage.getByRole("link", { name: "Board settings" }).click();
  await hrPage.waitForURL(/\/settings$/, slow);
  const members = hrPage.getByRole("region", { name: "Members" });
  await (await hydrated(members.getByLabel("Person"))).selectOption({ label: `Lara Lead${stamp}` });
  await members.getByLabel("Role", { exact: true }).selectOption("editor");
  await members.getByRole("button", { name: "Add member" }).click();
  await expect(members.getByLabel(`Role of Lara Lead${stamp}`)).toHaveValue("editor", slow);

  const columns = hrPage.getByRole("region", { name: "Columns" });
  await columns.getByLabel("Name of column To do").fill("Backlog");
  await columns.getByRole("button", { name: "Save name of To do" }).click();
  await expect(columns.getByLabel("Name of column Backlog")).toBeVisible(slow);

  const labels = hrPage.getByRole("region", { name: "Labels" });
  await labels.getByLabel("New label name").fill("Paperwork");
  await labels.getByRole("button", { name: "Add label" }).click();
  await expect(labels.getByLabel("Name of label Paperwork")).toBeVisible(slow);

  await hrPage.goto("/projects");
  const card = hrPage.getByRole("listitem").filter({ hasText: boardName });
  await expect(card.getByText("Owner")).toBeVisible(slow);
  await expect(card.getByText("0 open")).toBeVisible();
});

test("a contractor/VA has no Projects menu and finds nothing there", async () => {
  test.setTimeout(120_000);
  await vaPage.goto("/dashboard");
  await expect(vaPage.getByRole("link", { name: "Support", exact: true }).first()).toBeVisible(slow);
  await expect(vaPage.getByRole("link", { name: "Projects", exact: true })).toHaveCount(0);
  await vaPage.goto("/projects");
  await expect(vaPage.getByText(/not found|could not be found/i).first()).toBeVisible(slow);
});

test("the team adds cards, moves them, and works on one in its side panel", async ({ browser }) => {
  test.setTimeout(420_000);
  await hrPage.goto(boardUrl);
  const backlog = hrPage.getByRole("region", { name: /^Backlog/ });
  const done = hrPage.getByRole("region", { name: /^Done/ });
  const doing = hrPage.getByRole("region", { name: /^In progress/ });
  for (const title of ["Order laptops", "Prepare contracts"]) {
    await (await hydrated(backlog.getByLabel("New task in Backlog"))).fill(title);
    await backlog.getByRole("button", { name: "Add task" }).click();
    await expect(backlog.getByRole("link", { name: title })).toBeVisible(slow);
  }

  // Keyboard: pick the card up, go right twice, drop
  const handle = backlog.getByRole("button", { name: /^Drag Order laptops/ });
  await handle.focus();
  for (const key of ["Space", "ArrowRight", "ArrowRight", "Space"]) {
    await hrPage.keyboard.press(key);
    await hrPage.waitForTimeout(250);
  }
  await expect(done.getByRole("link", { name: "Order laptops" })).toBeVisible(slow);

  await backlog.getByLabel("Move Prepare contracts to").selectOption({ label: "In progress" });
  await expect(doing.getByRole("link", { name: "Prepare contracts" })).toBeVisible(slow);

  // A second person on the same board sees changes without reloading
  const other = await signedIn(browser, lead);
  await other.goto(boardUrl);
  await expect(other.getByRole("link", { name: "Prepare contracts" })).toBeVisible(slow);
  await other.getByRole("link", { name: "Prepare contracts" }).click();
  const otherPanel = other.getByRole("dialog", { name: "Prepare contracts" });
  await (await hydrated(otherPanel.getByLabel("Add a comment"))).fill("A half written thought");

  await doing.getByRole("link", { name: "Prepare contracts" }).click();
  await hrPage.waitForURL(/\?card=[0-9a-f-]{36}/, slow);
  const panel = hrPage.getByRole("dialog", { name: "Prepare contracts" });
  await (await hydrated(panel.getByLabel("Assign a person"))).selectOption({ label: `Vina Va${stamp}` });
  await expect(panel.getByText("A VA is assigned and can read every comment.")).toBeVisible(slow);
  await panel.getByLabel("Due date").fill("2031-05-20");
  await panel.getByLabel("Due date").blur();
  await panel.getByLabel("New checklist item").fill("Collect signed forms");
  await panel.getByRole("button", { name: "Add item" }).click();
  await expect(panel.getByRole("checkbox", { name: "Collect signed forms" })).toBeVisible(slow);
  await panel.getByLabel("Add a comment").fill(`Contracts go out on Monday ${stamp}`);
  await panel.getByRole("button", { name: "Send comment" }).click();
  await expect(panel.getByText(`Contracts go out on Monday ${stamp}`)).toBeVisible(slow);

  await hrPage.reload();
  const reopened = hrPage.getByRole("dialog", { name: "Prepare contracts" });
  await expect(reopened.getByLabel("Due date")).toHaveValue("2031-05-20", slow);

  // The other screen catches up within 30 seconds, and keeps what was being typed
  await expect(otherPanel.getByText(`Contracts go out on Monday ${stamp}`)).toBeVisible({ timeout: 45_000 });
  await expect(otherPanel.getByLabel("Add a comment")).toHaveValue("A half written thought");
  await other.context().close();

  await (await hydrated(reopened.getByRole("button", { name: "Close" }))).click();
  await hrPage.getByRole("link", { name: "List", exact: true }).click();
  await expect(hrPage.getByRole("row").filter({ hasText: "Order laptops" })).toBeVisible(slow);
  await expect(hrPage.getByRole("row").filter({ hasText: "Prepare contracts" })).toBeVisible();
});

test("the assigned contractor/VA works on the task from My tasks, and sees only the task", async () => {
  test.setTimeout(240_000);
  await vaPage.goto("/tasks");
  const later = vaPage.getByRole("region", { name: "Later" });
  await expect(later.getByRole("link", { name: "Prepare contracts" })).toBeVisible(slow);
  await expect(vaPage.getByText(boardName)).toHaveCount(0);

  await later.getByRole("link", { name: "Prepare contracts" }).click();
  const panel = vaPage.getByRole("dialog", { name: "Prepare contracts" });
  await expect(panel.getByText(`Contracts go out on Monday ${stamp}`)).toBeVisible(slow);
  await (await hydrated(panel.getByRole("checkbox", { name: "Collect signed forms" }))).check();
  await expect(panel.getByRole("checkbox", { name: "Collect signed forms" })).toBeChecked();
  await panel.getByLabel("Add a comment").fill(`Forms are signed ${stamp}`);
  await panel.getByRole("button", { name: "Send comment" }).click();
  await expect(panel.getByText(`Forms are signed ${stamp}`)).toBeVisible(slow);
  await expect(panel.getByText("Never include client or patient information.")).toBeVisible();
  for (const name of ["Description", "Files", "Labels", "Assigned"]) await expect(panel.getByRole("heading", { name, exact: true })).toHaveCount(0);
  await expect(panel.getByLabel("Column")).toHaveCount(0);
  await expect(panel.getByLabel("Due date")).toHaveCount(0);
  await expect(panel.getByText(boardName)).toHaveCount(0);

  await vaPage.reload();
  await expect(vaPage.getByRole("dialog", { name: "Prepare contracts" }).getByRole("checkbox", { name: "Collect signed forms" })).toBeChecked(slow);
});

test("a handler turns a support ticket into a task and resolves the ticket when it is done", async () => {
  test.setTimeout(300_000);
  const subject = `Broken headset ${stamp}`;
  await vaPage.goto("/support");
  await (await hydrated(vaPage.getByRole("button", { name: "New ticket" }))).click();
  await vaPage.getByRole("radio", { name: /^Other/ }).check();
  await vaPage.getByLabel("Short title").fill(subject);
  await vaPage.getByLabel("What happened?").fill("The left side of my headset stopped working this morning.");
  await vaPage.getByRole("button", { name: "Send ticket" }).click();
  await vaPage.waitForURL(/\/support\/[0-9a-f-]{36}/, slow);
  const ticketUrl = vaPage.url();
  const ticketId = ticketUrl.split("/").pop()!;

  await hrPage.goto(`/support-desk/${ticketId}`);
  const task = hrPage.getByRole("region", { name: "Project task" });
  await (await hydrated(task.getByRole("button", { name: "Create task from ticket" }))).click();
  await hrPage.getByRole("combobox", { name: "Board", exact: true }).selectOption({ label: boardName });
  await expect(hrPage.getByLabel("Task title")).toHaveValue(/^Follow up HD-\d{4}$/);
  await hrPage.getByRole("button", { name: "Create task", exact: true }).click();
  await task.getByRole("link", { name: "Open the task" }).click(slow);
  await hrPage.waitForURL(/\/projects\/[0-9a-f-]{36}\?card=/, slow);
  const panel = hrPage.getByRole("dialog", { name: /^Follow up HD-/ });
  await expect(panel.getByText(/^From ticket HD-/)).toBeVisible(slow);
  await (await hydrated(panel.getByLabel("Column"))).selectOption({ label: "Done" });
  const ask = hrPage.getByRole("alertdialog", { name: /^Resolve HD-\d{4} too\?$/ });
  await ask.getByRole("button", { name: "Resolve ticket" }).click(slow);

  await expect
    .poll(async () => {
      await vaPage.goto(ticketUrl);
      return vaPage.getByText("Resolved").count();
    }, slow)
    .toBeGreaterThan(0);
  await expect(vaPage.getByText("Follow up HD-")).toHaveCount(0);
  await expect(vaPage.getByRole("region", { name: "Project task" })).toHaveCount(0);
});

test("an open settings page follows another owner's rename, and a member can leave the board", async ({ browser }) => {
  test.setTimeout(300_000);
  const second = await createEmployeeAccount("Sam", `Second${stamp}`, { roles: ["team_lead", "employee"] });
  await hrPage.goto(`${boardUrl}/settings`);
  const members = hrPage.getByRole("region", { name: "Members" });
  await (await hydrated(members.getByLabel("Person"))).selectOption({ label: `Sam Second${stamp}` });
  await members.getByLabel("Role", { exact: true }).selectOption("owner");
  await members.getByRole("button", { name: "Add member" }).click();
  await expect(members.getByLabel(`Role of Sam Second${stamp}`)).toHaveValue("owner", slow);

  const other = await signedIn(browser, second);
  await other.goto(`${boardUrl}/settings`);
  const theirs = other.getByRole("region", { name: "Board", exact: true });
  await (await hydrated(theirs.getByLabel("What is this board for?"))).fill("Half way through a new description");

  const renamed = `${boardName} renamed`;
  const mine = hrPage.getByRole("region", { name: "Board", exact: true });
  await mine.getByLabel("Board name").fill(renamed);
  await mine.getByRole("button", { name: "Save board" }).click();

  // The other screen takes the new name, and keeps what was being typed
  await expect(theirs.getByLabel("Board name")).toHaveValue(renamed, { timeout: 45_000 });
  await expect(theirs.getByLabel("What is this board for?")).toHaveValue("Half way through a new description");

  await other.getByRole("button", { name: "Leave board" }).click();
  await other.getByRole("alertdialog").getByRole("button", { name: "Leave board" }).click();
  await other.waitForURL(/\/projects$/, slow);
  await expect(other.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible(slow);
  await expect(other.getByText(renamed)).toHaveCount(0);
  await other.context().close();
});

test("the calendar shows tasks by due date and changes the date by dragging or by keyboard", async ({ browser }) => {
  test.setTimeout(600_000);
  const name = `Calendar ${stamp}`;
  const second = await createEmployeeAccount("Vera", `Viewer${stamp}`, { roles: ["team_lead", "employee"] });
  await hrPage.goto("/projects");
  await (await hydrated(hrPage.getByRole("button", { name: "New board" }))).click();
  await hrPage.getByLabel("Board name").fill(name);
  await hrPage.getByRole("button", { name: "Create board" }).click();
  await hrPage.waitForURL(/\/projects\/[0-9a-f-]{36}$/, slow);
  const url = hrPage.url();

  await hrPage.goto(`${url}/settings`);
  const members = hrPage.getByRole("region", { name: "Members" });
  await (await hydrated(members.getByLabel("Person"))).selectOption({ label: `Vera Viewer${stamp}` });
  await members.getByLabel("Role", { exact: true }).selectOption("viewer");
  await members.getByRole("button", { name: "Add member" }).click();
  await expect(members.getByLabel(`Role of Vera Viewer${stamp}`)).toHaveValue("viewer", slow);

  await hrPage.goto(url);
  const todo = hrPage.getByRole("region", { name: /^To do/ });
  const titles = Array.from({ length: 15 }, (_, i) => `Step ${String(i + 1).padStart(2, "0")}`);
  for (const title of titles) {
    await (await hydrated(todo.getByLabel("New task in To do"))).fill(title);
    await todo.getByRole("button", { name: "Add task" }).click();
    await expect(todo.getByRole("link", { name: title })).toBeVisible(slow);
  }

  hrPage.setDefaultTimeout(60_000);
  const tab = hrPage.getByRole("link", { name: "Calendar", exact: true });
  await expect(tab).toBeVisible(slow);
  await tab.click();
  await hrPage.waitForURL(/view=calendar/, slow);
  await hrPage.goto(`${url}?view=calendar&month=2031-05`);
  await expect(hrPage.getByRole("heading", { level: 2, name: "May 2031" })).toBeVisible(slow);
  const sixth = hrPage.getByRole("cell", { name: "Tuesday, May 6, 2031" });
  const eighth = hrPage.getByRole("cell", { name: "Thursday, May 8, 2031" });
  const undated = hrPage.getByRole("region", { name: /^No due date/ });

  // Keyboard only: "Change date", type the day, Enter
  async function changeDate(title: string, day: string) {
    const button = await hydrated(hrPage.getByRole("button", { name: `Change date of ${title}`, exact: true }));
    await button.focus();
    await hrPage.keyboard.press("Enter");
    const dialog = hrPage.getByRole("dialog", { name: "Change date" });
    await dialog.getByLabel("Due date").fill(day);
    await dialog.getByLabel("Due date").press("Enter");
    await expect(dialog).toHaveCount(0, slow);
  }

  await changeDate("Step 01", "2031-05-06");
  await expect(sixth.getByRole("link", { name: "Step 01" })).toBeVisible(slow);
  // The full date is text in the day, not only the cell's label
  await expect(sixth.getByText("Tuesday, May 6, 2031")).toHaveCount(1);

  const saved = () => expect(hrPage.getByRole("group", { name: "Calendar" })).toHaveAttribute("aria-busy", "false", slow);

  // Drag with the mouse to another day, and it stays after a reload
  async function drag(title: string, from: typeof sixth, to: typeof sixth) {
    const link = await hydrated(from.getByRole("link", { name: title }));
    await saved();
    const a = (await link.boundingBox())!;
    const b = (await to.boundingBox())!;
    await hrPage.mouse.move(a.x + 5, a.y + a.height / 2);
    await hrPage.mouse.down();
    await hrPage.mouse.move(b.x + b.width / 2, b.y + b.height - 12, { steps: 12 });
    await hrPage.mouse.up();
  }
  await drag("Step 01", sixth, eighth);
  await expect(eighth.getByRole("link", { name: "Step 01" })).toBeVisible(slow);
  await saved();
  await hrPage.reload();
  await expect(eighth.getByRole("link", { name: "Step 01" })).toBeVisible(slow);

  // Dropped on its own day: nothing is sent
  let writes = 0;
  const count = (request: { method(): string; postData(): string | null }) => {
    if (request.method() === "POST" && request.postData()?.includes("dueDate")) writes += 1;
  };
  hrPage.on("request", count);
  await drag("Step 01", eighth, eighth);
  await hrPage.waitForTimeout(1_000);
  hrPage.off("request", count);
  expect(writes).toBe(0);

  // Remove date puts it back under "No due date"
  await (await hydrated(hrPage.getByRole("button", { name: "Change date of Step 01", exact: true }))).click();
  await hrPage.getByRole("dialog", { name: "Change date" }).getByRole("button", { name: "Remove date" }).click();
  await expect(undated.getByRole("link", { name: "Step 01" })).toBeVisible(slow);

  // A busy day: 3 show, the rest behind "+12 more", every one reachable by keyboard
  for (const title of titles) await changeDate(title, "2031-05-06");
  await expect(hrPage.getByRole("group", { name: "Calendar" })).toHaveAttribute("aria-busy", "false", { timeout: 180_000 });
  await expect(sixth.getByRole("link")).toHaveCount(3, slow);
  const more = sixth.getByRole("button", { name: "+12 more on Tuesday, May 6, 2031" });
  await more.focus();
  await hrPage.keyboard.press("Enter");
  await expect(sixth.getByRole("link")).toHaveCount(15);
  // Focus moves to the first task that appeared, so Tab goes on through the rest
  await expect(sixth.getByRole("link").nth(3)).toBeFocused();
  const last = sixth.getByRole("button", { name: "Change date of Step 15", exact: true });
  await last.focus();
  await expect(last).toBeFocused();
  await sixth.getByRole("button", { name: "Show fewer" }).click();
  await expect(sixth.getByRole("link")).toHaveCount(3);

  // The connection drops while a task is being moved: it goes back
  const dropped = async (route: import("@playwright/test").Route, word: string) =>
    route.request().method() === "POST" && route.request().postData()?.includes(word) ? route.abort() : route.continue();
  const lost = async () => {
    const message = hrPage.getByRole("dialog", { name: "Something needs attention" }).or(hrPage.getByRole("alertdialog", { name: "Something needs attention" }));
    await expect(message.getByText("No connection. Try again.")).toBeVisible(slow);
    await message.getByRole("button", { name: "I understand" }).click();
  };
  await saved();
  await hrPage.route("**/projects/**", (route) => dropped(route, "dueDate"));
  await drag("Step 01", sixth, eighth);
  await lost();
  await expect(sixth.getByRole("link", { name: "Step 01" })).toBeVisible(slow);
  await expect(eighth.getByRole("link", { name: "Step 01" })).toHaveCount(0);
  await hrPage.unroute("**/projects/**");

  // A phone has nowhere to drop, so nothing there can be picked up
  await (await hydrated(hrPage.getByRole("button", { name: "Change date of Step 02", exact: true }))).click();
  await hrPage.getByRole("dialog", { name: "Change date" }).getByRole("button", { name: "Remove date" }).click();
  await expect(undated.getByRole("link", { name: "Step 02" })).toBeVisible(slow);
  await expect(undated.locator("[data-draggable]")).toHaveCount(1);
  await hrPage.setViewportSize({ width: 390, height: 844 });
  await expect(undated.getByRole("link", { name: "Step 02" })).toBeVisible();
  await expect(undated.locator("[data-draggable]")).toHaveCount(0);
  await hrPage.setViewportSize({ width: 1280, height: 900 });

  // The same on the board view
  await hrPage.goto(url);
  const inTodo = hrPage.getByRole("region", { name: /^To do/ });
  const inDoing = hrPage.getByRole("region", { name: /^In progress/ });
  await hydrated(inTodo.getByLabel("Move Step 01 to"));
  await hrPage.route("**/projects/**", (route) => dropped(route, "beforeCardId"));
  await inTodo.getByLabel("Move Step 01 to").selectOption({ label: "In progress" });
  await lost();
  await expect(inTodo.getByRole("link", { name: "Step 01" })).toBeVisible(slow);
  await expect(inDoing.getByRole("link", { name: "Step 01" })).toHaveCount(0);
  await hrPage.unroute("**/projects/**");
  await hrPage.goto(`${url}?view=calendar&month=2031-05`);

  // The panel opens over the same month and closes back to it
  await sixth.getByRole("link", { name: "Step 01" }).click();
  await hrPage.waitForURL(/view=calendar&month=2031-05&card=/, { timeout: 90_000 });
  await (await hydrated(hrPage.getByRole("dialog", { name: "Step 01" }).getByRole("button", { name: "Close" }))).click();
  await hrPage.waitForURL(/view=calendar&month=2031-05$/, slow);

  await (await hydrated(hrPage.getByRole("link", { name: "Next month" }))).click();
  await hrPage.waitForURL(/month=2031-06/, slow);
  await expect(hrPage.getByRole("heading", { level: 2, name: "June 2031" })).toBeVisible(slow);

  // A viewer reads it and cannot move anything
  const viewerPage = await signedIn(browser, second);
  await viewerPage.goto(`${url}?view=calendar&month=2031-05`);
  await expect(viewerPage.getByRole("cell", { name: "Tuesday, May 6, 2031" }).getByRole("link", { name: "Step 01" })).toBeVisible(slow);
  await expect(viewerPage.getByRole("button", { name: /^Change date of/ })).toHaveCount(0);
  await expect(viewerPage.locator("[data-draggable]")).toHaveCount(0);

  // On a phone: a list of days, no grid
  await viewerPage.setViewportSize({ width: 390, height: 844 });
  await expect(viewerPage.getByRole("table")).toHaveCount(0);
  const day = viewerPage.getByRole("region", { name: "Tuesday, May 6, 2031" });
  await expect(day.getByRole("link", { name: "Step 01" })).toBeVisible(slow);
  await viewerPage.context().close();

  // Archived while the calendar is open: the drag is refused and the task goes back
  await hrPage.goto(`${url}?view=calendar&month=2031-05`);
  await hydrated(sixth.getByRole("link", { name: "Step 01" }));
  const other = await hrPage.context().newPage();
  await other.goto(`${url}/settings`);
  await (await hydrated(other.getByRole("button", { name: "Archive board" }))).click();
  await other.getByRole("alertdialog").getByRole("button", { name: "Archive board" }).click();
  await other.waitForURL(/\/projects$/, slow);
  await other.close();
  await drag("Step 01", sixth, eighth);
  const problem = hrPage.getByRole("dialog", { name: "Something needs attention" }).or(hrPage.getByRole("alertdialog", { name: "Something needs attention" }));
  await expect(problem.getByText("This board is archived.", { exact: true })).toBeVisible(slow);
  await problem.getByRole("button", { name: "I understand" }).click();
  await expect(sixth.getByRole("link", { name: "Step 01" })).toBeVisible(slow);
  await expect(eighth.getByRole("link", { name: "Step 01" })).toHaveCount(0);
});

test("a new board starts from a template, and HR saves a board as one", async ({ browser }) => {
  test.setTimeout(600_000);
  const patient = { timeout: 90_000 };
  // Their own account: one that signed in earlier already has two-step sign-in set up
  const maker = await createEmployeeAccount("Tess", `Maker${stamp}`, { roles: ["team_lead", "employee"] });
  const leadPage = await signedIn(browser, maker);
  leadPage.setDefaultTimeout(90_000);

  await leadPage.goto("/projects");
  await (await hydrated(leadPage.getByRole("button", { name: "New board" }))).click();
  const dialog = leadPage.getByRole("dialog", { name: "New board" });
  const name = `From template ${stamp}`;
  await dialog.getByLabel("Board name").fill(name);
  await dialog.getByLabel("Start from").selectOption({ label: "Offboarding" });
  await expect(dialog.getByLabel("Board name")).toHaveValue(name);
  const key = dialog.getByLabel("Last working day");
  await expect(key).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  await key.fill("");
  await expect(dialog.getByRole("button", { name: "Create board" })).toBeDisabled();
  await key.fill("2031-05-16");
  await expect(dialog.getByText("Collect equipment")).toBeVisible();
  await dialog.getByRole("button", { name: "Create board" }).click();
  await leadPage.waitForURL(/\/projects\/[0-9a-f-]{36}$/, patient);
  const made = leadPage.url();
  await expect(leadPage.getByRole("link", { name: "Collect equipment" })).toBeVisible(patient);
  await leadPage.goto(`${made}?view=calendar&month=2031-05`);
  await expect(leadPage.getByRole("cell", { name: "Friday, May 16, 2031" }).getByRole("link", { name: "Collect equipment" })).toBeVisible(patient);

  // A team lead cannot save or manage templates
  await leadPage.goto(`${made}/settings`);
  await expect(leadPage.getByRole("heading", { name: "Labels", exact: true })).toBeVisible(patient);
  await expect(leadPage.getByRole("heading", { name: "Save as template" })).toHaveCount(0);
  await leadPage.goto("/settings/board-templates");
  await expect(leadPage.getByText(/not found|could not be found/i).first()).toBeVisible(patient);

  // HR saves a board of their own
  const source = `Monthly source ${stamp}`;
  const templateName = `Monthly cycle ${stamp}`;
  await hrPage.goto("/projects");
  await (await hydrated(hrPage.getByRole("button", { name: "New board" }))).click();
  await hrPage.getByLabel("Board name").fill(source);
  await hrPage.getByRole("button", { name: "Create board" }).click();
  await hrPage.waitForURL(/\/projects\/[0-9a-f-]{36}$/, patient);
  const sourceUrl = hrPage.url();
  const todo = hrPage.getByRole("region", { name: /^To do/ });
  await (await hydrated(todo.getByLabel("New task in To do"))).fill("Check certificates");
  await todo.getByRole("button", { name: "Add task" }).click();
  await expect(todo.getByRole("link", { name: "Check certificates" })).toBeVisible(patient);

  await hrPage.goto(`${sourceUrl}/settings`);
  const save = hrPage.getByRole("region", { name: "Save as template" });
  await (await hydrated(save.getByLabel("Template name"))).fill(templateName);
  await save.getByLabel("What is it for?").fill("The checks we run every month.");
  await save.getByLabel("What to call the key date").fill("First day of the month");
  await expect(save.getByText("Everyone who can make a board will see these titles and checklist items.")).toBeVisible();
  await expect(save.getByText("Will be saved: 3 columns, 1 task")).toBeVisible(patient);
  await expect(save.getByText("Check certificates")).toBeVisible();
  await save.getByRole("button", { name: "Save template" }).click();
  await expect(save.getByText(`Saved "${templateName}".`)).toBeVisible(patient);

  await leadPage.goto("/projects");
  await (await hydrated(leadPage.getByRole("button", { name: "New board" }))).click();
  await expect(leadPage.getByLabel("Start from").getByRole("option", { name: templateName })).toHaveCount(1);

  await hrPage.goto("/settings/board-templates");
  const row = hrPage.getByRole("row").filter({ hasText: templateName });
  await (await hydrated(row.getByRole("button", { name: "Edit" }))).click();
  const edit = hrPage.getByRole("dialog", { name: `Edit ${templateName}` });
  await edit.getByLabel("What is it for?").fill("Reworded.");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(row.getByText("Reworded.")).toBeVisible(patient);
  await row.getByRole("button", { name: "Archive" }).click();
  await hrPage.getByRole("alertdialog").getByRole("button", { name: "Archive template" }).click();
  await expect(row).toHaveCount(0, patient);
  await expect(hrPage.getByRole("row").filter({ hasText: "New client onboarding wave" })).toBeVisible();

  await leadPage.reload();
  await (await hydrated(leadPage.getByRole("button", { name: "New board" }))).click();
  await expect(leadPage.getByLabel("Start from").getByRole("option", { name: "Offboarding" })).toHaveCount(1);
  await expect(leadPage.getByLabel("Start from").getByRole("option", { name: templateName })).toHaveCount(0);
  await leadPage.context().close();
});

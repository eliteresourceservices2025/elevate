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

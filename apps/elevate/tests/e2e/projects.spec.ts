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

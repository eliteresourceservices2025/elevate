import { expect, test, type Page } from "@playwright/test";
import { createEmployeeAccount, hydrated, signInEnrollingMfa } from "./helpers";

// The Support desk end to end: a VA files a My hours ticket with a screenshot; their lead answers (with a note the VA never sees)
// and resolves it. Times show in Arizona and Manila.

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const slow = { timeout: 30_000 };

test("a VA files a ticket and their lead answers and resolves it", async ({ browser }) => {
  test.setTimeout(300_000);
  const stamp = Date.now();
  const lead = await createEmployeeAccount("Lia", `Lead${stamp}`, { roles: ["team_lead", "employee"] });
  const va = await createEmployeeAccount("Vic", `Va${stamp}`, { managerId: lead.employeeId });
  const subject = `Clock stopped ${stamp}`;
  const note = `Private note ${stamp}`;

  const page: Page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signInEnrollingMfa(page, va);
  await page.goto("/support");
  await (await hydrated(page.getByRole("button", { name: "New ticket" }))).click();
  await page.getByRole("radio", { name: /My hours/ }).check();
  await page.getByLabel("Short title").fill(subject);
  await page.getByLabel("What happened?").fill("My clock stopped in the middle of the shift and did not start again.");
  await page.getByLabel("Day affected").fill(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix" }).format(new Date()));
  // Hours need a screenshot before anything can be sent
  await expect(page.getByRole("button", { name: "Send ticket" })).toBeDisabled();
  await page.getByLabel(/Screenshot of the problem/).setInputFiles({ name: "clock.png", mimeType: "image/png", buffer: PNG_1X1 });
  await page.getByRole("button", { name: "Send ticket" }).click();

  await page.waitForURL(/\/support\/[0-9a-f-]{36}/, slow);
  await expect(page.getByRole("heading", { level: 1, name: subject })).toBeVisible(slow);
  await expect(page.getByText(/HD-\d{4}/).first()).toBeVisible();
  await expect(page.getByText(/ AZ · .* Manila/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "View screenshot 1" })).toBeVisible();
  const ticketUrl = page.url();
  const id = ticketUrl.split("/").pop()!;

  // The lead finds it on the desk, adds a note, replies, resolves
  const desk: Page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signInEnrollingMfa(desk, lead);
  await desk.goto("/support-desk");
  await desk.getByRole("link", { name: subject }).click(slow);
  await desk.waitForURL(new RegExp(`/support-desk/${id}`), slow);
  await (await hydrated(desk.getByRole("checkbox", { name: /Internal note/ }))).check();
  await desk.getByLabel("Internal note", { exact: true }).fill(note);
  await desk.getByRole("button", { name: "Save internal note" }).click();
  const thread = desk.getByRole("list", { name: "Replies and status changes" });
  await expect(thread.getByText(note)).toBeVisible(slow);
  await desk.getByRole("checkbox", { name: /Internal note/ }).uncheck();
  await desk.getByLabel("Reply").fill(`Was extra time approved? ${stamp}`);
  await desk.getByRole("button", { name: "Send reply" }).click();
  await expect(thread.getByText(`Was extra time approved? ${stamp}`)).toBeVisible(slow);
  await desk.getByRole("button", { name: "Mark resolved" }).click();
  await expect(desk.getByText("Resolved").first()).toBeVisible(slow);

  await page.goto(ticketUrl);
  await expect(page.getByText(`Was extra time approved? ${stamp}`)).toBeVisible(slow);
  await expect(page.getByText("Resolved").first()).toBeVisible();
  await expect(page.getByText(note)).toHaveCount(0);
});

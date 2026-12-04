import { expect, test } from "@playwright/test";
import { makePdf } from "../helpers/resume-files";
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

/** The first bytes of a small MP4 file: enough for the type check, which reads only the start. */
const TINY_MP4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);

test("HR uploads a resume and a video resume, previews them and archives the resume", async ({ browser }) => {
  test.setTimeout(300_000);
  const slow = { timeout: 30_000 };
  const stamp = Date.now();
  const name = `Joy Reyes ${stamp}`;

  const hr = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(hr, await createHrAccount());
  await hr.goto("/talent-pool");
  await hr.getByRole("button", { name: "Add applicant" }).click();
  await waitForHydration(hr, "input[name=fullName]");
  await hr.getByRole("dialog").getByLabel("Full name").fill(name);
  await hr.getByRole("dialog").getByRole("button", { name: "Add to the pool" }).click();
  await expect(hr.getByRole("dialog")).toBeHidden(slow);
  await hr.getByRole("link", { name }).first().click();
  await hr.waitForURL(/\/talent-pool\/[0-9a-f-]{36}/, slow);

  const files = hr.getByRole("region", { name: "Files" });
  await expect(files.getByText("Never upload client records or anything with patient details.")).toBeVisible(slow);
  await expect(files.getByText("No resume yet.")).toBeVisible();
  await expect(files.getByText("No video resume yet.")).toBeVisible();

  // A resume (PDF), shown in the page
  const pdf = Buffer.from(await makePdf(["Joy Reyes", "Medical virtual assistant"]));
  await waitForHydration(hr, "input[type=file][accept='.pdf,.docx']");
  await files.locator("input[type=file][accept='.pdf,.docx']").first().setInputFiles({ name: "joy-reyes-cv.pdf", mimeType: "application/pdf", buffer: pdf });
  await expect(files.getByText("joy-reyes-cv.pdf")).toBeVisible(slow);
  await expect(files.getByText("No resume yet.")).toHaveCount(0);
  await files.getByRole("button", { name: "View" }).first().click();
  const frame = files.locator("iframe[title='joy-reyes-cv.pdf']");
  await expect(frame).toHaveAttribute("src", /\/api\/talent-pool\/files\/[0-9a-f-]{36}\?mode=preview/);
  const preview = await hr.request.get((await frame.getAttribute("src"))!);
  expect(preview.status()).toBe(200);
  expect(preview.headers()["content-type"]).toBe("application/pdf");

  // A video resume, played from our own route
  await files.locator("input[type=file][accept^='video/']").setInputFiles({ name: "intro.mp4", mimeType: "video/mp4", buffer: TINY_MP4 });
  await expect(files.getByText("intro.mp4")).toBeVisible(slow);
  await expect(files.locator("video")).toHaveAttribute("src", /\/api\/talent-pool\/files\/[0-9a-f-]{36}\?mode=play/);

  // The list shows the video
  await hr.goto(`/talent-pool?q=${stamp}&view=cards`);
  await expect(hr.getByText("Video ready")).toBeVisible(slow);
  await hr.goBack();

  // Archiving the resume takes it off the profile
  const resumeItem = hr.getByRole("region", { name: "Files" }).getByRole("listitem").filter({ hasText: "joy-reyes-cv.pdf" });
  await resumeItem.getByRole("button", { name: "Archive" }).click();
  await hr.getByRole("alertdialog").getByRole("button", { name: /Archive/ }).click();
  await expect(hr.getByRole("region", { name: "Files" }).getByText("No resume yet.")).toBeVisible(slow);
});

test("HR schedules an initial interview, records the result and a follow-up, marks the person passed (Active pool), and finds it on the interviews page", async ({ browser }) => {
  test.setTimeout(300_000);
  const slow = { timeout: 30_000 };
  const stamp = Date.now();
  const name = `Lea Bautista ${stamp}`;
  // Tomorrow in Arizona: a new HR account has no clock setting, so it sees the company's zone.
  const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix" }).format(new Date(Date.now() + 86_400_000));

  const hr = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(hr, await createHrAccount());
  await hr.goto("/talent-pool");
  await hr.getByRole("button", { name: "Add applicant" }).click();
  await waitForHydration(hr, "input[name=fullName]");
  await hr.getByRole("dialog").getByLabel("Full name").fill(name);
  await hr.getByRole("dialog").getByRole("button", { name: "Add to the pool" }).click();
  await expect(hr.getByRole("dialog")).toBeHidden(slow);
  await hr.getByRole("link", { name }).first().click();
  await hr.waitForURL(/\/talent-pool\/[0-9a-f-]{36}/, slow);

  // Schedule the initial interview (system checks are no longer scheduled)
  const checks = hr.getByRole("region", { name: "Interviews and system check" });
  await expect(checks.getByText("No interviews yet.")).toBeVisible(slow);
  await expect(checks.getByText(/Not yet: passed initial interview and system check/)).toBeVisible(slow);
  await checks.getByRole("button", { name: "Schedule an interview" }).click();
  await waitForHydration(hr, "#event-new-kind");
  const dialog = hr.getByRole("dialog");
  await expect(dialog.getByLabel("What it is").locator("option")).toHaveText(["Initial interview", "Client interview"]);
  await dialog.getByLabel("Date and time").fill(`${tomorrow}T09:30`);
  await dialog.getByLabel("Meeting link or place (optional)").fill("https://meet.example.com/lea-interview");
  await dialog.getByRole("button", { name: "Schedule" }).click();
  await expect(dialog).toBeHidden(slow);
  await expect(checks.getByText(/9:30 AM/)).toBeVisible(slow);
  await expect(checks.getByText("Scheduled", { exact: true })).toBeVisible(slow);

  // Its result
  await checks.getByRole("button", { name: "Record outcome" }).click();
  await hr.getByRole("dialog").getByLabel("Outcome").selectOption("pass");
  await hr.getByRole("dialog").getByLabel("Remark (optional)").fill("Clear English, good typing");
  await hr.getByRole("dialog").getByRole("button", { name: "Save outcome" }).click();
  await expect(checks.getByText("Clear English, good typing", { exact: true })).toBeVisible(slow);
  // A finished interview can no longer be moved
  await expect(checks.getByRole("button", { name: "Change" })).toHaveCount(0);

  // Passed initial interview and system check: one mark, which moves them to Active pool
  await checks.getByRole("button", { name: "Passed initial interview and system check" }).click();
  await waitForHydration(hr, "#passed-note");
  await hr.getByRole("dialog").getByLabel("Remark (optional)").fill("Internet 50 Mbps");
  await hr.getByRole("dialog").getByRole("button", { name: "Mark as passed" }).click();
  await expect(hr.getByRole("dialog")).toBeHidden(slow);
  await expect(checks.getByText(/Passed initial interview and system check · .* · Internet 50 Mbps/)).toBeVisible(slow);
  await expect(hr.getByRole("region", { name: "Status history" }).getByText("Internet 50 Mbps")).toBeVisible(slow);

  // A follow-up
  await hr.getByRole("button", { name: "Log a follow-up" }).click();
  await waitForHydration(hr, "#follow-up-about");
  await hr.getByRole("dialog").getByLabel("About").selectOption("system_check");
  await hr.getByRole("dialog").getByLabel("How").selectOption("whatsapp");
  await hr.getByRole("dialog").getByRole("button", { name: "Log follow-up" }).click();
  await expect(hr.getByRole("region", { name: /^Follow-ups/ }).getByText(/WhatsApp/)).toBeVisible(slow);

  // The list shows them as passed, in Active pool
  await hr.goto(`/talent-pool?q=${stamp}&sc=pass`);
  const row = hr.getByRole("row").filter({ hasText: name });
  await expect(row.getByText("Passed", { exact: true })).toBeVisible(slow);
  await expect(row.getByText("Active pool", { exact: true })).toBeVisible(slow);

  // The interviews page, its own menu item, on tomorrow
  await (await openMenu(hr, "Pool interviews")).click();
  await hr.waitForURL("**/talent-pool/interviews", slow);
  await expect(hr.getByRole("heading", { level: 1, name: "Pool interviews" })).toBeVisible(slow);
  await hr.getByRole("link", { name: "Next day" }).click();
  await hr.waitForURL(`**/talent-pool/interviews?day=${tomorrow}`, slow);
  const entry = hr.getByRole("row").filter({ hasText: name });
  await expect(entry.getByText("9:30 AM")).toBeVisible(slow);
  await expect(entry.getByText("Passed", { exact: true })).toBeVisible(slow);
});

test("HR shares an applicant with a client by link; the client, signed out, asks to interview them and HR sees it", async ({ browser }) => {
  test.setTimeout(300_000);
  const slow = { timeout: 30_000 };
  const stamp = Date.now();
  const name = `Lorna Bautista ${stamp}`;
  const linkName = `Prior auth VA ${stamp}`;

  const hr = await (await browser.newContext()).newPage();
  await signInEnrollingMfa(hr, await createHrAccount());
  await hr.goto("/talent-pool");
  await hr.getByRole("button", { name: "Add applicant" }).click();
  await waitForHydration(hr, "input[name=fullName]");
  await hr.getByRole("dialog").getByLabel("Full name").fill(name);
  await hr.getByRole("dialog").getByLabel("Email").fill(`lorna.${stamp}.e2e@example.com`);
  await hr.getByRole("dialog").getByRole("button", { name: "Add to the pool" }).click();
  await expect(hr.getByRole("dialog")).toBeHidden(slow);
  await hr.getByRole("link", { name }).first().click();
  await hr.waitForURL(/\/talent-pool\/[0-9a-f-]{36}/, slow);
  await hr.getByRole("button", { name: "Record consent" }).click();
  await waitForHydration(hr, "#consent-agreed");
  await hr.getByRole("dialog").getByLabel(/The applicant agreed/).check();
  await hr.getByRole("dialog").getByLabel("How they agreed").selectOption("email");
  await hr.getByRole("dialog").getByRole("button", { name: "Record consent" }).click();
  await expect(hr.getByText("Lasts until")).toBeVisible(slow);
  await expect(hr.getByRole("region", { name: "Client links" }).getByText("Not on a client link.")).toBeVisible();

  // Tick her in the list and make a link
  await hr.goto(`/talent-pool?q=${stamp}`);
  await waitForHydration(hr, "#pool-bulk-action");
  await hr.getByLabel(`Select ${name}`).first().check();
  await hr.getByLabel("Do this").selectOption("share_new");
  const form = hr.getByRole("form", { name: "New client link" });
  await form.getByLabel("Link name").fill(linkName);
  await form.getByLabel("Message to the client (optional)").fill("Here is the applicant we talked about.");
  await form.getByRole("button", { name: "Make the link" }).click();
  const linkBox = hr.getByLabel("Client link", { exact: true });
  await expect(linkBox).toHaveValue(/\/shared\/[A-Za-z0-9_-]{43}$/, slow);
  const url = new URL(await linkBox.inputValue());

  // The client, with no account and a fresh browser
  const clientContext = await browser.newContext();
  const client = await clientContext.newPage();
  const response = await client.goto(url.pathname);
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response?.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  await expect(client.getByRole("heading", { level: 1, name: linkName })).toBeVisible(slow);
  await expect(client.getByText("Here is the applicant we talked about.")).toBeVisible();
  await expect(client.getByRole("heading", { level: 2, name })).toBeVisible();
  await expect(client.getByRole("link", { name: `lorna.${stamp}.e2e@example.com` })).toBeVisible();
  await waitForHydration(client, "textarea");
  await client.getByLabel("Note (optional)").fill("Please set up a call on Tuesday.");
  await client.getByLabel("Your name (optional)").fill("Dana");
  await client.getByRole("button", { name: "Interview this person" }).click();
  await expect(client.getByText("You answered: Interview this person.")).toBeVisible(slow);
  expect(await clientContext.cookies()).toEqual([]);
  const stored = await client.evaluate(() => [localStorage.length, sessionStorage.length]);
  expect(stored[1]).toBe(0);

  // A wrong link shows the same neutral page
  await client.goto(`/shared/${"A".repeat(43)}`);
  await expect(client.getByRole("heading", { level: 1, name: "This link is no longer available" })).toBeVisible(slow);

  // HR sees the answer on the link's page and on her profile
  await hr.goto("/talent-pool/shares");
  await hr.getByRole("link", { name: linkName }).click();
  await hr.waitForURL(/\/talent-pool\/shares\/[0-9a-f-]{36}/, slow);
  const people = hr.getByRole("region", { name: /People on the link/ });
  await expect(people.getByText("Interview this person")).toBeVisible(slow);
  await expect(people.getByText("Please set up a call on Tuesday.")).toBeVisible();
  await expect(hr.getByText("Opened once")).toBeVisible();

  // Turned off, the client's link shows nothing
  await hr.getByRole("button", { name: "Turn off" }).click();
  await hr.getByRole("alertdialog").getByRole("button", { name: /Turn/ }).click();
  await expect(hr.getByText(/^Turned off/).first()).toBeVisible(slow);
  await client.goto(url.pathname);
  await expect(client.getByRole("heading", { level: 1, name: "This link is no longer available" })).toBeVisible(slow);
});

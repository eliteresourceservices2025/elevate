import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type BrowserContext, type Page } from "@playwright/test";
import { signInEnrollingMfa } from "../e2e/helpers";
import { ensureShotAccount } from "./accounts";
import { seedDemoData, startDemoCases } from "./demo-data";
import { dress } from "./dress";
import { PAYROLL_ARTICLES } from "./payroll-articles";
import { SHOTS, type RoleKey, type Shot } from "./shots";

// Takes the screenshots listed in shots.ts. See docs/modules/help-center.md. Local database only (the e2e helpers refuse anything else).

const ASSETS = path.join(process.cwd(), "content", "help", "assets");

// One throwaway account per role, with fake names, so every picture is taken as that role would see the screen.
const PEOPLE: Record<RoleKey, { first: string; last: string; roles: string[] }> = {
  super_admin: { first: "Ana", last: "Reyes", roles: ["super_admin"] },
  hr_admin: { first: "Maria", last: "Santos", roles: ["hr_admin"] },
  team_lead: { first: "Daniel", last: "Brooks", roles: ["team_lead"] },
  recruiter: { first: "Emily", last: "Carter", roles: ["recruiter"] },
  employee: { first: "Joy", last: "Villanueva", roles: [] },
};

/**
 * A used database holds announcements and policies that open a pop-up; it covers the page, so a step cannot click and a picture shows
 * the pop-up. These are the tool's own fake accounts, so it acknowledges or closes them.
 */
async function acknowledgeAll(context: BrowserContext) {
  const page: Page = await context.newPage();
  await page.goto("/dashboard");
  const button = page.locator("[data-popup-queue]").getByRole("button", { name: /^(I acknowledge|Close and continue|Close)$/ }).first();
  for (let i = 0; i < 60; i++) {
    const shown = await button.waitFor({ timeout: 5_000 }).then(() => true, () => false);
    if (!shown) break;
    // The pop-up may close or move on while we reach for it: the next turn looks again
    await button.click({ timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(800);
  }
  await page.close();
}

test("take the Help center screenshots", async ({ browser }) => {
  const only = (process.env.HELP_ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  // The payroll guides have their own capture (capture-payroll.spec.ts); a run for only those leaves this one alone, so it neither
  // resets the shared screenshot accounts nor adds demo data.
  test.skip(only.length > 0 && only.every((name) => (PAYROLL_ARTICLES as readonly string[]).includes(name)), "Only payroll guides were asked for.");
  const shots: Shot[] = only.length ? SHOTS.filter((s) => only.includes(s.article)) : SHOTS;
  if (shots.length === 0) throw new Error(`No screenshot is listed for: ${only.join(", ")}`);

  await seedDemoData();

  const contexts = new Map<RoleKey, BrowserContext>();
  const contextFor = async (role: RoleKey) => {
    let context = contexts.get(role);
    if (!context) {
      context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
      const page = await context.newPage();
      const who = PEOPLE[role];
      await signInEnrollingMfa(page, await ensureShotAccount(who.first, who.last, who.roles));
      await page.close();
      await acknowledgeAll(context);
      contexts.set(role, context);
    }
    return context;
  };

  // Onboarding and offboarding cases are made through the real screens as HR
  {
    const page = await (await contextFor("hr_admin")).newPage();
    await startDemoCases(page);
    await page.close();
    // The demo announcement asks for an acknowledgment too
    await acknowledgeAll(await contextFor("hr_admin"));
  }

  // Where named parts of each picture are (x, y, width, height in picture pixels): the narrated videos zoom to them
  const boxFile = path.join(ASSETS, "_boxes.json");
  const boxes: Record<string, Record<string, { x: number; y: number; w: number; h: number }>> = existsSync(boxFile) ? JSON.parse(readFileSync(boxFile, "utf8")) : {};
  const failures: string[] = [];
  const taken: { article: string; file: string; alt: string }[] = [];
  for (const shot of shots) {
    // Another site (Safe Voice) gets a clean browser: no sign-in, so no ELEVATE cookie can reach it
    const clean = shot.anonymous ? await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "light" }) : null;
    const page = await (clean ?? (await contextFor(shot.role))).newPage();
    try {
      if (shot.viewport) await page.setViewportSize(shot.viewport);
      const url = typeof shot.path === "string" ? shot.path : await shot.path(page);
      await page.goto(url);
      await shot.ready?.(page).first().waitFor({ state: "visible", timeout: 30_000 });
      await shot.prepare?.(page);
      await page.waitForLoadState("networkidle").catch(() => {});
      await dress(page, shot.highlight?.(page) ?? []);
      await page.waitForTimeout(400);
      const found: Record<string, { x: number; y: number; w: number; h: number }> = {};
      for (const [name, locate] of Object.entries(shot.targets ?? {})) {
        const box = (await locate(page).count()) ? await locate(page).first().boundingBox() : null;
        if (box && (box.width < 4 || box.height < 4)) console.log(`  note  ${shot.article}/${shot.file}: target "${name}" has no size (hidden?)`);
        else if (box) found[name] = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) };
        else console.log(`  note  ${shot.article}/${shot.file}: target "${name}" not found`);
      }
      boxes[`${shot.article}/${shot.file}`] = found;
      mkdirSync(path.join(ASSETS, shot.article), { recursive: true });
      await page.screenshot({ path: path.join(ASSETS, shot.article, `${shot.file}.png`) });
      taken.push({ article: shot.article, file: `${shot.file}.png`, alt: shot.alt });
      console.log(`  ok  ${shot.article}/${shot.file}`);
    } catch (error) {
      failures.push(`${shot.article}/${shot.file}: ${(error as Error).message.split("\n")[0]}`);
      console.log(`  FAILED  ${shot.article}/${shot.file}`);
    } finally {
      await page.close();
      await clean?.close();
    }
  }
  for (const context of contexts.values()) await context.close();

  writeFileSync(boxFile, `${JSON.stringify(boxes, null, 2)}
`);
  // The list of pictures taken (with their captions): a partial run updates only its own entries
  const listFile = path.join(ASSETS, "_shots.json");
  const earlier: typeof taken = existsSync(listFile) && only.length ? JSON.parse(readFileSync(listFile, "utf8")) : [];
  const merged = [...earlier.filter((e) => !taken.some((t) => t.article === e.article && t.file === e.file)), ...taken];
  writeFileSync(listFile, `${JSON.stringify(merged, null, 2)}\n`);
  if (failures.length) throw new Error(`${failures.length} screenshot(s) failed:\n${failures.join("\n")}`);
});

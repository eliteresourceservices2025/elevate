import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The client link (no account) must never set a cookie or write browser storage, never log anything, and must keep the no-referrer,
// no-framing and noindex rules. This scans every file of the public side.

const root = join(__dirname, "..", "..");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const PUBLIC_FILES = [
  ...walk(join(root, "app", "shared")),
  ...walk(join(root, "app", "api", "shared")),
  join(root, "modules", "talent-pool", "share-public.ts"),
  join(root, "modules", "talent-pool", "components", "shared-view.tsx"),
];

describe("the public client link", () => {
  it("covers the page, its routes and its component", () => {
    expect(PUBLIC_FILES.length).toBeGreaterThanOrEqual(6);
  });

  it.each(PUBLIC_FILES.map((f) => [f.slice(root.length + 1), f]))("%s writes no cookie or browser storage", (_name, file) => {
    const src = readFileSync(file, "utf8");
    for (const banned of [/cookies\s*\(/, /document\.cookie/, /localStorage/, /sessionStorage/, /indexedDB/, /set-cookie/i, /console\.log/, /requireUser/]) expect(src).not.toMatch(banned);
  });

  it("logs no token: errors print only the error's name", () => {
    for (const f of PUBLIC_FILES) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/console\.error\(([^;]*)\);/g)) expect(m[1]).toMatch(/error instanceof Error \? error\.name : "unknown error"/);
    }
  });

  it("never lets a browser keep a file answer: no max-age on the routes", () => {
    for (const f of walk(join(root, "app", "api", "shared"))) expect(readFileSync(f, "utf8")).not.toMatch(/max-age/);
  });

  it("the video player loads nothing until the client presses play", () => {
    expect(readFileSync(join(root, "modules", "talent-pool", "components", "shared-view.tsx"), "utf8")).toContain('preload="none"');
  });

  it("is never indexed, framed, cached or sent on in a Referer", () => {
    const config = readFileSync(join(root, "..", "next.config.ts"), "utf8");
    const block = config.slice(config.indexOf('source: "/shared/:path*"'), config.indexOf('source: "/api/shared/:path*"'));
    expect(block).toContain('"Referrer-Policy", value: "no-referrer"');
    expect(block).toContain("frame-ancestors 'none'");
    expect(block).toContain('"Cache-Control", value: "no-store"');
    expect(readFileSync(join(root, "app", "shared", "layout.tsx"), "utf8")).toContain("robots: { index: false, follow: false }");
  });
});

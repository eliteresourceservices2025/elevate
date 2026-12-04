import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The client pipeline writes only its own tables. A client and a recruiting opening are made through the people and recruiting
// service functions (one write path each), never by inserting into their tables here; recruiting's schema is never imported.

const dir = __dirname;
const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : /\.(ts|tsx)$/.test(f) && !f.endsWith(".test.ts") ? [join(d, f)] : []));
const sources = files(dir).map((f) => ({ file: f, text: readFileSync(f, "utf8") }));

describe("client pipeline boundaries", () => {
  it("never imports the recruiting or payroll schema", () => {
    for (const s of sources) expect(s.text, s.file).not.toMatch(/@\/modules\/(recruiting|payroll|invoices)\/schema/);
  });
  it("never writes to another module's table", () => {
    const foreign = /\.(insert|update|delete)\((clients|employees|jobOpenings|clientAssignments|users)\)/;
    for (const s of sources) expect(s.text, s.file).not.toMatch(foreign);
  });
  it("puts no note text in a notification", () => {
    const jobs = sources.find((s) => s.file.endsWith("jobs.ts"));
    expect(jobs?.text).not.toMatch(/\bopen\(|decrypt\(|[nN]otesEnc|[nN]oteEnc/);
  });
});

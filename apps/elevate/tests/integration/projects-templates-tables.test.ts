import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { makeUser, rows, uniq, type TestUser } from "./support-desk-helpers";

// The board templates table: archived, never deleted; what a template holds is written once; live names are unique.

const refused = async (q: ReturnType<typeof sql>) => {
  const error = await rows(q).then(
    () => null,
    (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
  );
  expect(error, "the database should have refused").not.toBeNull();
  return error as string;
};

let who: TestUser;
beforeAll(async () => {
  who = await makeUser("pjtpl", ["hr_admin"]);
});

const add = async (name: string, dateLabel = "Start date") =>
  (await rows<{ id: string }>(sql`insert into ops.board_templates (name, description, date_label, content_enc, created_by) values (${name}, '', ${dateLabel}, 'sealed', ${who.id}) returning id`))[0].id;

describe("board templates", () => {
  it("has row level security on", async () => {
    const [table] = await rows<{ relrowsecurity: boolean }>(sql`select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'ops' and c.relname = 'board_templates'`);
    expect(table?.relrowsecurity).toBe(true);
  });

  it("is never deleted or emptied, and what it holds is written once", async () => {
    const id = await add(`Template ${uniq("t")}`);
    await refused(sql`delete from ops.board_templates where id = ${id}`);
    await refused(sql`truncate ops.board_templates`);
    await refused(sql`update ops.board_templates set content_enc = 'changed' where id = ${id}`);
    await refused(sql`update ops.board_templates set created_at = now() - interval '1 day' where id = ${id}`);
    const other = await makeUser("pjtpl2", ["hr_admin"]);
    await refused(sql`update ops.board_templates set created_by = ${other.id} where id = ${id}`);
    await rows(sql`update ops.board_templates set name = ${`Renamed ${uniq("t")}`}, description = 'New words', date_label = 'Go-live day', archived_at = now() where id = ${id}`);
  });

  it("keeps live names apart whatever the capitals, and frees a name once archived", async () => {
    const name = `Monthly ${uniq("t")}`;
    const first = await add(name);
    await refused(sql`insert into ops.board_templates (name, description, date_label, content_enc, created_by) values (${name.toUpperCase()}, '', 'Day', 'sealed', ${who.id})`);
    await rows(sql`update ops.board_templates set archived_at = now() where id = ${first}`);
    await add(name);
    await refused(sql`update ops.board_templates set archived_at = null where id = ${first}`);
  });

  it("checks the name and date label lengths", async () => {
    await expect(add("ab")).rejects.toThrow();
    await expect(add("x".repeat(81))).rejects.toThrow();
    await expect(add(`Fine ${uniq("t")}`, "")).rejects.toThrow();
    await expect(add(`Fine ${uniq("t")}`, "x".repeat(41))).rejects.toThrow();
  });
});

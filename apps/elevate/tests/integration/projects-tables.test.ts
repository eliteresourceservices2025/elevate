import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { makeUser, rows, type TestUser } from "./support-desk-helpers";

// The boards' database guards: nothing is deleted, history is append-only, a removed mark stays, a card sits in its own board's column.

const refused = async (q: ReturnType<typeof sql>) => {
  const error = await rows(q).then(
    () => null,
    (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
  );
  expect(error, "the database should have refused").not.toBeNull();
  return error as string;
};
const one = async (q: ReturnType<typeof sql>) => (await rows<{ id: string }>(q))[0].id;

let who: TestUser;
let board: string;
let other: string;
let column: string;
let otherColumn: string;
let card: string;

beforeAll(async () => {
  who = await makeUser("pjt", ["hr_admin"]);
  board = await one(sql`insert into ops.boards (name, created_by) values ('A board', ${who.id}) returning id`);
  other = await one(sql`insert into ops.boards (name, created_by) values ('Another board', ${who.id}) returning id`);
  column = await one(sql`insert into ops.board_columns (board_id, name, rank) values (${board}, 'To do', 'i') returning id`);
  otherColumn = await one(sql`insert into ops.board_columns (board_id, name, rank) values (${other}, 'To do', 'i') returning id`);
  card = await one(sql`insert into ops.cards (board_id, column_id, rank, title, created_by) values (${board}, ${column}, 'i', 'A card', ${who.id}) returning id`);
});

describe("boards", () => {
  it("turns row level security on for every table", async () => {
    const tables = await rows<{ relname: string; relrowsecurity: boolean }>(sql`
      select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'ops' and c.relkind = 'r' and (c.relname like 'board%' or c.relname like 'card%')`);
    expect(tables.map((t) => t.relname).sort()).toEqual(
      ["board_columns", "board_labels", "board_members", "board_templates", "boards", "card_assignees", "card_checklist_items", "card_comment_revisions", "card_comments", "card_events", "card_files", "card_labels", "card_watchers", "cards"],
    );
    expect(tables.filter((t) => !t.relrowsecurity)).toEqual([]);
  });

  it("never deletes a board, column or card", async () => {
    await refused(sql`delete from ops.cards where id = ${card}`);
    await refused(sql`delete from ops.board_columns where id = ${column}`);
    await refused(sql`delete from ops.boards where id = ${board}`);
  });

  it("keeps a card on its board and in one of that board's columns", async () => {
    await refused(sql`insert into ops.cards (board_id, column_id, rank, title, created_by) values (${board}, ${otherColumn}, 'j', 'Wrong column', ${who.id})`);
    await refused(sql`update ops.cards set column_id = ${otherColumn} where id = ${card}`);
    await refused(sql`update ops.cards set board_id = ${other}, column_id = ${otherColumn} where id = ${card}`);
  });

  it("keeps comments and history as written", async () => {
    const comment = await one(sql`insert into ops.card_comments (card_id, author_user_id, body_enc) values (${card}, ${who.id}, 'sealed') returning id`);
    await refused(sql`update ops.card_comments set body_enc = 'changed' where id = ${comment}`);
    await refused(sql`delete from ops.card_comments where id = ${comment}`);
    await rows(sql`update ops.card_comments set removed_at = now() where id = ${comment}`);
    await refused(sql`update ops.card_comments set removed_at = null where id = ${comment}`);
    await refused(sql`update ops.card_comments set removed_at = now() + interval '1 hour' where id = ${comment}`);

    const revision = await one(sql`insert into ops.card_comment_revisions (comment_id, body_enc) values (${comment}, 'sealed') returning id`);
    await refused(sql`update ops.card_comment_revisions set body_enc = 'changed' where id = ${revision}`);
    await refused(sql`delete from ops.card_comment_revisions where id = ${revision}`);

    const event = await one(sql`insert into ops.card_events (card_id, actor_user_id, kind) values (${card}, ${who.id}, 'created') returning id`);
    await refused(sql`update ops.card_events set kind = 'column' where id = ${event}`);
    await refused(sql`delete from ops.card_events where id = ${event}`);
  });

  it("marks checklist items and files removed once, and only an unfinished upload can be deleted", async () => {
    const item = await one(sql`insert into ops.card_checklist_items (card_id, text_enc, rank) values (${card}, 'sealed', 'i') returning id`);
    await refused(sql`delete from ops.card_checklist_items where id = ${item}`);
    await rows(sql`update ops.card_checklist_items set removed_at = now() where id = ${item}`);
    await refused(sql`update ops.card_checklist_items set removed_at = null where id = ${item}`);

    const file = (path: string) => one(sql`insert into ops.card_files (card_id, uploaded_by, storage_path, file_name, mime) values (${card}, ${who.id}, ${path}, 'a.pdf', 'application/pdf') returning id`);
    const waiting = await file(`cards/${randomUUID()}`);
    await rows(sql`delete from ops.card_files where id = ${waiting}`);
    const done = await file(`cards/${randomUUID()}`);
    await rows(sql`update ops.card_files set size_bytes = 10, sha256 = 'abc' where id = ${done}`);
    await refused(sql`delete from ops.card_files where id = ${done}`);
    await refused(sql`update ops.card_files set sha256 = 'def' where id = ${done}`);
    await refused(sql`update ops.card_files set storage_path = 'elsewhere' where id = ${done}`);
    await rows(sql`update ops.card_files set removed_at = now() where id = ${done}`);
    await refused(sql`update ops.card_files set removed_at = null where id = ${done}`);
  });

  it("allows one live task per support ticket", async () => {
    const ticket = await one(sql`
      insert into ops.support_tickets (requester_user_id, category, route, subject_enc, body_enc, first_reply_due_at)
      values (${who.id}, 'other', 'desk', 'x', 'y', now()) returning id`);
    const task = () => sql`insert into ops.cards (board_id, column_id, rank, title, created_by, ticket_id) values (${board}, ${column}, 'k', 'Follow up', ${who.id}, ${ticket}) returning id`;
    const first = await one(task());
    await refused(task());
    await rows(sql`update ops.cards set archived_at = now() where id = ${first}`);
    await rows(task());
  });

  it("compares ranks byte by byte, like the app does", async () => {
    const found = await rows<{ table_name: string; collation_name: string | null }>(sql`
      select table_name, collation_name from information_schema.columns
      where table_schema = 'ops' and column_name = 'rank' order by table_name`);
    expect(found.map((f) => `${f.table_name}:${f.collation_name}`)).toEqual(["board_columns:C", "card_checklist_items:C", "cards:C"]);
  });
});

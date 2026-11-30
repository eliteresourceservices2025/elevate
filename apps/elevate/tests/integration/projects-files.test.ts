import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { EXE_BYTES, FakeStorage, PDF_BYTES, PNG_BYTES } from "./fake-storage";
import { audits, boardName, columnsOf, staff, va, type Person, type TestUser } from "./projects-helpers";
import { rows } from "./support-desk-helpers";

// Files on cards: judged by their bytes, private, opened by short links that are audited, never for a contractor/VA.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));

const { setDocumentStorage } = await import("@/modules/documents/storage");
const boards = await import("@/modules/projects/board-actions");
const cards = await import("@/modules/projects/card-actions");
const files = await import("@/modules/projects/file-actions");
const queries = await import("@/modules/projects/card-queries");
const { purgeCardUploads } = await import("@/modules/projects/jobs");

const fake = new FakeStorage();
const refused = { ok: false, error: "You do not have access to do that." };
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const as = (u: TestUser) => {
  current.user = u;
};
const must = <T>(result: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error);
  return result.data;
};
const zip = (text: string) => new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode(text)]);

let owner: Person;
let viewer: Person;
let outsider: Person;
beforeAll(async () => {
  setDocumentStorage(fake);
  owner = await staff("pfowner");
  viewer = await staff("pfviewer", "executive");
  outsider = await staff("pfout", "hr_admin");
});

async function setup() {
  as(owner.user);
  const { id: board } = must(await boards.createBoard({ name: boardName(), description: "" }));
  must(await boards.setMember({ boardId: board, userId: viewer.user.id, role: "viewer" }));
  const [todo] = await columnsOf(board);
  const { id: card } = must(await cards.createCard({ boardId: board, columnId: todo.id, title: "A card with files" }));
  return { board, card };
}

async function upload(card: string, bytes: Uint8Array, name: string, mime: string) {
  const asked = await files.requestCardUpload({ cardId: card, name, mime, size: bytes.length });
  if (!asked.ok) return asked;
  fake.put("project-files", asked.data.path, bytes);
  const done = await files.finalizeCardUpload({ fileId: asked.data.fileId });
  return done.ok ? { ok: true as const, data: asked.data } : { ...done, path: asked.data.path, fileId: asked.data.fileId };
}
const rowsFor = (card: string) => rows<{ id: string; file_name: string; sha256: string | null; removed_at: Date | null; storage_path: string }>(sql`select id, file_name, sha256, removed_at, storage_path from ops.card_files where card_id = ${card}`);

describe("adding a file", () => {
  it("keeps a good file under a safe name, shows it to members and links to it for 60 seconds, audited", async () => {
    const s = await setup();
    const made = must(await upload(s.card, PDF_BYTES, "..\\..\\Secret <plan>.exe", "application/pdf"));
    const [row] = await rowsFor(s.card);
    expect(row).toMatchObject({ file_name: "Secret plan.pdf", removed_at: null });
    expect(row.sha256).toHaveLength(64);

    for (const person of [owner, viewer]) {
      as(person.user);
      const seen = await queries.getCard(s.card);
      expect("files" in seen && seen.files.map((f) => [f.id, f.name, f.size])).toEqual([[made.fileId, "Secret plan.pdf", PDF_BYTES.length]]);
      expect(must(await files.openCardFile({ fileId: made.fileId })).url).toContain("expires=60");
    }
    expect(await audits(s.card, "projects.file_open")).toHaveLength(2);
    expect(JSON.stringify(await rows(sql`select metadata from ops.audit_log where target_id = ${s.card}`))).not.toContain("Secret");
    expect((await queries.getBoard(s.board)).columns[0].cards[0].files).toBe(1);
  });

  it("refuses wrong bytes, macros, a mismatched type and an oversize file, and removes what arrived", async () => {
    const s = await setup();
    const bad = { ok: false, error: "That file cannot be used. Add a PDF, JPG, PNG, WEBP, DOC or DOCX under 10 MB, without macros." };
    for (const [bytes, name, mime] of [
      [EXE_BYTES, "a.pdf", "application/pdf"],
      [zip("[Content_Types].xml word/ vbaProject.bin"), "macro.docx", DOCX],
      [PNG_BYTES, "picture.pdf", "application/pdf"],
      [new Uint8Array(10 * 1024 * 1024 + 1).fill(1, 0, 1), "huge.pdf", "application/pdf"],
    ] as const) {
      const asked = must(await files.requestCardUpload({ cardId: s.card, name, mime, size: 100 }));
      fake.put("project-files", asked.path, bytes);
      expect(await files.finalizeCardUpload({ fileId: asked.fileId })).toEqual(bad);
      expect(fake.objects.has(fake.key("project-files", asked.path))).toBe(false);
    }
    expect(await rowsFor(s.card)).toEqual([]);
    expect((await files.requestCardUpload({ cardId: s.card, name: "x.xlsx", mime: "application/vnd.ms-excel", size: 100 })).ok).toBe(false);
    expect((await files.requestCardUpload({ cardId: s.card, name: "x.pdf", mime: "application/pdf", size: 10 * 1024 * 1024 + 1 })).ok).toBe(false);
  });

  it("can finish later when the file has not arrived, and finishing twice does nothing", async () => {
    const s = await setup();
    const asked = must(await files.requestCardUpload({ cardId: s.card, name: "a.pdf", mime: "application/pdf", size: PDF_BYTES.length }));
    expect(await files.finalizeCardUpload({ fileId: asked.fileId })).toEqual({ ok: false, error: "The file did not upload. Try again." });
    fake.put("project-files", asked.path, PDF_BYTES);
    must(await files.finalizeCardUpload({ fileId: asked.fileId }));
    must(await files.finalizeCardUpload({ fileId: asked.fileId }));
    expect(await audits(s.card, "projects.file_add")).toHaveLength(1);
    expect(await files.finalizeCardUpload({ fileId: randomUUID() })).toEqual({ ok: false, error: "That upload is no longer there. Add the file again." });
  });

  it("keeps 20 files on a card and 6 unfinished uploads per person", async () => {
    const s = await setup();
    for (let i = 0; i < 6; i++) must(await files.requestCardUpload({ cardId: s.card, name: `w${i}.pdf`, mime: "application/pdf", size: 10 }));
    expect(await files.requestCardUpload({ cardId: s.card, name: "seven.pdf", mime: "application/pdf", size: 10 })).toEqual({ ok: false, error: "You have unfinished uploads. Try again tomorrow." });

    const full = await setup();
    await rows(sql`delete from ops.card_files where sha256 is null`);
    for (let i = 0; i < 20; i++) must(await upload(full.card, PDF_BYTES, `f${i}.pdf`, "application/pdf"));
    expect(await files.requestCardUpload({ cardId: full.card, name: "one-more.pdf", mime: "application/pdf", size: 10 })).toEqual({ ok: false, error: "A task has 20 files at most." });
    const [first] = await rowsFor(full.card);
    must(await files.removeCardFile({ fileId: first.id }));
    expect((await upload(full.card, PDF_BYTES, "one-more.pdf", "application/pdf")).ok).toBe(true);
  });
});

describe("who may touch a file", () => {
  it("lets viewers read only, and keeps strangers and the assigned contractor out", async () => {
    const s = await setup();
    const made = must(await upload(s.card, PDF_BYTES, "a.pdf", "application/pdf"));
    const person = await va();
    must(await cards.setAssignees({ cardId: s.card, userIds: [person.user.id] }));

    as(viewer.user);
    expect(await files.requestCardUpload({ cardId: s.card, name: "b.pdf", mime: "application/pdf", size: 10 })).toEqual(refused);
    expect(await files.removeCardFile({ fileId: made.fileId })).toEqual(refused);
    for (const user of [outsider.user, person.user]) {
      as(user);
      expect(await files.openCardFile({ fileId: made.fileId })).toEqual(refused);
      expect(await files.requestCardUpload({ cardId: s.card, name: "b.pdf", mime: "application/pdf", size: 10 })).toEqual(refused);
      expect(await files.removeCardFile({ fileId: made.fileId })).toEqual(refused);
    }
    // An HR person who is only assigned gets the card-only view: no files either.
    await rows(sql`insert into ops.card_assignees (card_id, user_id) values (${s.card}, ${outsider.user.id})`);
    as(outsider.user);
    expect(await files.openCardFile({ fileId: made.fileId })).toEqual(refused);
    expect("files" in (await queries.getCard(s.card))).toBe(false);
  });

  it("hides a removed file from everyone and destroys it, and refuses changes on an archived board", async () => {
    const s = await setup();
    const made = must(await upload(s.card, PDF_BYTES, "a.pdf", "application/pdf"));
    const second = must(await upload(s.card, PDF_BYTES, "b.pdf", "application/pdf"));
    must(await files.removeCardFile({ fileId: made.fileId }));
    expect(await files.openCardFile({ fileId: made.fileId })).toEqual({ ok: false, error: "That file was removed." });
    expect(fake.objects.has(fake.key("project-files", made.path))).toBe(false);
    const seen = await queries.getCard(s.card);
    expect("files" in seen && seen.files.map((f) => f.id)).toEqual([second.fileId]);

    must(await boards.archiveBoard({ boardId: s.board }));
    const archived = { ok: false, error: "This board is archived." };
    expect(await files.removeCardFile({ fileId: second.fileId })).toEqual(archived);
    expect(await files.requestCardUpload({ cardId: s.card, name: "c.pdf", mime: "application/pdf", size: 10 })).toEqual(archived);
    expect((await files.openCardFile({ fileId: second.fileId })).ok).toBe(true);
  });
});

describe("the clean-up", () => {
  it("deletes uploads never finished after a day, and only those", async () => {
    const s = await setup();
    const kept = must(await upload(s.card, PDF_BYTES, "kept.pdf", "application/pdf"));
    const unfinished = must(await files.requestCardUpload({ cardId: s.card, name: "never.pdf", mime: "application/pdf", size: 10 }));
    fake.put("project-files", unfinished.path, PDF_BYTES);
    expect((await purgeCardUploads(new Date())).purged).toBe(0);
    const tomorrow = new Date(Date.now() + 25 * 3_600_000);
    expect((await purgeCardUploads(tomorrow)).purged).toBeGreaterThanOrEqual(1);
    expect((await rowsFor(s.card)).map((r) => r.id)).toEqual([kept.fileId]);
    expect(fake.objects.has(fake.key("project-files", unfinished.path))).toBe(false);
    expect(fake.objects.has(fake.key("project-files", kept.path))).toBe(true);
  });
});

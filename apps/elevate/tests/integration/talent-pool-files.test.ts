import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";
import { makeDocx } from "../helpers/resume-files";
import { EXE_BYTES, FakeStorage, MP4_BYTES, PDF_BYTES } from "./fake-storage";

// Real-database tests for applicant pool files: the three-step upload (request, browser upload, finalize), the byte checks, and archiving.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.22" }) }));

const { db } = await import("@/lib/db");
const { setDocumentStorage } = await import("@/modules/documents/storage");
const actions = await import("@/modules/talent-pool/actions");
const files = await import("@/modules/talent-pool/file-actions");

const storage = new FakeStorage();
setDocumentStorage(storage);

type TestUser = { id: string; email: string; roles: RoleSlug[] };
let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const as = (u: TestUser) => {
  current.user = u;
};
function data<T>(r: { ok: boolean; data?: T; error?: string }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data as T;
}

async function makeUser(label: string, roles: RoleSlug[]): Promise<TestUser> {
  const id = randomUUID();
  const email = `${uniq(label)}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  for (const r of roles) await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${r})`);
  return { id, email, roles };
}

let recruiter: TestUser;
let hr: TestUser;
beforeAll(async () => {
  recruiter = await makeUser("tpfrec", ["recruiter", "employee"]);
  hr = await makeUser("tpfhr", ["hr_admin", "employee"]);
});

const newApplicant = async () => {
  as(recruiter);
  return data<{ id: string }>(await actions.saveApplicant({ fullName: "Joy Reyes", email: `${uniq("joy")}@example.com` })).id;
};

const PDF = { kind: "resume", fileName: "Joy Reyes CV.pdf", mimeType: "application/pdf" } as const;
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Request, then put the bytes where the ticket says (what the browser does), then finalize. */
async function upload(applicantId: string, meta: { kind: string; fileName: string; mimeType: string }, bytes: Uint8Array) {
  const ticket = data<{ id: string; bucket: string; path: string; token: string; contentType: string }>(await files.requestPoolFileUpload({ applicantId, ...meta, sizeBytes: bytes.length }));
  storage.put(ticket.bucket, ticket.path, bytes);
  return { ticket, result: await files.finalizePoolFileUpload({ id: ticket.id }) };
}

describe("uploading files", () => {
  it("stores a PDF resume, active with its checksum, audited without the file name", async () => {
    const applicantId = await newApplicant();
    const { ticket, result } = await upload(applicantId, PDF, PDF_BYTES);
    expect(ticket.bucket).toBe("recruiting-docs");
    expect(ticket.path).toMatch(new RegExp(`^pool/${applicantId}/[0-9a-f-]{36}\\.pdf$`));
    expect(data(result)).toEqual({ id: ticket.id, kind: "resume", fileName: "Joy Reyes CV.pdf", sizeBytes: PDF_BYTES.length });
    const [f] = await rows<{ state: string; sha256: string; uploaded_by: string }>(sql`select state, sha256, uploaded_by from talent.pool_files where id = ${ticket.id}`);
    expect(f.state).toBe("active");
    expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(f.uploaded_by).toBe(recruiter.id);
    const audit = await rows<{ metadata: unknown; target_id: string }>(sql`select metadata, target_id from ops.audit_log where action = 'pool.file_add' and target_id = ${ticket.id}`);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain("Joy Reyes");
  });

  it("stores a Word portfolio", async () => {
    const applicantId = await newApplicant();
    const docx = makeDocx(["Portfolio", "Sample work"]);
    const { result } = await upload(applicantId, { kind: "portfolio", fileName: "portfolio.docx", mimeType: DOCX_MIME }, docx);
    expect(data<{ kind: string }>(result).kind).toBe("portfolio");
  });

  it("stores an MP4 video resume in its own bucket", async () => {
    const applicantId = await newApplicant();
    const { ticket, result } = await upload(applicantId, { kind: "video", fileName: "intro.mp4", mimeType: "video/mp4" }, MP4_BYTES);
    expect(ticket.bucket).toBe("applicant-videos");
    expect(ticket.path).toMatch(new RegExp(`^${applicantId}/[0-9a-f-]{36}\\.mp4$`));
    expect(data<{ kind: string }>(result).kind).toBe("video");
  });

  it("refuses a program sent as a PDF, removing the stored file and the row", async () => {
    const applicantId = await newApplicant();
    const { ticket, result } = await upload(applicantId, PDF, EXE_BYTES);
    expect(result).toEqual({ ok: false, error: "That file is not a PDF or Word document (or it contains macros), so it was not saved." });
    expect(storage.objects.has(storage.key(ticket.bucket, ticket.path))).toBe(false);
    expect(await rows(sql`select id from talent.pool_files where id = ${ticket.id}`)).toHaveLength(0);
  });

  it("refuses a PDF sent as a video", async () => {
    const applicantId = await newApplicant();
    const { result } = await upload(applicantId, { kind: "video", fileName: "intro.mp4", mimeType: "video/mp4" }, PDF_BYTES);
    expect(result).toEqual({ ok: false, error: "That file is not an MP4 or WebM video, so it was not saved." });
  });

  it("refuses a video over 200 MB before anything is uploaded", async () => {
    const applicantId = await newApplicant();
    const r = await files.requestPoolFileUpload({ applicantId, kind: "video", fileName: "big.mp4", mimeType: "video/mp4", sizeBytes: 200 * 1024 * 1024 + 1 });
    expect(r).toEqual({ ok: false, error: "A video can be up to 200 MB." });
  });

  it("says so when the file never arrived, and a second finalize finds nothing", async () => {
    const applicantId = await newApplicant();
    const ticket = data<{ id: string }>(await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: 1000 }));
    expect(await files.finalizePoolFileUpload({ id: ticket.id })).toEqual({ ok: false, error: "We did not receive the file. Try uploading it again." });
    expect(await files.finalizePoolFileUpload({ id: ticket.id })).toEqual({ ok: false, error: "That upload was not found." });
  });

  it("does not let someone else finish another person's upload", async () => {
    const applicantId = await newApplicant();
    const ticket = data<{ id: string; bucket: string; path: string }>(await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: PDF_BYTES.length }));
    storage.put(ticket.bucket, ticket.path, PDF_BYTES);
    as(hr);
    expect(await files.finalizePoolFileUpload({ id: ticket.id })).toEqual({ ok: false, error: "That upload was not found." });
  });

  it("refuses files for an archived applicant", async () => {
    const applicantId = await newApplicant();
    data(await actions.archiveApplicant({ applicantId }));
    const r = await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: 1000 });
    expect(r).toEqual({ ok: false, error: "Restore them first." });
  });

  it("keeps at most 10 active files of one kind", async () => {
    const applicantId = await newApplicant();
    for (let i = 0; i < 10; i++) {
      await db.execute(
        sql`insert into talent.pool_files (applicant_id, kind, bucket, path, file_name, mime_type, size_bytes, sha256, state, uploaded_by) values (${applicantId}, 'resume', 'recruiting-docs', ${`pool/${applicantId}/${randomUUID()}.pdf`}, 'cv.pdf', 'application/pdf', 10, 'x', 'active', ${recruiter.id})`,
      );
    }
    const r = await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: 1000 });
    expect(r).toEqual({ ok: false, error: "Archive an older resume first (10 at most)." });
  });
});

describe("unfinished uploads", () => {
  it("limits unfinished uploads from the last day only, so old ones never lock someone out", async () => {
    const uploader = await makeUser("tpfpend", ["recruiter", "employee"]);
    as(uploader);
    const applicantId = data<{ id: string }>(await actions.saveApplicant({ fullName: "Ana Cruz", email: `${uniq("ana")}@example.com` })).id;
    const addPending = (age: string) =>
      db.execute(
        sql`insert into talent.pool_files (applicant_id, kind, bucket, path, file_name, mime_type, size_bytes, state, uploaded_by, created_at) values (${applicantId}, 'portfolio', 'recruiting-docs', ${`pool/${applicantId}/${randomUUID()}.pdf`}, 'p.pdf', 'application/pdf', 10, 'pending', ${uploader.id}, now() - ${age}::interval)`,
      );
    for (let i = 0; i < 20; i++) await addPending("2 days");
    expect((await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: 1000 })).ok).toBe(true);
    for (let i = 0; i < 19; i++) await addPending("1 hour");
    expect(await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: 1000 })).toEqual({ ok: false, error: "Too many uploads are unfinished. Wait for them, or try again tomorrow." });
  });
});

describe("archiving a file", () => {
  it("sets it archived and writes an audit row", async () => {
    const applicantId = await newApplicant();
    const { ticket } = await upload(applicantId, PDF, PDF_BYTES);
    data(await files.archivePoolFile({ id: ticket.id }));
    const [f] = await rows<{ state: string; archived_at: Date | null }>(sql`select state, archived_at from talent.pool_files where id = ${ticket.id}`);
    expect(f.state).toBe("archived");
    expect(f.archived_at).not.toBeNull();
    expect(await rows(sql`select id from ops.audit_log where action = 'pool.file_archive' and target_id = ${ticket.id}`)).toHaveLength(1);
    expect(await files.archivePoolFile({ id: ticket.id })).toEqual({ ok: false, error: "That file was not found." });
  });
});

describe("opening files", () => {
  it("opens an active file in each mode it supports, and lists it on the profile", async () => {
    const { openPoolFile } = await import("@/modules/talent-pool/files");
    const { getPoolApplicant } = await import("@/modules/talent-pool/queries");
    const applicantId = await newApplicant();
    const pdf = (await upload(applicantId, PDF, PDF_BYTES)).ticket;
    const video = (await upload(applicantId, { kind: "video", fileName: "intro.mp4", mimeType: "video/mp4" }, MP4_BYTES)).ticket;

    expect(await openPoolFile(recruiter, pdf.id, "preview")).toMatchObject({ kind: "pdf", applicantId });
    expect(await openPoolFile(recruiter, pdf.id, "download")).toMatchObject({ kind: "download", url: expect.stringContaining("expires=60") });
    expect(await openPoolFile(recruiter, video.id, "play")).toMatchObject({ kind: "play", url: expect.stringContaining("expires=300") });
    expect(await openPoolFile(recruiter, video.id, "preview")).toBeNull();
    expect(await openPoolFile(recruiter, pdf.id, "play")).toBeNull();
    expect(await openPoolFile(recruiter, "not-an-id", "download")).toBeNull();

    const detail = await getPoolApplicant(applicantId);
    expect(detail!.files.map((f) => f.id)).toEqual([video.id, pdf.id]);
    expect(detail!.files[0]).toMatchObject({ kind: "video", fileName: "intro.mp4", sizeBytes: MP4_BYTES.length });
  });

  it("does not open pending or archived files", async () => {
    const { openPoolFile } = await import("@/modules/talent-pool/files");
    const applicantId = await newApplicant();
    const pending = data<{ id: string }>(await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: 1000 }));
    expect(await openPoolFile(recruiter, pending.id, "download")).toBeNull();
    const { ticket } = await upload(applicantId, PDF, PDF_BYTES);
    data(await files.archivePoolFile({ id: ticket.id }));
    expect(await openPoolFile(recruiter, ticket.id, "download")).toBeNull();
  });
});

describe("erasing removes the files", () => {
  it("marks every file erased, removes the stored objects and records when", async () => {
    const { openPoolFile } = await import("@/modules/talent-pool/files");
    const applicantId = await newApplicant();
    const pdf = (await upload(applicantId, PDF, PDF_BYTES)).ticket;
    const video = (await upload(applicantId, { kind: "video", fileName: "intro.mp4", mimeType: "video/mp4" }, MP4_BYTES)).ticket;
    const pending = data<{ id: string; bucket: string; path: string }>(await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: PDF_BYTES.length }));
    storage.put(pending.bucket, pending.path, PDF_BYTES);
    as(hr);
    data(await actions.eraseApplicant({ applicantId, confirm: "ERASE" }));

    const after = await rows<{ id: string; state: string; file_name: string; storage_removed_at: Date | null }>(sql`select id, state, file_name, storage_removed_at from talent.pool_files where applicant_id = ${applicantId}`);
    expect(after).toHaveLength(3);
    for (const f of after) {
      expect(f.state).toBe("erased");
      expect(f.file_name).not.toContain("Joy");
      // The unfinished upload is removed too but not recorded as done: the browser could still finish it, so the daily job looks again.
      if (f.id === pending.id) expect(f.storage_removed_at).toBeNull();
      else expect(f.storage_removed_at).not.toBeNull();
    }
    for (const t of [pdf, video, pending]) expect(storage.objects.has(storage.key(t.bucket, t.path))).toBe(false);
    expect(await openPoolFile(hr, pdf.id, "download")).toBeNull();
  });

  it("removes a file that finished uploading after the person was erased", async () => {
    const applicantId = await newApplicant();
    const pending = data<{ id: string; bucket: string; path: string }>(await files.requestPoolFileUpload({ applicantId, ...PDF, sizeBytes: PDF_BYTES.length }));
    as(hr);
    data(await actions.eraseApplicant({ applicantId, confirm: "ERASE" }));
    // The upload was still on its way: its removal is not recorded as done, so the daily job tries again after the token expires.
    const [row] = await rows<{ storage_removed_at: Date | null }>(sql`select storage_removed_at from talent.pool_files where id = ${pending.id}`);
    expect(row.storage_removed_at).toBeNull();
    storage.put(pending.bucket, pending.path, PDF_BYTES);
    as(recruiter);
    expect(await files.finalizePoolFileUpload({ id: pending.id })).toEqual({ ok: false, error: "That upload was not found." });
    expect(storage.objects.has(storage.key(pending.bucket, pending.path))).toBe(false);
  });

  it("still erases when storage is down, leaving the removal for the daily job", async () => {
    const applicantId = await newApplicant();
    const pdf = (await upload(applicantId, PDF, PDF_BYTES)).ticket;
    as(hr);
    storage.failRemovals = 1;
    data(await actions.eraseApplicant({ applicantId, confirm: "ERASE" }));
    const [f] = await rows<{ state: string; storage_removed_at: Date | null }>(sql`select state, storage_removed_at from talent.pool_files where id = ${pdf.id}`);
    expect(f).toEqual({ state: "erased", storage_removed_at: null });
    const [a] = await rows<{ anonymized_at: Date | null }>(sql`select anonymized_at from talent.pool_applicants where id = ${applicantId}`);
    expect(a.anonymized_at).not.toBeNull();
    storage.failRemovals = 0;
  });
});

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";

// The applicant pool's database rules: one active record per email (any letter case), consent columns set together, nothing
// deleted, and status history append-only.

let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const fails = (p: Promise<unknown>) => p.then(() => "ok", (e: Error & { cause?: { message?: string } }) => e.cause?.message ?? e.message);

async function insertApplicant(email: string | null, extra = sql``) {
  const id = randomUUID();
  await db.execute(sql`insert into talent.pool_applicants (id, full_name, email) values (${id}, 'Ana Reyes', ${email}) ${extra}`);
  return id;
}

describe("talent.pool_applicants", () => {
  it("refuses a second active record with the same email in another letter case", async () => {
    const base = uniq("ana");
    await insertApplicant(`${base}@example.com`);
    expect(await fails(insertApplicant(`${base.toUpperCase()}@EXAMPLE.com`))).toMatch(/pool_applicants_email_idx|duplicate key/);
  });

  it("allows the email again once the first record is archived", async () => {
    const email = `${uniq("bea")}@example.com`;
    const first = await insertApplicant(email);
    await db.execute(sql`update talent.pool_applicants set archived_at = now() where id = ${first}`);
    expect(await fails(insertApplicant(email))).toBe("ok");
  });

  it("allows several people with no email", async () => {
    await insertApplicant(null);
    expect(await fails(insertApplicant(null))).toBe("ok");
  });

  it("refuses consent without a method", async () => {
    const id = await insertApplicant(`${uniq("cy")}@example.com`);
    expect(await fails(db.execute(sql`update talent.pool_applicants set consent_at = now(), consent_expires_at = now() + interval '1 year' where id = ${id}`))).toMatch(/pool_applicants_consent_chk/);
  });

  it("refuses an unknown status", async () => {
    const id = await insertApplicant(`${uniq("di")}@example.com`);
    expect(await fails(db.execute(sql`update talent.pool_applicants set status = 'maybe' where id = ${id}`))).toMatch(/pool_applicants_status_chk/);
  });

  it("is never deleted", async () => {
    const id = await insertApplicant(`${uniq("ed")}@example.com`);
    expect(await fails(db.execute(sql`delete from talent.pool_applicants where id = ${id}`))).toMatch(/cannot be deleted/);
  });
});

describe("talent.pool_status_history", () => {
  it("is append-only", async () => {
    const id = await insertApplicant(`${uniq("fe")}@example.com`);
    await db.execute(sql`insert into talent.pool_status_history (applicant_id, from_status, to_status) values (${id}, 'pending_vr', 'active_pool')`);
    expect(await fails(db.execute(sql`update talent.pool_status_history set to_status = 'hired' where applicant_id = ${id}`))).not.toBe("ok");
    expect(await fails(db.execute(sql`delete from talent.pool_status_history where applicant_id = ${id}`))).not.toBe("ok");
  });
});

describe("talent.pool_folders", () => {
  it("refuses two active folders with the same name in another letter case", async () => {
    const name = uniq("Medical VA ");
    await db.execute(sql`insert into talent.pool_folders (name) values (${name})`);
    expect(await fails(db.execute(sql`insert into talent.pool_folders (name) values (${name.toUpperCase()})`))).toMatch(/pool_folders_name_idx|duplicate key/);
  });

  it("allows one active membership per applicant and folder", async () => {
    const [f] = (await db.execute(sql`insert into talent.pool_folders (name) values (${uniq("F")}) returning id`)) as unknown as { id: string }[];
    const a = await insertApplicant(`${uniq("gi")}@example.com`);
    await db.execute(sql`insert into talent.pool_folder_members (folder_id, applicant_id) values (${f.id}, ${a})`);
    expect(await fails(db.execute(sql`insert into talent.pool_folder_members (folder_id, applicant_id) values (${f.id}, ${a})`))).not.toBe("ok");
  });
});

describe("talent.pool_files", () => {
  async function insertFile(state: string, extra: { kind?: string } = {}) {
    const applicantId = await insertApplicant(`${uniq("file")}@example.com`);
    const id = randomUUID();
    await db.execute(sql`insert into talent.pool_files (id, applicant_id, kind, bucket, path, file_name, mime_type, size_bytes, sha256, state) values (${id}, ${applicantId}, ${extra.kind ?? "resume"}, 'recruiting-docs', ${`pool/${applicantId}/${id}.pdf`}, 'resume.pdf', 'application/pdf', 1000, ${state === "pending" ? "" : "abc"}, ${state})`);
    return { id, applicantId };
  }

  it("never deletes an active file", async () => {
    const { id } = await insertFile("active");
    expect(await fails(db.execute(sql`delete from talent.pool_files where id = ${id}`))).toMatch(/cannot be deleted/);
  });

  it("deletes an unfinished (pending) upload", async () => {
    const { id } = await insertFile("pending");
    expect(await fails(db.execute(sql`delete from talent.pool_files where id = ${id}`))).toBe("ok");
  });

  it("never moves a file to another person, bucket, path or kind", async () => {
    const { id } = await insertFile("active");
    const other = await insertApplicant(`${uniq("other")}@example.com`);
    for (const change of [sql`applicant_id = ${other}`, sql`bucket = 'employee-docs'`, sql`path = 'elsewhere.pdf'`, sql`kind = 'video'`]) {
      expect(await fails(db.execute(sql`update talent.pool_files set ${change} where id = ${id}`))).toMatch(/cannot change/);
    }
    expect(await fails(db.execute(sql`update talent.pool_files set state = 'archived', archived_at = now() where id = ${id}`))).toBe("ok");
  });

  it("moves only forward: pending to active, active to archived, anything live to erased", async () => {
    const pending = await insertFile("pending");
    expect(await fails(db.execute(sql`update talent.pool_files set state = 'archived' where id = ${pending.id}`))).toMatch(/cannot go from pending to archived/);
    expect(await fails(db.execute(sql`update talent.pool_files set state = 'active', sha256 = 'abc' where id = ${pending.id}`))).toBe("ok");
    const archived = await insertFile("archived");
    expect(await fails(db.execute(sql`update talent.pool_files set state = 'active' where id = ${archived.id}`))).toMatch(/cannot go from archived to active/);
    expect(await fails(db.execute(sql`update talent.pool_files set state = 'erased', file_name = 'Removed file' where id = ${archived.id}`))).toBe("ok");
  });

  it("keeps an erased file erased and nameless; only its removal time may be recorded", async () => {
    const { id } = await insertFile("active");
    expect(await fails(db.execute(sql`update talent.pool_files set file_name = 'renamed.pdf' where id = ${id}`))).toMatch(/name changes only when it is erased/);
    expect(await fails(db.execute(sql`update talent.pool_files set state = 'erased', file_name = 'Removed file' where id = ${id}`))).toBe("ok");
    expect(await fails(db.execute(sql`update talent.pool_files set state = 'active' where id = ${id}`))).toMatch(/cannot go from erased to active/);
    expect(await fails(db.execute(sql`update talent.pool_files set file_name = 'Maria Santos CV.pdf' where id = ${id}`))).toMatch(/erased file cannot change/);
    expect(await fails(db.execute(sql`update talent.pool_files set storage_removed_at = now() where id = ${id}`))).toBe("ok");
  });

  it("refuses an unknown kind or state", async () => {
    expect(await fails(insertFile("active", { kind: "selfie" }))).toMatch(/pool_files_kind_chk/);
    expect(await fails(insertFile("lost"))).toMatch(/pool_files_state_chk/);
  });
});

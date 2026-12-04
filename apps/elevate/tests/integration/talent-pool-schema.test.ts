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

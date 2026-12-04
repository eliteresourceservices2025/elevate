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

describe("interviews, system checks and follow-ups", () => {
  async function insertEvent(kind: string, outcome = "scheduled", extra: { applicantId?: string; clientSql?: ReturnType<typeof sql> } = {}) {
    const applicantId = extra.applicantId ?? (await insertApplicant(`${uniq("ev")}@example.com`));
    const id = randomUUID();
    await db.execute(sql`insert into talent.pool_events (id, applicant_id, kind, starts_at, outcome, remarks, location, client_id) values (${id}, ${applicantId}, ${kind}, now(), ${outcome}, 'Spoke well', 'https://meet.example.com/abc', ${extra.clientSql ?? sql`null`})`);
    return { id, applicantId };
  }
  const erase = (applicantId: string) => db.execute(sql`update talent.pool_applicants set anonymized_at = now() where id = ${applicantId}`);

  it("keeps each outcome on its own kind", async () => {
    expect(await fails(insertEvent("system_check", "pass"))).toMatch(/pool_events_outcome_chk/);
    expect(await fails(insertEvent("initial_interview", "sc_mac"))).toMatch(/pool_events_outcome_chk/);
    expect(await fails(insertEvent("system_check", "sc_needs_upgrade"))).toBe("ok");
    expect(await fails(insertEvent("client_interview", "fail"))).toBe("ok");
  });

  it("has a client only on a client interview", async () => {
    const [client] = (await db.execute(sql`insert into core.clients (name) values (${uniq("Client ")}) returning id`)) as unknown as { id: string }[];
    expect(await fails(insertEvent("initial_interview", "scheduled", { clientSql: sql`${client.id}::uuid` }))).toMatch(/pool_events_client_chk/);
    expect(await fails(insertEvent("client_interview", "scheduled", { clientSql: sql`${client.id}::uuid` }))).toBe("ok");
  });

  it("never deletes an event or moves it to another person or kind", async () => {
    const { id } = await insertEvent("initial_interview");
    const other = await insertApplicant(`${uniq("ev2")}@example.com`);
    expect(await fails(db.execute(sql`delete from talent.pool_events where id = ${id}`))).toMatch(/cannot be deleted/);
    expect(await fails(db.execute(sql`update talent.pool_events set applicant_id = ${other} where id = ${id}`))).toMatch(/cannot change/);
    expect(await fails(db.execute(sql`update talent.pool_events set kind = 'client_interview' where id = ${id}`))).toMatch(/cannot change/);
    expect(await fails(db.execute(sql`update talent.pool_events set outcome = 'confirmed', starts_at = now() + interval '1 day' where id = ${id}`))).toBe("ok");
  });

  it("keeps outcome history and follow-ups append-only, except blanking their text once the person is erased", async () => {
    const { id, applicantId } = await insertEvent("system_check");
    const historyId = randomUUID();
    const followUpId = randomUUID();
    await db.execute(sql`insert into talent.pool_event_history (id, event_id, applicant_id, from_outcome, to_outcome, remark) values (${historyId}, ${id}, ${applicantId}, 'scheduled', 'confirmed', 'Will join on time')`);
    await db.execute(sql`insert into talent.pool_follow_ups (id, applicant_id, about, channel, note) values (${followUpId}, ${applicantId}, 'vr', 'whatsapp', 'Sent the link again')`);

    expect(await fails(db.execute(sql`update talent.pool_event_history set remark = null where id = ${historyId}`))).toMatch(/append-only/);
    expect(await fails(db.execute(sql`update talent.pool_follow_ups set note = null where id = ${followUpId}`))).toMatch(/append-only/);
    expect(await fails(db.execute(sql`delete from talent.pool_follow_ups where id = ${followUpId}`))).toMatch(/append-only/);

    await erase(applicantId);
    expect(await fails(db.execute(sql`update talent.pool_event_history set to_outcome = 'sc_pass', remark = null where id = ${historyId}`))).toMatch(/append-only/);
    expect(await fails(db.execute(sql`update talent.pool_follow_ups set note = 'Something else' where id = ${followUpId}`))).toMatch(/append-only/);
    expect(await fails(db.execute(sql`update talent.pool_event_history set remark = null where id = ${historyId}`))).toBe("ok");
    expect(await fails(db.execute(sql`update talent.pool_follow_ups set note = null where id = ${followUpId}`))).toBe("ok");
    expect(await fails(db.execute(sql`delete from talent.pool_event_history where id = ${historyId}`))).toMatch(/append-only/);
  });

  it("keeps an erase one-way: anonymized_at can be set once and never cleared or moved", async () => {
    const applicantId = await insertApplicant(`${uniq("oneway")}@example.com`);
    await erase(applicantId);
    expect(await fails(db.execute(sql`update talent.pool_applicants set anonymized_at = null where id = ${applicantId}`))).toMatch(/cannot be undone/);
    expect(await fails(db.execute(sql`update talent.pool_applicants set anonymized_at = now() - interval '1 day' where id = ${applicantId}`))).toMatch(/cannot be undone/);
    expect(await fails(db.execute(sql`update talent.pool_applicants set notes = null where id = ${applicantId}`))).toBe("ok");
  });

  it("refuses an unknown follow-up subject or channel, and a length outside 5 to 480 minutes", async () => {
    const applicantId = await insertApplicant(`${uniq("fu")}@example.com`);
    expect(await fails(db.execute(sql`insert into talent.pool_follow_ups (applicant_id, about, channel) values (${applicantId}, 'mood', 'call')`))).toMatch(/pool_follow_ups_about_chk/);
    expect(await fails(db.execute(sql`insert into talent.pool_follow_ups (applicant_id, about, channel) values (${applicantId}, 'vr', 'pigeon')`))).toMatch(/pool_follow_ups_channel_chk/);
    expect(await fails(db.execute(sql`insert into talent.pool_events (applicant_id, kind, starts_at, minutes) values (${applicantId}, 'system_check', now(), 500)`))).toMatch(/pool_events_minutes_chk/);
  });
});

describe("client links", () => {
  async function insertShare() {
    const id = randomUUID();
    await db.execute(sql`insert into talent.pool_shares (id, title, token_hash, expires_at) values (${id}, 'Med VA', ${uniq("hash")}, now() + interval '14 days')`);
    return id;
  }

  it("never deletes a link, keeps its maker, and keeps a turned-off link off", async () => {
    const id = await insertShare();
    expect(await fails(db.execute(sql`delete from talent.pool_shares where id = ${id}`))).toMatch(/cannot be deleted/);
    expect(await fails(db.execute(sql`update talent.pool_shares set created_at = now() - interval '1 day' where id = ${id}`))).toMatch(/cannot change/);
    expect(await fails(db.execute(sql`update talent.pool_shares set revoked_at = now(), view_count = 1 where id = ${id}`))).toBe("ok");
    expect(await fails(db.execute(sql`update talent.pool_shares set revoked_at = null where id = ${id}`))).toMatch(/stays off/);
    expect(await fails(db.execute(sql`update talent.pool_shares set title = 'Renamed', view_count = 2 where id = ${id}`))).toBe("ok");
  });

  it("refuses the same token twice", async () => {
    const hash = uniq("dup");
    await db.execute(sql`insert into talent.pool_shares (title, token_hash, expires_at) values ('A', ${hash}, now())`);
    expect(await fails(db.execute(sql`insert into talent.pool_shares (title, token_hash, expires_at) values ('B', ${hash}, now())`))).toMatch(/pool_shares_token_idx|duplicate key/);
  });

  it("keeps a person on a link once at a time, and lets only the order and a final removal change", async () => {
    const shareId = await insertShare();
    const applicantId = await insertApplicant(`${uniq("item")}@example.com`);
    const other = await insertApplicant(`${uniq("item2")}@example.com`);
    const itemId = randomUUID();
    await db.execute(sql`insert into talent.pool_share_items (id, share_id, applicant_id) values (${itemId}, ${shareId}, ${applicantId})`);
    expect(await fails(db.execute(sql`insert into talent.pool_share_items (share_id, applicant_id) values (${shareId}, ${applicantId})`))).toMatch(/pool_share_items_active_idx|duplicate key/);
    expect(await fails(db.execute(sql`update talent.pool_share_items set applicant_id = ${other} where id = ${itemId}`))).toMatch(/only the order and removal/);
    expect(await fails(db.execute(sql`delete from talent.pool_share_items where id = ${itemId}`))).toMatch(/cannot be deleted/);
    expect(await fails(db.execute(sql`update talent.pool_share_items set sort_order = 3, removed_at = now() where id = ${itemId}`))).toBe("ok");
    expect(await fails(db.execute(sql`update talent.pool_share_items set removed_at = null where id = ${itemId}`))).toMatch(/final/);
    expect(await fails(db.execute(sql`insert into talent.pool_share_items (share_id, applicant_id) values (${shareId}, ${applicantId})`))).toBe("ok");
  });

  it("keeps answers append-only, except blanking both note and name once the person is erased", async () => {
    const shareId = await insertShare();
    const applicantId = await insertApplicant(`${uniq("resp")}@example.com`);
    const id = randomUUID();
    await db.execute(sql`insert into talent.pool_share_responses (id, share_id, applicant_id, decision, note, responder_name) values (${id}, ${shareId}, ${applicantId}, 'interview', 'Strong English', 'Dana')`);
    expect(await fails(db.execute(sql`insert into talent.pool_share_responses (share_id, applicant_id, decision) values (${shareId}, ${applicantId}, 'maybe')`))).toMatch(/decision_chk/);
    expect(await fails(db.execute(sql`update talent.pool_share_responses set note = null, responder_name = null where id = ${id}`))).toMatch(/append-only/);
    await db.execute(sql`update talent.pool_applicants set anonymized_at = now() where id = ${applicantId}`);
    expect(await fails(db.execute(sql`update talent.pool_share_responses set note = null, decision = 'not_fit' where id = ${id}`))).toMatch(/append-only/);
    expect(await fails(db.execute(sql`update talent.pool_share_responses set note = 'Other' where id = ${id}`))).toMatch(/append-only/);
    expect(await fails(db.execute(sql`update talent.pool_share_responses set note = null, responder_name = null where id = ${id}`))).toBe("ok");
    expect(await fails(db.execute(sql`delete from talent.pool_share_responses where id = ${id}`))).toMatch(/append-only/);
  });
});

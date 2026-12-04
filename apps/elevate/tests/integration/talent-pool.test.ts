import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Real-database tests for the applicant pool: records, status history, recorded consent, folders and the privacy erase.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.21" }) }));

const { db } = await import("@/lib/db");
const actions = await import("@/modules/talent-pool/actions");

type TestUser = { id: string; email: string; roles: RoleSlug[] };
let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const as = (u: TestUser) => {
  current.user = u;
};
const idOf = (r: { ok: boolean; data?: { id: string }; error?: string }) => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data!.id;
};
const ok = (r: { ok: boolean; error?: string }) => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
};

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
  recruiter = await makeUser("tprec", ["recruiter", "employee"]);
  hr = await makeUser("tphr", ["hr_admin", "employee"]);
});

const newApplicant = async (extra: Record<string, unknown> = {}) => {
  as(recruiter);
  return idOf(await actions.saveApplicant({ fullName: "Maria Santos", email: `${uniq("maria")}@example.com`, ...extra }));
};

describe("saveApplicant and statuses", () => {
  it("starts at Pending VR and records each change once", async () => {
    const id = await newApplicant();
    const [a] = await rows<{ status: string; created_by: string }>(sql`select status, created_by from talent.pool_applicants where id = ${id}`);
    expect(a).toEqual({ status: "pending_vr", created_by: recruiter.id });
    ok(await actions.setApplicantStatus({ applicantId: id, status: "active_pool", note: "Passed the interview" }));
    const history = await rows<{ from_status: string | null; to_status: string; by_user_id: string }>(sql`select from_status, to_status, by_user_id from talent.pool_status_history where applicant_id = ${id} order by at, id`);
    expect(history.at(-1)).toEqual({ from_status: "pending_vr", to_status: "active_pool", by_user_id: recruiter.id });
    const again = await actions.setApplicantStatus({ applicantId: id, status: "active_pool" });
    expect(again).toEqual({ ok: false, error: "It already has that status." });
  });

  it("refuses a second record with the same email, in any letter case", async () => {
    const email = `${uniq("dup")}@example.com`;
    await newApplicant({ email });
    const r = await actions.saveApplicant({ fullName: "Maria Again", email: email.toUpperCase() });
    expect(r).toEqual({ ok: false, error: "Someone with this email is already in the pool." });
  });

  it("updates details without touching the status", async () => {
    const id = await newApplicant({ status: "active_pool" });
    ok(await actions.saveApplicant({ id, fullName: "Maria L. Santos", positions: "Medical VA", location: "Cavite" }));
    const [a] = await rows<{ full_name: string; positions: string; status: string }>(sql`select full_name, positions, status from talent.pool_applicants where id = ${id}`);
    expect(a).toEqual({ full_name: "Maria L. Santos", positions: "Medical VA", status: "active_pool" });
  });

  it("sets many statuses at once and writes one summary audit row", async () => {
    const a = await newApplicant();
    const b = await newApplicant();
    const r = await actions.bulkSetStatus({ applicantIds: [a, b], status: "pending_system_check" });
    expect(r).toEqual({ ok: true, data: { changed: 2 } });
    const audit = await rows<{ metadata: { count: number } }>(sql`select metadata from ops.audit_log where action = 'pool.bulk_status' and actor_user_id = ${recruiter.id} order by id desc limit 1`);
    expect(audit[0].metadata.count).toBe(2);
  });
});

describe("consent", () => {
  it("records it for 12 months and withdraws it", async () => {
    const id = await newApplicant();
    ok(await actions.recordConsent({ applicantId: id, method: "phone", at: "2026-11-20" }));
    const [a] = await rows<{ consent_method: string; consent_by: string; consent_at: Date; consent_expires_at: Date }>(sql`select consent_method, consent_by, consent_at, consent_expires_at from talent.pool_applicants where id = ${id}`);
    expect(a.consent_method).toBe("phone");
    expect(a.consent_by).toBe(recruiter.id);
    expect(new Date(a.consent_expires_at).toISOString().slice(0, 10)).toBe("2027-11-20");
    ok(await actions.withdrawConsent({ applicantId: id }));
    const [b] = await rows<{ consent_at: Date | null }>(sql`select consent_at from talent.pool_applicants where id = ${id}`);
    expect(b.consent_at).toBeNull();
  });

  it("refuses a date more than 12 months back, or in the future", async () => {
    const id = await newApplicant();
    const old = new Date();
    old.setUTCMonth(old.getUTCMonth() - 13);
    expect((await actions.recordConsent({ applicantId: id, method: "email", at: old.toISOString().slice(0, 10) })).ok).toBe(false);
    const future = new Date(Date.now() + 3 * 86_400_000);
    expect((await actions.recordConsent({ applicantId: id, method: "email", at: future.toISOString().slice(0, 10) })).ok).toBe(false);
  });
});

describe("folders", () => {
  it("refuses a second folder with the same name in another letter case", async () => {
    as(recruiter);
    const name = uniq("Medical VA ");
    idOf(await actions.saveFolder({ name }));
    expect(await actions.saveFolder({ name: name.toUpperCase() })).toEqual({ ok: false, error: "There is already a folder with that name." });
  });

  it("adds and removes people, and archiving a folder leaves the people alone", async () => {
    as(recruiter);
    const folderId = idOf(await actions.saveFolder({ name: uniq("Golden Years ") }));
    const a = await newApplicant();
    const b = await newApplicant();
    ok(await actions.setFolderMembers({ folderId, add: [a, b], remove: [] }));
    ok(await actions.setFolderMembers({ folderId, add: [a], remove: [b] }));
    const active = await rows<{ applicant_id: string }>(sql`select applicant_id from talent.pool_folder_members where folder_id = ${folderId} and removed_at is null`);
    expect(active.map((r) => r.applicant_id)).toEqual([a]);
    ok(await actions.archiveFolder({ id: folderId }));
    const [m] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_folder_members where folder_id = ${folderId} and removed_at is null`);
    expect(m.n).toBe(1);
    const [p] = await rows<{ archived_at: Date | null }>(sql`select archived_at from talent.pool_applicants where id = ${a}`);
    expect(p.archived_at).toBeNull();
  });
});

describe("archive and erase", () => {
  it("archives and restores", async () => {
    const id = await newApplicant();
    ok(await actions.archiveApplicant({ applicantId: id }));
    ok(await actions.restoreApplicant({ applicantId: id }));
    const [a] = await rows<{ archived_at: Date | null }>(sql`select archived_at from talent.pool_applicants where id = ${id}`);
    expect(a.archived_at).toBeNull();
  });

  it("erases personal data but keeps the status history", async () => {
    const id = await newApplicant({ phone: "0917 000 0000", location: "Cavite", notes: "Strong English", sourceDetail: "Ref: Nica" });
    ok(await actions.setApplicantStatus({ applicantId: id, status: "active_pool" }));
    as(hr);
    ok(await actions.eraseApplicant({ applicantId: id, confirm: "ERASE" }));
    const [a] = await rows<Record<string, unknown>>(sql`select full_name, email, phone, location, notes, source_detail, anonymized_at, archived_at from talent.pool_applicants where id = ${id}`);
    expect(a.full_name).toBe("Removed applicant");
    expect([a.email, a.phone, a.location, a.notes, a.source_detail]).toEqual([null, null, null, null, null]);
    expect(a.anonymized_at).not.toBeNull();
    expect(a.archived_at).not.toBeNull();
    const [h] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_status_history where applicant_id = ${id}`);
    expect(h.n).toBeGreaterThan(0);
  });

  it("never writes notes or contact details to the audit log", async () => {
    const id = await newApplicant({ phone: "0917 555 0101", notes: "Private note here" });
    const [audit] = await rows<{ before: unknown; after: unknown; metadata: unknown }>(sql`select before, after, metadata from ops.audit_log where target_id = ${id} order by id limit 1`);
    const text = JSON.stringify(audit);
    expect(text).not.toContain("0917 555 0101");
    expect(text).not.toContain("Private note here");
    expect(text).not.toContain("@example.com");
  });
});

describe("listPoolApplicants", () => {
  const queries = () => import("@/modules/talent-pool/queries");
  const filtersFor = async (raw: Record<string, string>) => (await import("@/modules/talent-pool/filters")).parsePoolFilters(raw);
  const paging = { page: 1, pageSize: 100 };

  it("matches a typed % or _ as plain text", async () => {
    const tag = uniq("Pct");
    await newApplicant({ fullName: `Ana ${tag}` });
    const { listPoolApplicants } = await queries();
    const hit = await listPoolApplicants(await filtersFor({ q: tag }), paging);
    expect(hit.rows.map((r) => r.fullName)).toEqual([`Ana ${tag}`]);
    const none = await listPoolApplicants(await filtersFor({ q: `${tag.slice(0, 3)}%${tag.slice(4)}` }), paging);
    expect(none.rows).toHaveLength(0);
  });

  it("filters by folder, consent and archive, and counts folders", async () => {
    as(recruiter);
    const folderId = idOf(await actions.saveFolder({ name: uniq("Alturos ") }));
    const tag = uniq("Fold");
    const inFolder = await newApplicant({ fullName: `In ${tag}` });
    const outside = await newApplicant({ fullName: `Out ${tag}` });
    const archived = await newApplicant({ fullName: `Gone ${tag}` });
    ok(await actions.setFolderMembers({ folderId, add: [inFolder, archived], remove: [] }));
    ok(await actions.archiveApplicant({ applicantId: archived }));
    ok(await actions.recordConsent({ applicantId: outside, method: "chat", at: new Date().toISOString().slice(0, 10) }));
    const { listPoolApplicants } = await queries();

    const folder = await listPoolApplicants(await filtersFor({ q: tag, folder: folderId }), paging);
    expect(folder.rows.map((r) => r.id)).toEqual([inFolder]);
    expect(folder.folders.find((f) => f.id === folderId)?.count).toBe(1);

    const missing = await listPoolApplicants(await filtersFor({ q: tag, consent: "missing" }), paging);
    expect(missing.rows.map((r) => r.id)).toEqual([inFolder]);
    const valid = await listPoolApplicants(await filtersFor({ q: tag, consent: "valid" }), paging);
    expect(valid.rows.map((r) => r.id)).toEqual([outside]);
    expect(valid.rows[0].consentState).toBe("valid");

    const withArchived = await listPoolApplicants(await filtersFor({ q: tag, archived: "1" }), paging);
    expect(withArchived.rows.map((r) => r.id)).toEqual([archived]);
  });

  it("flags who has an active video or resume, and filters by video", async () => {
    const tag = uniq("Vid");
    const withVideo = await newApplicant({ fullName: `Video ${tag}` });
    const archivedVideo = await newApplicant({ fullName: `Old ${tag}` });
    const none = await newApplicant({ fullName: `None ${tag}` });
    const addFile = (applicantId: string, kind: string, state: string) =>
      db.execute(
        sql`insert into talent.pool_files (applicant_id, kind, bucket, path, file_name, mime_type, size_bytes, sha256, state, uploaded_by) values (${applicantId}, ${kind}, 'applicant-videos', ${`${applicantId}/${randomUUID()}.mp4`}, 'f', 'video/mp4', 10, 'x', ${state}, ${recruiter.id})`,
      );
    await addFile(withVideo, "video", "active");
    await addFile(withVideo, "resume", "active");
    await addFile(archivedVideo, "video", "archived");
    await addFile(none, "video", "pending");
    const { listPoolApplicants } = await queries();

    const all = await listPoolApplicants(await filtersFor({ q: tag }), paging);
    const flags = Object.fromEntries(all.rows.map((r) => [r.id, [r.hasVideo, r.hasResume]]));
    expect(flags).toEqual({ [withVideo]: [true, true], [archivedVideo]: [false, false], [none]: [false, false] });

    const yes = await listPoolApplicants(await filtersFor({ q: tag, vr: "yes" }), paging);
    expect(yes.rows.map((r) => r.id)).toEqual([withVideo]);
    const no = await listPoolApplicants(await filtersFor({ q: tag, vr: "no" }), paging);
    expect(no.rows.map((r) => r.id).sort()).toEqual([archivedVideo, none].sort());
  });

  it("sorts by name and lets an executive read but not manage", async () => {
    const tag = uniq("Sort");
    await newApplicant({ fullName: `Zed ${tag}` });
    await newApplicant({ fullName: `Abe ${tag}` });
    const exec = await makeUser("tpexec", ["executive", "employee"]);
    as(exec);
    const { listPoolApplicants } = await queries();
    const r = await listPoolApplicants(await filtersFor({ q: tag, sort: "name", dir: "asc" }), paging);
    expect(r.rows.map((x) => x.fullName)).toEqual([`Abe ${tag}`, `Zed ${tag}`]);
    expect(r.canManage).toBe(false);
    expect(await actions.saveApplicant({ fullName: "Not allowed" })).toEqual({ ok: false, error: "You do not have access to do that." });
  });
});

describe("getPoolApplicant", () => {
  it("reads one person with history newest first, folders and consent", async () => {
    const id = await newApplicant({ positions: "Medical VA" });
    ok(await actions.setApplicantStatus({ applicantId: id, status: "pending_system_check" }));
    ok(await actions.setApplicantStatus({ applicantId: id, status: "active_pool" }));
    as(recruiter);
    const folderId = idOf(await actions.saveFolder({ name: uniq("Profile folder ") }));
    ok(await actions.setFolderMembers({ folderId, add: [id], remove: [] }));
    const { getPoolApplicant } = await import("@/modules/talent-pool/queries");
    const r = await getPoolApplicant(id);
    expect(r).not.toBeNull();
    expect(r!.applicant.positions).toBe("Medical VA");
    expect(r!.history.map((h) => h.toStatus)).toEqual(["active_pool", "pending_system_check"]);
    expect(r!.memberOf).toEqual([folderId]);
    expect(r!.applicant.consentState).toBe("missing");
    expect(r!.canManage).toBe(true);
    expect(r!.canErase).toBe(false);
  });

  it("returns null for an unknown or erased person", async () => {
    const { getPoolApplicant } = await import("@/modules/talent-pool/queries");
    expect(await getPoolApplicant(randomUUID())).toBeNull();
    const id = await newApplicant();
    as(hr);
    ok(await actions.eraseApplicant({ applicantId: id, confirm: "ERASE" }));
    expect(await getPoolApplicant(id)).toBeNull();
  });

  it("refuses roles without pool.view", async () => {
    const lead = await makeUser("tplead", ["team_lead", "employee"]);
    as(lead);
    const { getPoolApplicant } = await import("@/modules/talent-pool/queries");
    await expect(getPoolApplicant(randomUUID())).rejects.toThrow();
  });
});

describe("addFromApplication", () => {
  async function careersApplicant(opts: { pool?: boolean; anonymized?: boolean } = {}) {
    const [o] = await rows<{ id: string }>(sql`insert into talent.job_openings (title, slug, description, status) values ('Medical Virtual Assistant', ${uniq("med-va-")}, 'Supports a US clinic with scheduling and records.', 'open') returning id`);
    const email = `${uniq("cand")}@example.com`;
    const consent = opts.pool ? sql`now() - interval '2 days'` : sql`null`;
    const expires = opts.pool ? sql`now() + interval '360 days'` : sql`null`;
    const [c] = await rows<{ id: string }>(sql`insert into talent.candidates (email, full_name, phone, pool_consent_at, pool_expires_at, anonymized_at) values (${email}, 'Rosa Dela Cruz', '63 917 111 2222', ${consent}, ${expires}, ${opts.anonymized ? sql`now()` : sql`null`}) returning id`);
    const [a] = await rows<{ id: string }>(sql`insert into talent.applications (opening_id, candidate_id) values (${o.id}, ${c.id}) returning id`);
    return { applicationId: a.id, candidateId: c.id, email };
  }

  it("copies the careers applicant, with their careers-form consent", async () => {
    const src = await careersApplicant({ pool: true });
    as(recruiter);
    const id = idOf(await actions.addFromApplication({ applicationId: src.applicationId }));
    const [p] = await rows<Record<string, unknown>>(sql`select full_name, email, phone, positions, source, candidate_id, consent_method from talent.pool_applicants where id = ${id}`);
    expect(p).toEqual({ full_name: "Rosa Dela Cruz", email: src.email, phone: "63 917 111 2222", positions: "Medical Virtual Assistant", source: "careers_page", candidate_id: src.candidateId, consent_method: "careers_form" });
  });

  it("returns the same record the second time", async () => {
    const src = await careersApplicant();
    as(recruiter);
    const first = idOf(await actions.addFromApplication({ applicationId: src.applicationId }));
    const second = idOf(await actions.addFromApplication({ applicationId: src.applicationId }));
    expect(second).toBe(first);
    const [p] = await rows<{ consent_at: Date | null }>(sql`select consent_at from talent.pool_applicants where id = ${first}`);
    expect(p.consent_at).toBeNull();
  });

  it("refuses someone whose data was removed", async () => {
    const src = await careersApplicant({ anonymized: true });
    as(recruiter);
    expect(await actions.addFromApplication({ applicationId: src.applicationId })).toEqual({ ok: false, error: "Their personal data was removed." });
  });
});

describe("review fixes", () => {
  it("erase blanks the status-history notes and the careers link", async () => {
    const id = await newApplicant();
    ok(await actions.setApplicantStatus({ applicantId: id, status: "active_pool", note: "Called her on 0917 222 3333" }));
    const [c] = await rows<{ id: string }>(sql`insert into talent.candidates (email, full_name) values (${`${uniq("linked")}@example.com`}, 'Linked Person') returning id`);
    await db.execute(sql`update talent.pool_applicants set candidate_id = ${c.id} where id = ${id}`);
    as(hr);
    ok(await actions.eraseApplicant({ applicantId: id, confirm: "ERASE" }));
    const notes = await rows<{ note: string | null }>(sql`select note from talent.pool_status_history where applicant_id = ${id}`);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((n) => n.note === null)).toBe(true);
    const [a] = await rows<{ candidate_id: string | null }>(sql`select candidate_id from talent.pool_applicants where id = ${id}`);
    expect(a.candidate_id).toBeNull();
  });

  it("history notes of someone not erased still cannot be changed", async () => {
    const id = await newApplicant();
    ok(await actions.setApplicantStatus({ applicantId: id, status: "active_pool", note: "Kept" }));
    await expect(db.execute(sql`update talent.pool_status_history set note = null where applicant_id = ${id}`)).rejects.toThrow();
  });

  it("refuses an edit made from an out-of-date form", async () => {
    const id = await newApplicant();
    const [a] = await rows<{ updated_at: Date }>(sql`select updated_at from talent.pool_applicants where id = ${id}`);
    const loaded = new Date(a.updated_at).toISOString();
    ok(await actions.saveApplicant({ id, fullName: "Maria Santos", notes: "Added by HR B", loadedAt: loaded }));
    expect(await actions.saveApplicant({ id, fullName: "Maria Santos", phone: "0917", loadedAt: loaded })).toEqual({ ok: false, error: "Someone changed this record. Reload and try again." });
  });

  it("a bulk status change audits each person it changed", async () => {
    const a = await newApplicant();
    const b = await newApplicant();
    const r = await actions.bulkSetStatus({ applicantIds: [a, b], status: "active_pool" });
    expect(r).toEqual({ ok: true, data: { changed: 2 } });
    const [n] = await rows<{ n: number }>(sql`select count(*)::int as n from ops.audit_log where action = 'pool.status' and target_id in (${a}, ${b})`);
    expect(n.n).toBe(2);
  });

  it("adding from an application opens an archived pool record instead of making a second one", async () => {
    const [o] = await rows<{ id: string }>(sql`insert into talent.job_openings (title, slug, description, status) values ('Dental Receptionist', ${uniq("dental-")}, 'Front desk for a US dental office.', 'open') returning id`);
    const email = `${uniq("arch")}@example.com`;
    const [c] = await rows<{ id: string }>(sql`insert into talent.candidates (email, full_name) values (${email}, 'Ana Lim') returning id`);
    const [app] = await rows<{ id: string }>(sql`insert into talent.applications (opening_id, candidate_id) values (${o.id}, ${c.id}) returning id`);
    const existing = await newApplicant({ email });
    ok(await actions.archiveApplicant({ applicantId: existing }));
    const r = await actions.addFromApplication({ applicationId: app.id });
    expect(r).toEqual({ ok: true, data: { id: existing, created: false } });
  });
});

describe("small review items", () => {
  const queries = () => import("@/modules/talent-pool/queries");
  const filtersFor = async (raw: Record<string, string>) => (await import("@/modules/talent-pool/filters")).parsePoolFilters(raw);
  const paging = { page: 1, pageSize: 100 };

  it("sorts by status in HR's working order, not alphabetically", async () => {
    const tag = uniq("Sort");
    await newApplicant({ fullName: `A ${tag}`, status: "pending_system_check" });
    await newApplicant({ fullName: `B ${tag}`, status: "pending_vr" });
    await newApplicant({ fullName: `C ${tag}`, status: "active_pool" });
    const { listPoolApplicants } = await queries();
    const r = await listPoolApplicants(await filtersFor({ q: tag, sort: "status", dir: "asc" }), paging);
    expect(r.rows.map((x) => x.status)).toEqual(["active_pool", "pending_vr", "pending_system_check"]);
  });

  it("an archived folder's old link shows nobody", async () => {
    as(recruiter);
    const folderId = idOf(await actions.saveFolder({ name: uniq("Old ") }));
    const id = await newApplicant();
    ok(await actions.setFolderMembers({ folderId, add: [id], remove: [] }));
    ok(await actions.archiveFolder({ id: folderId }));
    const { listPoolApplicants } = await queries();
    const r = await listPoolApplicants(await filtersFor({ folder: folderId }), paging);
    expect(r.total).toBe(0);
  });

  it("adding to a folder skips someone archived instead of failing the whole batch", async () => {
    as(recruiter);
    const folderId = idOf(await actions.saveFolder({ name: uniq("Batch ") }));
    const live = await newApplicant();
    const gone = await newApplicant();
    ok(await actions.archiveApplicant({ applicantId: gone }));
    expect(await actions.setFolderMembers({ folderId, add: [live, gone], remove: [] })).toEqual({ ok: true, data: { added: 1, removed: 0, skipped: 1 } });
  });

  it("refuses edits and consent changes on someone archived", async () => {
    const id = await newApplicant();
    ok(await actions.recordConsent({ applicantId: id, method: "phone", at: new Date().toISOString().slice(0, 10) }));
    ok(await actions.archiveApplicant({ applicantId: id }));
    const restore = { ok: false, error: "Restore them first." };
    expect(await actions.saveApplicant({ id, fullName: "Maria Santos" })).toEqual(restore);
    expect(await actions.recordConsent({ applicantId: id, method: "email", at: new Date().toISOString().slice(0, 10) })).toEqual(restore);
    expect(await actions.withdrawConsent({ applicantId: id })).toEqual(restore);
  });

  it("refuses to withdraw consent that was never recorded", async () => {
    const id = await newApplicant();
    expect(await actions.withdrawConsent({ applicantId: id })).toEqual({ ok: false, error: "There is no consent to withdraw." });
  });

  it("asking again about availability with the same answer updates the date it was checked", async () => {
    const id = await newApplicant({ available: true });
    await db.execute(sql`update talent.pool_applicants set availability_checked_at = now() - interval '30 days' where id = ${id}`);
    ok(await actions.saveApplicant({ id, fullName: "Maria Santos", available: true, availabilityAsked: true }));
    const [a] = await rows<{ fresh: boolean }>(sql`select availability_checked_at > now() - interval '1 minute' as fresh from talent.pool_applicants where id = ${id}`);
    expect(a.fresh).toBe(true);
  });

  it("gives the profile the viewer's own time zone", async () => {
    const id = await newApplicant();
    const viewer = await makeUser("tpzone", ["hr_admin", "employee"]);
    const [e] = await rows<{ id: string }>(sql`insert into core.employees (legal_first_name, legal_last_name, work_email, status, user_id) values ('Lea', 'Torres', ${viewer.email}, 'active', ${viewer.id}) returning id`);
    await db.execute(sql`insert into time.clock_prefs (employee_id, time_zone) values (${e.id}, 'Asia/Manila')`);
    as(viewer);
    const { getPoolApplicant } = await queries();
    expect((await getPoolApplicant(id))?.viewerZone).toBe("Asia/Manila");
    as(hr);
    expect((await getPoolApplicant(id))?.viewerZone).toBe("America/Phoenix");
  });
});

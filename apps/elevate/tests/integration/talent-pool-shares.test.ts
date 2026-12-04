import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Real-database tests for applicant pool client links (phase 4): the HR actions, the public guard, what a client sees, and answers.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.23" }) }));
// The limiter allows everything except the policies a test denies; every key it was asked about is kept.
const limits = vi.hoisted(() => ({ deny: new Set<string>(), keys: [] as Array<[string, string]> }));
vi.mock("@/lib/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit")>()),
  clientIp: async () => "198.51.100.23",
  allowRequest: vi.fn(async (policy: string, key: string) => {
    limits.keys.push([policy, key]);
    return !limits.deny.has(policy);
  }),
}));

const { db } = await import("@/lib/db");
const actions = await import("@/modules/talent-pool/actions");
const shares = await import("@/modules/talent-pool/share-actions");
const queries = await import("@/modules/talent-pool/share-queries");
const pub = await import("@/modules/talent-pool/share-public");

type TestUser = { id: string; email: string; roles: RoleSlug[] };
let counter = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${counter++}`;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const as = (u: TestUser) => {
  current.user = u;
};
const okData = <T,>(r: { ok: boolean; data?: T; error?: string }): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data as T;
};
const tokenOf = (url: string) => url.split("/shared/")[1];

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
  recruiter = await makeUser("tpsrec", ["recruiter", "employee"]);
  hr = await makeUser("tpshr", ["hr_admin", "employee"]);
});

const today = () => new Date().toISOString().slice(0, 10);
/** Someone in the pool; with consent unless told otherwise. */
async function person(opts: { consent?: boolean; name?: string } = {}) {
  as(recruiter);
  const id = okData(await actions.saveApplicant({ fullName: opts.name ?? "Teresa Lim", email: `${uniq("teresa")}@example.com`, phone: "+63 917 555 0101", location: "Cebu City" })).id;
  if (opts.consent !== false) okData(await actions.recordConsent({ applicantId: id, method: "phone", at: today() }));
  return id;
}
async function file(applicantId: string, kind: "resume" | "video", state = "active") {
  const id = randomUUID();
  const bucket = kind === "video" ? "applicant-videos" : "recruiting-docs";
  const mime = kind === "video" ? "video/mp4" : "application/pdf";
  await db.execute(sql`insert into talent.pool_files (id, applicant_id, kind, bucket, path, file_name, mime_type, size_bytes, state) values (${id}, ${applicantId}, ${kind}, ${bucket}, ${`pool/${applicantId}/${id}`}, 'cv.pdf', ${mime}, 100, ${state})`);
  return id;
}
async function makeShare(applicantIds: string[], extra: Record<string, unknown> = {}) {
  as(recruiter);
  const d = okData(await shares.createShare({ title: "Medical VA for Acme Clinic", showContact: true, days: 14, applicantIds, ...extra }));
  return { id: d.id, token: tokenOf(d.url), url: d.url };
}
const guard = async (token: string) => {
  const g = await pub.guardShare(token);
  if (!g.ok) throw new Error(`link refused: ${g.reason}`);
  return g.share;
};

describe("createShare", () => {
  it("refuses anyone without valid consent, naming them", async () => {
    const good = await person();
    const bad = await person({ consent: false, name: "Nonoy Cruz" });
    as(recruiter);
    const r = await shares.createShare({ title: "Acme", showContact: true, days: 14, applicantIds: [good, bad] });
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).toContain("Nonoy Cruz");
  });

  it("stores only the hash of the token, returns the link once, and audits no title, name or link", async () => {
    const a = await person();
    const s = await makeShare([a, a]);
    expect(s.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await rows<{ token_hash: string; created_by: string }>(sql`select token_hash, created_by from talent.pool_shares where id = ${s.id}`);
    expect(row.token_hash).toBe(createHash("sha256").update(s.token).digest("hex"));
    expect(row.created_by).toBe(recruiter.id);
    const [{ n }] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_share_items where share_id = ${s.id}`);
    expect(n).toBe(1);
    const audit = await rows<{ metadata: unknown }>(sql`select metadata from ops.audit_log where action = 'pool.share_create' and target_id = ${s.id}`);
    const text = JSON.stringify(audit);
    expect(text).not.toContain(s.token);
    expect(text).not.toContain("Acme");
    expect(text).not.toContain("Teresa");
    expect(audit[0].metadata).toMatchObject({ people: 1, days: 14 });
  });

  it("is refused to an Executive", async () => {
    const a = await person();
    const exec = await makeUser("tpsexec", ["executive", "employee"]);
    as(exec);
    expect((await shares.createShare({ title: "X", showContact: true, days: 14, applicantIds: [a] })).ok).toBe(false);
  });
});

describe("the public guard", () => {
  it("opens a live link and shows nothing for a guessed, malformed, turned-off, expired or replaced one", async () => {
    const s = await makeShare([await person()]);
    expect((await guard(s.token)).id).toBe(s.id);
    expect(await pub.guardShare("x".repeat(43))).toEqual({ ok: false, reason: "gone" });
    expect(await pub.guardShare("../../etc")).toEqual({ ok: false, reason: "gone" });

    as(recruiter);
    const fresh = tokenOf(okData(await shares.rotateShareLink({ id: s.id })).url);
    expect(await pub.guardShare(s.token)).toEqual({ ok: false, reason: "gone" });
    expect((await guard(fresh)).id).toBe(s.id);

    await db.execute(sql`update talent.pool_shares set expires_at = now() - interval '1 minute' where id = ${s.id}`);
    expect(await pub.guardShare(fresh)).toEqual({ ok: false, reason: "gone" });
    as(hr);
    okData(await shares.extendShare({ id: s.id, days: 3 }));
    expect((await guard(fresh)).id).toBe(s.id);

    okData(await shares.revokeShare({ id: s.id }));
    expect(await pub.guardShare(fresh)).toEqual({ ok: false, reason: "gone" });
    expect(await shares.extendShare({ id: s.id, days: 14 })).toEqual({ ok: false, error: "This link is turned off. Make a new one instead." });
    expect((await shares.rotateShareLink({ id: s.id })).ok).toBe(false);
  });
});

describe("what the client sees", () => {
  it("shows each person with the files picked when they were added, and hides contact details when the switch is off", async () => {
    const a = await person();
    await file(a, "resume");
    const newest = await file(a, "resume");
    const video = await file(a, "video");
    await file(a, "resume", "archived");
    const s = await makeShare([a], { showContact: false });
    const [p] = await pub.publicPeople(await guard(s.token));
    expect(p).toMatchObject({ id: a, fullName: "Teresa Lim", location: "Cebu City", email: null, phone: null, resume: { id: newest, isPdf: true }, videoId: video, answer: null });

    as(recruiter);
    okData(await shares.updateShare({ id: s.id, title: "Medical VA", showContact: true }));
    const [again] = await pub.publicPeople(await guard(s.token));
    expect(again.email).toMatch(/@example\.com$/);
    expect(again.phone).toBe("+63 917 555 0101");
  });

  it("hides someone whose consent ran out, who was archived or closed, or who was taken off, at once", async () => {
    const [a, b, c, d] = [await person(), await person(), await person(), await person()];
    const s = await makeShare([a, b, c, d]);
    await db.execute(sql`update talent.pool_applicants set consent_expires_at = now() - interval '1 day' where id = ${a}`);
    as(recruiter);
    okData(await actions.archiveApplicant({ applicantId: b }));
    okData(await actions.setApplicantStatus({ applicantId: c, status: "hired" }));
    const visible = (await pub.publicPeople(await guard(s.token))).map((p) => p.id);
    expect(visible).toEqual([d]);
    okData(await shares.removeShareItem({ shareId: s.id, applicantId: d }));
    expect(await pub.publicPeople(await guard(s.token))).toEqual([]);

    const detail = await queries.getShare(s.id);
    expect(detail?.items.map((i) => [i.applicantId, i.problem])).toEqual([
      [a, "no_consent"],
      [b, "archived"],
      [c, "closed"],
    ]);
  });

  it("serves only the file picked for a visible person on this link", async () => {
    const a = await person();
    const picked = await file(a, "resume");
    const s = await makeShare([a]);
    const later = await file(a, "resume");
    const other = await makeShare([await person()]);
    const share = await guard(s.token);
    expect((await pub.sharedFile(share, picked, "resume"))?.id).toBe(picked);
    expect(await pub.sharedFile(share, picked, "video")).toBeNull();
    expect(await pub.sharedFile(share, later, "resume")).toBeNull();
    expect(await pub.sharedFile(await guard(other.token), picked, "resume")).toBeNull();
    expect(await pub.sharedFile(share, "not-a-uuid", "resume")).toBeNull();
    await db.execute(sql`update talent.pool_files set state = 'archived', archived_at = now() where id = ${picked}`);
    expect(await pub.sharedFile(share, picked, "resume")).toBeNull();
  });

  it("counts a view and audits it with no actor and ids only", async () => {
    const s = await makeShare([await person()]);
    await pub.recordShareView(s.id);
    await pub.recordShareView(s.id);
    const [row] = await rows<{ view_count: number; last_viewed_at: string | null }>(sql`select view_count, last_viewed_at from talent.pool_shares where id = ${s.id}`);
    expect(row.view_count).toBe(2);
    expect(row.last_viewed_at).not.toBeNull();
    const audit = await rows<{ actor_user_id: string | null }>(sql`select actor_user_id from ops.audit_log where action = 'pool.share_viewed' and target_id = ${s.id}`);
    expect(audit).toHaveLength(2);
    expect(audit[0].actor_user_id).toBeNull();
  });
});

describe("answers", () => {
  it("keeps every answer, shows the latest, and tells the maker and HR without the name or note", async () => {
    const a = await person({ name: "Rosario Diaz" });
    const s = await makeShare([a]);
    const share = await guard(s.token);
    await pub.recordShareResponse(share, { applicantId: a, decision: "not_fit", note: "Needs more EHR experience", name: "Dana from Acme" });
    await pub.recordShareResponse(share, { applicantId: a, decision: "interview" });
    const [p] = await pub.publicPeople(share);
    expect(p.answer).toBe("interview");

    const detail = await queries.getShare(s.id);
    expect(detail?.items[0].answer?.decision).toBe("interview");
    expect(detail?.items[0].answers).toBe(2);
    expect(detail?.history.map((h) => h.decision)).toEqual(["interview", "not_fit"]);

    const notes = await rows<{ user_id: string; title: string; body: string; link: string }>(sql`select user_id, title, body, link from ops.notifications where link = ${`/talent-pool/shares/${s.id}`}`);
    expect(notes.map((n) => n.user_id)).toEqual(expect.arrayContaining([recruiter.id, hr.id]));
    const text = JSON.stringify(notes);
    expect(text).not.toContain("Rosario");
    expect(text).not.toContain("EHR");
    const audit = JSON.stringify(await rows(sql`select metadata from ops.audit_log where action = 'pool.share_responded' and target_id = ${s.id}`));
    expect(audit).not.toContain("EHR");
    expect(audit).not.toContain("Dana");
  });

  it("refuses an answer about someone not on the link or not visible", async () => {
    const a = await person();
    const outsider = await person();
    const s = await makeShare([a]);
    const share = await guard(s.token);
    await expect(pub.recordShareResponse(share, { applicantId: outsider, decision: "interview" })).rejects.toThrow("not on this link");
    await db.execute(sql`update talent.pool_applicants set consent_expires_at = now() - interval '1 day' where id = ${a}`);
    await expect(pub.recordShareResponse(share, { applicantId: a, decision: "interview" })).rejects.toThrow("not on this link");
  });

  it("the erase takes the person off every link and blanks their answers' note and name", async () => {
    const a = await person();
    const s = await makeShare([a]);
    await pub.recordShareResponse(await guard(s.token), { applicantId: a, decision: "interview", note: "Lovely", name: "Dana" });
    as(hr);
    okData(await actions.eraseApplicant({ applicantId: a, confirm: "ERASE" }));
    const [item] = await rows<{ removed_at: string | null }>(sql`select removed_at from talent.pool_share_items where share_id = ${s.id}`);
    expect(item.removed_at).not.toBeNull();
    const [resp] = await rows<{ note: string | null; responder_name: string | null; decision: string }>(sql`select note, responder_name, decision from talent.pool_share_responses where share_id = ${s.id}`);
    expect(resp).toEqual({ note: null, responder_name: null, decision: "interview" });
    expect(await queries.sharesForApplicant(a)).toEqual([]);
  });
});

describe("review fixes", () => {
  it("limits each link on its own, keyed by the hash and never the link", async () => {
    const s = await makeShare([await person()]);
    limits.keys.length = 0;
    limits.deny.add("sharePublicLink");
    try {
      expect(await pub.guardShare(s.token)).toEqual({ ok: false, reason: "busy" });
    } finally {
      limits.deny.delete("sharePublicLink");
    }
    expect(limits.keys).toContainEqual(["sharePublicLink", createHash("sha256").update(s.token).digest("hex")]);
    expect(JSON.stringify(limits.keys)).not.toContain(s.token);
  });

  it("refuses a flood of answers with its own error, so the route can say 429", async () => {
    const a = await person();
    const share = await guard((await makeShare([a])).token);
    limits.deny.add("shareRespond");
    try {
      await expect(pub.recordShareResponse(share, { applicantId: a, decision: "interview" })).rejects.toBeInstanceOf(pub.ShareBusyError);
    } finally {
      limits.deny.delete("shareRespond");
    }
  });

  it("refuses an answer when the link was turned off after it was opened", async () => {
    const a = await person();
    const s = await makeShare([a]);
    const share = await guard(s.token);
    as(hr);
    okData(await shares.revokeShare({ id: s.id }));
    await expect(pub.recordShareResponse(share, { applicantId: a, decision: "interview" })).rejects.toThrow("no longer available");
    const [{ n }] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_share_responses where share_id = ${s.id}`);
    expect(n).toBe(0);
  });

  it("shows HR a file as shown only while it is still active", async () => {
    const a = await person();
    const cv = await file(a, "resume");
    const s = await makeShare([a]);
    expect((await queries.getShare(s.id))?.items[0].hasResume).toBe(true);
    await db.execute(sql`update talent.pool_files set state = 'archived' where id = ${cv}`);
    expect((await queries.getShare(s.id))?.items[0].hasResume).toBe(false);
  });

  it("does not notify a link maker whose account was archived", async () => {
    const maker = await makeUser("tpsgone", ["recruiter", "employee"]);
    const a = await person();
    as(maker);
    const d = okData(await shares.createShare({ title: "Gone maker", showContact: true, days: 14, applicantIds: [a] }));
    await db.execute(sql`update core.users set archived_at = now() where id = ${maker.id}`);
    await pub.recordShareResponse(await guard(tokenOf(d.url)), { applicantId: a, decision: "interview" });
    const notes = await rows<{ user_id: string }>(sql`select user_id from ops.notifications where link = ${`/talent-pool/shares/${d.id}`}`);
    expect(notes.map((n) => n.user_id)).not.toContain(maker.id);
    expect(notes.map((n) => n.user_id)).toContain(hr.id);
  });

  it("will not make a new link for an expired one until it is extended", async () => {
    const s = await makeShare([await person()]);
    await db.execute(sql`update talent.pool_shares set expires_at = now() - interval '1 minute' where id = ${s.id}`);
    as(hr);
    const r = await shares.rotateShareLink({ id: s.id });
    expect(r).toEqual({ ok: false, error: "This link has expired. Extend it first." });
  });
});

describe("addShareItems", () => {
  it("skips people already on the link and refuses more than 50", async () => {
    const a = await person();
    const s = await makeShare([a]);
    const b = await person();
    as(recruiter);
    expect(okData(await shares.addShareItems({ shareId: s.id, applicantIds: [a, b] }))).toEqual({ added: 1, skipped: 1 });

    const many: string[] = [];
    for (let i = 0; i < 49; i++) {
      const id = randomUUID();
      await db.execute(sql`insert into talent.pool_applicants (id, full_name, status, consent_at, consent_method, consent_expires_at) values (${id}, 'Bulk Person', 'active_pool', now(), 'email', now() + interval '1 year')`);
      many.push(id);
    }
    const r = await shares.addShareItems({ shareId: s.id, applicantIds: many });
    expect(r).toEqual({ ok: false, error: "A link holds 50 people at most. Make a second link instead." });
    const [{ n }] = await rows<{ n: number }>(sql`select count(*)::int as n from talent.pool_share_items where share_id = ${s.id} and removed_at is null`);
    expect(n).toBe(2);
  });
});

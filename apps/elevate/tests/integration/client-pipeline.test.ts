import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RoleSlug } from "@/lib/roles";

// Real-database test of the client pipeline: prospects, deals, the status history and its triggers, placements, the real client made at
// Placed, the draft recruiting opening, follow-up reminders and the spreadsheet import. Invented businesses and people only.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("server-only", () => ({}));

const { db } = await import("@/lib/db");
const actions = await import("@/modules/client-pipeline/actions");
const importActions = await import("@/modules/client-pipeline/import/actions");
const { getPipeline, getProspect } = await import("@/modules/client-pipeline/queries");
const { EMPTY_FILTERS } = await import("@/modules/client-pipeline/filters");
const { runPipelineFollowUps } = await import("@/modules/client-pipeline/jobs");
const { stagePipelineSheet } = await import("@/modules/client-pipeline/import/service");
const { parseSheet } = await import("@/modules/client-pipeline/import/parse");
const { pipelineToday } = await import("@/modules/client-pipeline/service");
const { runImportPurge } = await import("@/modules/imports/jobs");

type Row = Record<string, unknown>;
const rows = async <T = Row>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const uniq = (p: string) => `${p} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;

async function account(role: RoleSlug) {
  const id = randomUUID();
  const email = `${uniq("cpt").replace(" ", "")}@example.com`;
  await db.execute(sql`insert into core.users (id, email) values (${id}, ${email})`);
  await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, ${role})`);
  return { id, email, roles: [role], payrollAccess: null };
}
async function person() {
  const [e] = await rows<{ id: string }>(sql`
    insert into core.employees (legal_first_name, legal_last_name, work_email, status)
    values ('Liza', ${uniq("Testreyes")}, ${`${uniq("emp").replace(" ", "")}@example.com`}, 'active') returning id`);
  return e.id;
}
const as = <T,>(who: unknown, fn: () => Promise<T>) => {
  current.user = who;
  return fn();
};
const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

async function refused(p: Promise<unknown>, pattern: RegExp) {
  try {
    await p;
  } catch (e) {
    const err = e as Error & { cause?: Error };
    expect(err.cause?.message ?? err.message).toMatch(pattern);
    return;
  }
  throw new Error("expected the database to refuse the change");
}

let exec: Awaited<ReturnType<typeof account>>;
let hr: Awaited<ReturnType<typeof account>>;

async function newProspect(over: Record<string, unknown> = {}) {
  const name = uniq("Testclinic");
  const { prospectId } = ok(await as(exec, () => actions.createProspect({ businessName: name, timeZone: "America/Chicago", industry: "Healthcare", notes: "Prefers calls after 2 PM", firstDeal: { roleTitle: "Medical VA", vaCount: "1" }, ...over })));
  const [deal] = await rows<{ id: string }>(sql`select id from ops.client_deals where prospect_id = ${prospectId}`);
  return { prospectId, dealId: deal?.id, name };
}

beforeAll(async () => {
  exec = await account("executive");
  hr = await account("hr_admin");
});

describe("prospects and deals", () => {
  it("creates a prospect with its first deal and an encrypted note", async () => {
    const { prospectId, dealId } = await newProspect();
    const [p] = await rows<{ notes_enc: string }>(sql`select notes_enc from ops.client_prospects where id = ${prospectId}`);
    expect(p.notes_enc).not.toContain("2 PM");
    const [d] = await rows<{ status: string; va_halves: number }>(sql`select status, va_halves from ops.client_deals where id = ${dealId}`);
    expect(d).toMatchObject({ status: "initial_meeting", va_halves: 2 });
    const history = await rows(sql`select status from ops.client_deal_status_history where deal_id = ${dealId}`);
    expect(history).toHaveLength(1);
    const view = await as(exec, () => getProspect(prospectId));
    expect(view?.prospect.notes).toBe("Prefers calls after 2 PM");
    expect(view?.prospect.vasNeeded).toBeNull();
  });

  it("keeps the VAs needed typed on the client, apart from the deals' counts", async () => {
    const { prospectId, name } = await newProspect({ vasNeeded: "4.5" });
    const [p] = await rows<{ vas_needed_halves: number }>(sql`select vas_needed_halves from ops.client_prospects where id = ${prospectId}`);
    expect(p.vas_needed_halves).toBe(9);
    let view = await as(exec, () => getProspect(prospectId));
    expect(view?.prospect).toMatchObject({ vasNeeded: "4.5", vasOnOpenDeals: "1" });
    ok(await as(hr, () => actions.updateProspect({ prospectId, businessName: name, timeZone: "America/Chicago", vasNeeded: "" })));
    view = await as(exec, () => getProspect(prospectId));
    expect(view?.prospect.vasNeeded).toBeNull();
    const [audit] = await rows<{ after: { changed: string[] } }>(sql`select after from ops.audit_log where action = 'clientpipeline.prospect_update' and target_id = ${prospectId}`);
    expect(audit.after.changed).toContain("vasNeeded");
  });

  it("refuses a second live prospect with the same name", async () => {
    const { name } = await newProspect();
    const again = await as(exec, () => actions.createProspect({ businessName: name.toUpperCase() }));
    expect(again).toEqual({ ok: false, error: "A client with that business name is already in the pipeline." });
  });

  it("keeps notes out of the audit log", async () => {
    const { prospectId, dealId } = await newProspect();
    ok(await as(exec, () => actions.changeDealStatus({ dealId, status: "waiting_for_contract", note: "Sent the redlines on Monday" })));
    const audit = await rows<{ after: unknown }>(sql`select after from ops.audit_log where target_id in (${prospectId}, ${dealId})`);
    expect(JSON.stringify(audit)).not.toMatch(/2 PM|redlines/);
  });
});

describe("status history", () => {
  it("copies each new status onto the deal and shows the waiting note", async () => {
    const { dealId, prospectId } = await newProspect();
    ok(await as(exec, () => actions.changeDealStatus({ dealId, status: "contract_sent", happenedOn: "2026-01-10" })));
    ok(await as(exec, () => actions.changeDealStatus({ dealId, status: "waiting_for_contract", note: "Owner is travelling" })));
    const [d] = await rows<{ status: string; status_on: string }>(sql`select status, status_on::text from ops.client_deals where id = ${dealId}`);
    expect(d).toEqual({ status: "waiting_for_contract", status_on: pipelineToday() });
    const view = await as(exec, () => getProspect(prospectId));
    expect(view?.deals[0].waitingNote).toBe("Owner is travelling");
    expect(view?.deals[0].timeline.map((t) => t.status)).toEqual(["waiting_for_contract", "contract_sent", "initial_meeting"]);
  });

  it("refuses a date in the future", async () => {
    const { dealId } = await newProspect();
    expect(await as(exec, () => actions.changeDealStatus({ dealId, status: "contract_sent", happenedOn: "2099-01-01" }))).toEqual({ ok: false, error: "The date can't be in the future." });
  });

  it("is append-only, and a deal's status is never written directly", async () => {
    const { dealId } = await newProspect();
    await refused(db.execute(sql`update ops.client_deal_status_history set status = 'placed' where deal_id = ${dealId}`), /append-only/);
    await refused(db.execute(sql`delete from ops.client_deal_status_history where deal_id = ${dealId}`), /append-only/);
    await refused(db.execute(sql`update ops.client_deals set status = 'placed' where id = ${dealId}`), /only through/);
    await refused(db.execute(sql`delete from ops.client_deals where id = ${dealId}`), /append-only/);
  });
});

describe("placed", () => {
  it("needs a VA, places people and creates the real client (an Executive may, from this step)", async () => {
    const { dealId, prospectId, name } = await newProspect();
    expect(await as(exec, () => actions.changeDealStatus({ dealId, status: "placed" }))).toEqual({ ok: false, error: "Choose the VA or VAs who were placed." });
    const va = await person();
    ok(await as(exec, () => actions.changeDealStatus({ dealId, status: "placed", employeeIds: [va], createClient: true })));
    const [p] = await rows<{ client_id: string }>(sql`select client_id from ops.client_prospects where id = ${prospectId}`);
    const [c] = await rows<{ name: string; time_zone: string }>(sql`select name, time_zone from core.clients where id = ${p.client_id}`);
    expect(c).toEqual({ name, time_zone: "America/Chicago" });
    const audit = await rows<{ action: string }>(sql`select action from ops.audit_log where target_id = ${p.client_id}`);
    expect(audit.map((a) => a.action)).toContain("client.create");
    const view = await as(exec, () => getProspect(prospectId));
    expect(view?.deals[0].placedCount).toBe(1);
  });

  it("a placement can only be removed, once", async () => {
    const { dealId } = await newProspect();
    const va = await person();
    ok(await as(hr, () => actions.changeDealStatus({ dealId, status: "placed", employeeIds: [va] })));
    const [pl] = await rows<{ id: string }>(sql`select id from ops.client_deal_placements where deal_id = ${dealId}`);
    await refused(db.execute(sql`update ops.client_deal_placements set employee_id = null where id = ${pl.id}`), /only be removed/);
    ok(await as(hr, () => actions.removePlacement({ placementId: pl.id })));
    expect(await as(hr, () => actions.removePlacement({ placementId: pl.id }))).toEqual({ ok: false, error: "That placement was not found." });
  });
});

describe("recruiting opening", () => {
  it("makes a draft opening only from a signed deal, without the client's name", async () => {
    const { dealId, name } = await newProspect();
    expect((await as(exec, () => actions.createOpeningFromDeal({ dealId }))).ok).toBe(false);
    ok(await as(exec, () => actions.changeDealStatus({ dealId, status: "contract_signed" })));
    const { openingId } = ok(await as(exec, () => actions.createOpeningFromDeal({ dealId })));
    const [o] = await rows<{ title: string; status: string; description: string }>(sql`select title, status, description from talent.job_openings where id = ${openingId}`);
    expect(o.status).toBe("draft");
    expect(`${o.title} ${o.description}`).not.toContain(name);
    expect(await as(exec, () => actions.createOpeningFromDeal({ dealId }))).toEqual({ ok: false, error: "This deal already has a recruiting opening." });
  });
});

describe("follow-ups", () => {
  it("reminds the person who set the date, once per date", async () => {
    const { dealId } = await newProspect();
    ok(await as(hr, () => actions.setFollowUp({ dealId, nextFollowUpDate: "2026-01-05" })));
    await runPipelineFollowUps("2026-01-05");
    await runPipelineFollowUps("2026-01-05");
    const notes = await rows<{ user_id: string; title: string; body: string | null }>(sql`select user_id, title, body from ops.notifications where kind = 'clientpipeline.follow_up' and user_id = ${hr.id}`);
    expect(notes.filter((n) => n.title.startsWith("Follow up with"))).toHaveLength(1);
  });

  it("the list counts a deal waiting too long", async () => {
    const { dealId } = await newProspect();
    ok(await as(exec, () => actions.changeDealStatus({ dealId, status: "waiting_for_contract", happenedOn: "2025-01-01" })));
    const data = await as(exec, () => getPipeline({ ...EMPTY_FILTERS, followUpOnly: true, status: "all" }, { page: 1, pageSize: 100 }));
    expect(data.rows.find((r) => r.dealId === dealId)?.followUp).toBe("stuck");
  });
});

describe("spreadsheet import", () => {
  it("refuses flagged rows until fixed, applies in one go, and can be undone", async () => {
    const a = uniq("Testalturo");
    const b = uniq("Testdeus");
    const parsed = parseSheet([
      ["Client", "number of VAs", "Status", "Start Date", "VA Hired", "Notes"],
      [a, "1", "VA Hired", "09/16/2025", "Jona Testcruz", "Medical VA"],
      [a, "1", "Interviewing", "", "", "Part Time Translator"],
      [b, "6-100", "Interviewing", "", "", "Contract signed"],
    ]);
    if ("error" in parsed) throw new Error(parsed.error);
    const batchId = await stagePipelineSheet(exec, { fileName: "sheet.csv", sha256: "x", rows: parsed.rows });
    const [stored] = await rows<{ payload_enc: string }>(sql`select payload_enc from ops.client_pipeline_import_batches where id = ${batchId}`);
    expect(stored.payload_enc).not.toContain("Jona");

    const blocked = await as(exec, () => importActions.applyPipelineImport({ batchId, fixes: [] }));
    expect(blocked.ok).toBe(false);
    const result = ok(await as(exec, () => importActions.applyPipelineImport({ batchId, fixes: [{ line: 4, vaCount: "6" }] })));
    expect(result).toMatchObject({ rows: 3, prospectsCreated: 2, dealsCreated: 3, placements: 1 });
    const [batch] = await rows<{ payload_enc: string | null; status: string }>(sql`select payload_enc, status from ops.client_pipeline_import_batches where id = ${batchId}`);
    expect(batch).toEqual({ payload_enc: null, status: "applied" });
    const deals = await rows(sql`select d.id from ops.client_deals d join ops.client_prospects p on p.id = d.prospect_id where p.business_name = ${a} and d.archived_at is null`);
    expect(deals).toHaveLength(2);

    ok(await as(exec, () => importActions.undoPipelineImport({ batchId })));
    const left = await rows(sql`select id from ops.client_prospects where business_name in (${a}, ${b}) and archived_at is null`);
    expect(left).toHaveLength(0);
  });
});

describe("the daily clean-up of previews nobody applied", () => {
  it("wipes the rows of a preview older than 14 days and keeps a newer one", async () => {
    const stage = () => {
      const parsed = parseSheet([["Client", "number of VAs", "Status"], [uniq("Teststale"), "1", "Interviewing"]]);
      if ("error" in parsed) throw new Error(parsed.error);
      return stagePipelineSheet(exec, { fileName: "sheet.csv", sha256: "x", rows: parsed.rows });
    };
    const stale = await stage();
    const fresh = await stage();
    await db.execute(sql`update ops.client_pipeline_import_batches set created_at = now() - interval '15 days' where id = ${stale}`);

    // The whole daily job, as the scheduler runs it: it also clears the other import previews.
    expect((await runImportPurge()).discarded).toBeGreaterThanOrEqual(1);

    const state = async (id: string) => (await rows<{ status: string; payload_enc: string | null }>(sql`select status, payload_enc from ops.client_pipeline_import_batches where id = ${id}`))[0];
    expect(await state(stale)).toEqual({ status: "discarded", payload_enc: null });
    expect((await state(fresh)).status).toBe("preview");
    expect((await state(fresh)).payload_enc).not.toBeNull();
  });
});

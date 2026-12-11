import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { endPayrollLinesWhenDone } from "./payroll-test-helpers";

// Real-database test: someone leaves the internal team. Their rate paid per FTE becomes a fixed monthly rate while they keep their other
// (client) rate, and nobody else's pay moves. Invented people and figures only. Periods are half months of 2050 (2150 where a change reaches back).

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("server-only", () => ({}));

const { db } = await import("@/lib/db");
endPayrollLinesWhenDone(db);
const actions = await import("@/modules/payroll/actions");
const { createPayLine, updatePayLine, savePaySettings, createPayRun, submitRun, approveRun, updateRunPeople } = actions;
const { getWorksheet, getRates, getPayments } = await import("@/modules/payroll/queries");
const { getPayrollHistory } = await import("@/modules/payroll/history-queries");
const { decryptRunLine } = await import("@/modules/payroll/service");
const { buildStatement } = await import("@/modules/payroll/payslip-queries");
const { payslipView } = await import("@/modules/payroll/payslip");

type Row = Record<string, unknown>;
const rows = async <T = Row>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
const uniq = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
const as = (who: unknown) => {
  current.user = who;
};

async function account(level: "preparer" | "approver") {
  const id = randomUUID();
  await db.execute(sql`insert into core.users (id, email, payroll_access) values (${id}, ${`${uniq("basis")}@example.com`}, ${level})`);
  await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, 'employee')`);
  return { id, email: "x@example.com", roles: ["employee"], payrollAccess: level };
}
async function person() {
  const [e] = await rows<{ id: string }>(sql`
    insert into core.employees (legal_first_name, legal_last_name, work_email, status)
    values ('Noel', ${uniq("Testsantos")}, ${`${uniq("emp")}@example.com`}, 'active') returning id`);
  return e.id;
}
const client = async (name: string) => (await rows<{ id: string }>(sql`insert into core.clients (name) values (${uniq(name)}) returning id`))[0].id;

type Period = { periodStart: string; periodEnd: string };
/** Half month `n` of 2050 (0 = 1 to 15 January, 1 = 16 to 31 January, ...). */
function slot(n: number, year = 2050): Period {
  const month = Math.floor(n / 2) + 1;
  const mm = String(month).padStart(2, "0");
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return n % 2 === 0 ? { periodStart: `${year}-${mm}-01`, periodEnd: `${year}-${mm}-15` } : { periodStart: `${year}-${mm}-16`, periodEnd: `${year}-${mm}-${last}` };
}

let preparer: Awaited<ReturnType<typeof account>>;
let approver: Awaited<ReturnType<typeof account>>;
beforeAll(async () => {
  preparer = await account("preparer");
  approver = await account("approver");
  as(preparer);
  expect(await savePaySettings({ cutoffDivisor: 11, changeWarnPercent: 10, extraRegular: "125", extraRestDay: "130", extraRestDayOver8: "169", reason: "Test rates", effectiveFrom: "2050-01-01" })).toMatchObject({ ok: true });
});

/** A rate with no end date, from the first day of `from`, until `to` when given. */
async function giveLine(employeeId: string, from: Period, over: Record<string, unknown>) {
  as(preparer);
  const r = await createPayLine({ employeeId, hoursPerDay: 8, paymentMethod: "remitly", effectiveFrom: from.periodStart, monthly: "22,000", ...over });
  if (!r.ok) throw new Error(`line failed: ${r.error}`);
  return r.data.lineKey;
}
const perFte = (perFteAmount: string, over: Record<string, unknown> = {}) => ({ basis: "per_fte", perFte: perFteAmount, monthly: "", alias: "Internal team", ...over });
const fixed = (lineKey: string, from: Period, over: Record<string, unknown> = {}) => ({
  lineKey,
  hoursPerDay: 8,
  paymentMethod: "remitly",
  effectiveFrom: from.periodStart,
  basis: "monthly",
  monthly: "40,000",
  fte: "0",
  reason: "New contract",
  ...over,
});
const update = async (input: Record<string, unknown>) => {
  as(preparer);
  return updatePayLine(input);
};
async function newRun(p: Period) {
  as(preparer);
  const r = await createPayRun(p);
  if (!r.ok) throw new Error(`run failed: ${r.error}`);
  return r.data.runId;
}
const sheetOf = async (runId: string, who: unknown = preparer) => {
  as(who);
  return (await getWorksheet(runId))!;
};
const linesOf = (runId: string, employeeId: string) =>
  rows<{ id: string; alias: string | null; client_id: string | null; payload_enc: string; excluded: boolean }>(
    sql`select id, alias, client_id, payload_enc, excluded from payroll.pay_run_lines where run_id = ${runId} and employee_id = ${employeeId} order by id`,
  );
const payloadsOf = async (runId: string, employeeId: string) => (await linesOf(runId, employeeId)).filter((l) => !l.excluded).map((l) => ({ ...l, payload: decryptRunLine(l.id, l.payload_enc) }));
async function approve(runId: string) {
  as(preparer);
  expect(await submitRun({ runId })).toMatchObject({ ok: true });
  const hash = (await sheetOf(runId, approver)).expectedHash!;
  as(approver);
  expect(await approveRun({ runId, expectedHash: hash })).toMatchObject({ ok: true });
}
const versionCount = async (lineKey: string) => (await rows(sql`select 1 from payroll.pay_lines where line_key = ${lineKey}`)).length;

describe("leaving the internal team", () => {
  it("pays the fixed rate and the client rate, leaves everyone else and the earlier run as they were", async () => {
    const [before, after] = [slot(0), slot(1)];
    const [company, other] = [await client("Company Xray "), await client("Client Yankee ")];
    const [leaver, stays, contractor] = [await person(), await person(), await person()];
    const internal = await giveLine(leaver, before, perFte("1,100", { clientId: company }));
    await giveLine(leaver, before, { clientId: other, fte: "1" });
    await giveLine(stays, before, perFte("1,500"));
    await giveLine(contractor, before, { fte: "1" });

    const first = await newRun(before);
    expect((await sheetOf(first)).totals?.fte).toBe("2");
    await approve(first);
    const frozen = await linesOf(first, leaver);

    // The next run is already being prepared when the change is made.
    const second = await newRun(after);
    const paidBefore = (await payloadsOf(second, stays))[0].payload.result.net;
    expect(paidBefore).toBe(300_000n); // 2 FTE x 1,500.00

    expect(await update(fixed(internal, after, { clientId: company }))).toMatchObject({ ok: true });
    as(preparer);
    expect(await updateRunPeople({ runId: second })).toMatchObject({ ok: true });

    // The total, and so the rest of the internal team's pay, did not move.
    const sheet = await sheetOf(second);
    expect(sheet.totals?.fte).toBe("2");
    expect((await payloadsOf(second, stays))[0].payload.result.net).toBe(paidBefore);

    const mine = await payloadsOf(second, leaver);
    expect(mine).toHaveLength(2);
    const fixedLine = mine.find((l) => l.client_id === company)!;
    expect(fixedLine.alias).toBeNull();
    expect(fixedLine.payload.perFte).toBeUndefined();
    expect(fixedLine.payload.rate).toMatchObject({ monthlyCentavos: 4_000_000n, fteHundredths: 0 });
    expect(fixedLine.payload.result.net).toBe(2_000_000n);
    expect(mine.find((l) => l.client_id === other)!.payload.result.net).toBe(1_100_000n);
    expect(sheet.checks.blocking).toEqual([]);
    expect(sheet.checks.warnings.filter((w) => w.employeeId === leaver && (w.code === "fte_not_set" || w.code === "duplicate_pay_line"))).toEqual([]);

    await approve(second);
    // The statement reads as a fixed monthly rate: no FTE wording anywhere on it.
    const [run] = await rows<{ periodStart: string; periodEnd: string; settingsSnapshot: unknown; isTest: boolean }>(
      sql`select period_start::text as "periodStart", period_end::text as "periodEnd", settings_snapshot as "settingsSnapshot", is_test as "isTest" from payroll.pay_runs where id = ${second}`,
    );
    const statement = payslipView((await buildStatement(db, second, leaver, run))!);
    expect(JSON.stringify(statement)).not.toMatch(/\bFTE\b|Internal team/i);
    expect(JSON.stringify(statement)).toContain("40,000.00");
    expect(statement.total).toBe("31,000.00");
    // On the payment list they are now with the contractors; the one who stayed is not.
    as(preparer);
    const people = (await getPayments(second))!.people;
    expect(people.find((p) => p.employeeId === leaver)!.group).toBe("contractors");
    expect(people.find((p) => p.employeeId === stays)!.group).toBe("internal");

    // The earlier run is exactly what it was.
    expect(await linesOf(first, leaver)).toEqual(frozen);

    // The history shows the change of rate; the audit log holds no figure.
    as(preparer);
    const history = await getPayrollHistory({ employeeId: leaver, page: 1 });
    expect(JSON.stringify(history.rows.filter((r) => r.action === "line_updated"))).toContain("40,000.00");
    const audit = JSON.stringify(await rows(sql`select before, after, metadata from ops.audit_log where action = 'payroll.line.update' and actor_user_id = ${preparer.id}`)).replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "<id>",
    );
    expect(audit).not.toMatch(/40,000|40000|4000000/);
  });

  it("refuses a switch that would stop the person's other rate, and writes nothing", async () => {
    const p = slot(4);
    const other = await client("Client Zulu ");
    const leaver = await person();
    const internal = await giveLine(leaver, p, perFte("1,100"));
    const clientLine = await giveLine(leaver, p, { clientId: other, fte: "1" });
    const had = await versionCount(internal);

    // No client and no alias counts as the same job as the client rate; the same client and no alias does too.
    for (const over of [{}, { clientId: other }]) {
      const refused = await update(fixed(internal, slot(5), over));
      expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/same job.*alias/i) });
    }
    expect(await versionCount(internal)).toBe(had);
    as(preparer);
    expect((await getRates()).filter((r) => r.employeeId === leaver).map((r) => [r.lineKey, r.endsOn]).sort()).toEqual([[clientLine, null], [internal, null]].sort());

    // With its own alias it is fine.
    expect(await update(fixed(internal, slot(5), { alias: "Operations" }))).toMatchObject({ ok: true });
  });

  it("is not held up by a rate for the same job that ended before the switch", async () => {
    const leaver = await person();
    const company = await client("Company Whiskey ");
    const internal = await giveLine(leaver, slot(18), perFte("1,100", { clientId: company }));
    // An earlier monthly rate at the same company that lasted only the first cutoff of the internal rate.
    await giveLine(leaver, slot(18), { clientId: company, endsOn: slot(18).periodEnd });
    expect(await update(fixed(internal, slot(19), { clientId: company }))).toMatchObject({ ok: true });
  });

  it("won't switch under a change already scheduled that still pays the old way", async () => {
    // A change that reaches back is refused once any later run is approved, and other test files leave approved runs behind in the shared
    // test database, so this one works in a year after all of them.
    const [from, between, raise] = [slot(8, 2150), slot(9, 2150), slot(10, 2150)];
    const leaver = await person();
    const internal = await giveLine(leaver, from, perFte("1,100"));
    expect(await update({ ...fixed(internal, raise), basis: "per_fte", perFte: "1,200", monthly: "", alias: "Internal team", reason: "Raise" })).toMatchObject({ ok: true });

    const early = await update(fixed(internal, between, { alias: "Operations" }));
    expect(early).toMatchObject({ ok: false, error: expect.stringContaining(`A change from ${raise.periodStart} still pays this rate per FTE`) });

    expect(await update(fixed(internal, raise, { alias: "Operations" }))).toMatchObject({ ok: true });
    expect(await update(fixed(internal, between, { alias: "Operations" }))).toMatchObject({ ok: true });
  });

  it("can move back to the internal team", async () => {
    const p = slot(14);
    const leaver = await person();
    const line = await giveLine(leaver, p, perFte("1,100"));
    expect(await update(fixed(line, slot(15), { alias: "Operations" }))).toMatchObject({ ok: true });
    expect(await update({ ...fixed(line, slot(16)), basis: "per_fte", perFte: "1,300", monthly: "", fte: "", alias: "Internal team" })).toMatchObject({ ok: true });
    const back = (await payloadsOf(await newRun(slot(16)), leaver))[0].payload;
    expect(back.rate).toEqual({ monthlyCentavos: 0n, perFteCentavos: 130_000n });
    expect(back.perFte).toBeDefined();
  });
});

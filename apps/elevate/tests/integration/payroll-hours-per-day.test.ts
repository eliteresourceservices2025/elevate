import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { endPayrollLinesWhenDone } from "./payroll-test-helpers";

// Real-database test: a workday of 7.5 hours on a pay rate (it was a whole-number column, so a 7 and a half hour day could only be saved as
// 7 or 8 and printed that way on the contractor payment statement). Invented names and figures only. Every period is a half month of 2049.

const current = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth", () => ({ requireUser: vi.fn(async () => current.user) }));
vi.mock("@/lib/rate-limit", () => ({ allowRequest: vi.fn(async () => true) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("server-only", () => ({}));

const { db } = await import("@/lib/db");
endPayrollLinesWhenDone(db);
const { createPayLine, updatePayLine, savePaySettings, createPayRun } = await import("@/modules/payroll/actions");
const { getRates } = await import("@/modules/payroll/queries");
const { decryptRunLine } = await import("@/modules/payroll/service");
const { payslipView } = await import("@/modules/payroll/payslip");

type Row = Record<string, unknown>;
const rows = async <T = Row>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
let seq = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}x${seq++}`;

async function person() {
  const [e] = await rows<{ id: string }>(sql`
    insert into core.employees (legal_first_name, legal_last_name, work_email, status)
    values ('Liza', ${uniq("Testreyes")}, ${`${uniq("emp")}@example.com`}, 'active') returning id`);
  return e.id;
}
/** Half month `n` of 2049. */
function slot(n: number) {
  const month = Math.floor(n / 2) + 1;
  const mm = String(month).padStart(2, "0");
  const last = new Date(Date.UTC(2049, month, 0)).getUTCDate();
  return n % 2 === 0 ? { periodStart: `2049-${mm}-01`, periodEnd: `2049-${mm}-15` } : { periodStart: `2049-${mm}-16`, periodEnd: `2049-${mm}-${last}` };
}
const hoursInDb = async (employeeId: string) => (await rows<{ h: string }>(sql`select hours_per_day::text as h from payroll.pay_lines where employee_id = ${employeeId} order by created_at`)).map((r) => r.h);

let preparer: unknown;
beforeAll(async () => {
  const id = randomUUID();
  await db.execute(sql`insert into core.users (id, email, payroll_access) values (${id}, ${`${uniq("hpd")}@example.com`}, 'preparer')`);
  await db.execute(sql`insert into core.user_roles (user_id, role_slug) values (${id}, 'employee')`);
  preparer = { id, email: "x@example.com", roles: ["employee"], payrollAccess: "preparer" };
  current.user = preparer;
  const saved = await savePaySettings({
    cutoffDivisor: 11,
    changeWarnPercent: 10,
    extraRegular: "125",
    extraRestDay: "130",
    extraRestDayOver8: "169",
    reason: "Test rates",
    effectiveFrom: "2048-11-01",
  });
  expect(saved).toMatchObject({ ok: true });
});

describe("a 7.5 hour workday on a rate", () => {
  it("is saved as 7.5, listed as 7.5 on the Rates tab, and carried into the pay run and the statement", async () => {
    const emp = await person();
    const p = slot(0);
    current.user = preparer;
    const made = await createPayLine({ employeeId: emp, hoursPerDay: 7.5, paymentMethod: "remitly", effectiveFrom: p.periodStart, endsOn: p.periodEnd, monthly: "22,000" });
    expect(made).toMatchObject({ ok: true });
    expect(await hoursInDb(emp)).toEqual(["7.50"]);

    const rate = (await getRates()).find((r) => r.employeeId === emp);
    expect(rate?.hoursPerDay).toBe(7.5);

    const run = await createPayRun(p);
    if (!run.ok) throw new Error(`run failed: ${run.error}`);
    const [line] = await rows<{ id: string; payload_enc: string }>(sql`select id, payload_enc from payroll.pay_run_lines where run_id = ${run.data.runId} and employee_id = ${emp}`);
    const payload = decryptRunLine(line.id, line.payload_enc);
    expect(payload.hoursPerDay).toBe(7.5);
    expect(payload.input.hoursPerDay).toBe(7.5);
    // 22,000 a month is 1,000 a day (11 days a cutoff), and 1,000 / 7.5 hours is 133.33 an hour.
    expect(payload.result.hourly).toBe(13_333n);

    const view = payslipView({
      name: "Liza Testreyes",
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      hiredOn: null,
      lines: [{ alias: null, clientName: null, input: payload.input, result: payload.result }],
      paidOn: null,
      payslipNumber: "PS-TEST0001-ABCD",
      paymentMethods: ["remitly"],
      multipliersBp: { regular: 12500, restDay: 13000, restDayOver8: 16900, holiday: 10000 },
      signatory: null,
    });
    expect(view.lines[0].computation.find((r) => r.label === "Hours per day")?.amount).toBe("7.5");
    expect(view.lines[0].computation.find((r) => r.label === "Hourly rate")?.amount).toBe("133.33");
  });

  it("can be set on a change to an existing rate, and the earlier whole-number version keeps its 8", async () => {
    const emp = await person();
    const p = slot(1);
    current.user = preparer;
    const made = await createPayLine({ employeeId: emp, hoursPerDay: 8, paymentMethod: "remitly", effectiveFrom: p.periodStart, monthly: "22,000" });
    if (!made.ok) throw new Error(`line failed: ${made.error}`);
    const changed = await updatePayLine({
      lineKey: made.data.lineKey,
      hoursPerDay: 7.5,
      paymentMethod: "remitly",
      effectiveFrom: slot(2).periodStart,
      monthly: "22,000",
      reason: "Her day is seven and a half hours",
    });
    expect(changed).toMatchObject({ ok: true });
    expect(await hoursInDb(emp)).toEqual(["8.00", "7.50"]);
  });

  it("is checked by the server and by the database: quarter hours only, from 1 to 12", async () => {
    const emp = await person();
    current.user = preparer;
    for (const bad of [7.3, 0.5, 12.5, 13]) {
      const r = await createPayLine({ employeeId: emp, hoursPerDay: bad, paymentMethod: "remitly", effectiveFrom: slot(3).periodStart, monthly: "22,000" });
      expect(r.ok, `hoursPerDay ${bad}`).toBe(false);
    }
    expect(await hoursInDb(emp)).toEqual([]);
    // Even a direct write cannot get past the table's own limit.
    await expect(
      db.execute(sql`insert into payroll.pay_lines (id, line_key, employee_id, hours_per_day, payment_method, effective_from, amounts_enc, created_by)
        values (gen_random_uuid(), gen_random_uuid(), ${emp}, 0.5, 'remitly', '2049-03-01', 'x', ${(preparer as { id: string }).id})`),
    ).rejects.toThrow();
  });
});

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, describe, expect, it, vi } from "vitest";
import { endPayrollLinesWhenDone } from "./payroll-test-helpers";

// Real-database test for `pnpm db:seed`: the fake pay lines must fit the pay_lines table as it is now.

vi.mock("server-only", () => ({}));

const { db } = await import("@/lib/db");
endPayrollLinesWhenDone(db);
const { fieldCrypto } = await import("@/lib/crypto");
const { SEED_PAY_LINES } = await import("@/lib/seed/data");
const { insertSeedPayLine } = await import("@/lib/seed/pay-lines");
const { decryptLineAmounts } = await import("@/modules/payroll/service");

const sql = postgres(process.env.DATABASE_URL!, { prepare: false, onnotice: () => {} });
afterAll(() => sql.end());

describe("seed pay lines", () => {
  it("are accepted by the database and read back by payroll with their rate and FTE", async () => {
    const tag = randomUUID().slice(0, 8);
    const [user] = await sql<{ id: string }[]>`insert into core.users (id, email) values (${randomUUID()}, ${`seed.lines.${tag}@example.com`}) returning id`;
    const [employee] = await sql<{ id: string }[]>`
      insert into core.employees (legal_first_name, legal_last_name, work_email) values ('Seed', ${`Lines${tag}`}, ${`seed.person.${tag}@example.com`}) returning id`;

    const half = SEED_PAY_LINES.find((l) => l.fteHundredths === 50)!;
    const id = await insertSeedPayLine(sql, fieldCrypto(), half, { employeeId: employee!.id, authorId: user!.id });

    const [row] = await sql<{ amounts_enc: string }[]>`select amounts_enc from payroll.pay_lines where id = ${id}`;
    expect(decryptLineAmounts(id, row!.amounts_enc)).toEqual({ monthlyCentavos: BigInt(half.monthlyCentavos), fteHundredths: 50 });
  });
});

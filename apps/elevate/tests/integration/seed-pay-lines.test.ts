import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { createFieldCrypto } from "@/lib/crypto-core";
import { SEED_PAY_LINES } from "@/lib/seed/data";
import { insertSeedPayLines } from "@/lib/seed/pay-lines";

// Real-database test: `pnpm db:seed` writes pay lines with its own SQL, so a payroll schema change can break it unseen.

vi.mock("server-only", () => ({}));
const { decryptLineAmounts } = await import("@/modules/payroll/service");

describe("seeding the fake pay lines", () => {
  it("fits the real table, can be read by the app, and adds nothing the second time", async () => {
    // Everything is rolled back: these lines are encrypted with this file's key and must not reach later files' pay runs.
    class Undo extends Error {}
    const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });
    const crypto = createFieldCrypto(process.env.FIELD_ENCRYPTION_KEYS);
    try {
      await expect(
        sql.begin(async (tx) => {
          const author = randomUUID();
          await tx`insert into core.users (id, email) values (${author}, ${`${author}@example.com`})`;
          const employeeIds: string[] = [];
          const count = Math.max(...SEED_PAY_LINES.map((l) => l.employeeIndex)) + 1;
          for (let i = 0; i < count; i += 1) {
            const [e] = await tx<{ id: string }[]>`
              insert into core.employees (legal_first_name, legal_last_name, work_email, status)
              values ('Seed', 'Linetest', ${`${randomUUID()}@example.com`}, 'active') returning id`;
            employeeIds.push(e.id);
          }

          expect(await insertSeedPayLines(tx, crypto, employeeIds, author)).toBe(SEED_PAY_LINES.length);
          expect(await insertSeedPayLines(tx, crypto, employeeIds, author)).toBe(0);

          for (const l of SEED_PAY_LINES) {
            const [row] = await tx<{ id: string; amounts_enc: string }[]>`
              select id, amounts_enc from payroll.pay_lines where employee_id = ${employeeIds.at(l.employeeIndex)!}`;
            expect(decryptLineAmounts(row.id, row.amounts_enc)).toEqual({ monthlyCentavos: BigInt(l.monthlyCentavos), fteHundredths: l.fteHundredths });
          }
          throw new Undo();
        }),
      ).rejects.toThrow(Undo);
    } finally {
      await sql.end();
    }
  });
});

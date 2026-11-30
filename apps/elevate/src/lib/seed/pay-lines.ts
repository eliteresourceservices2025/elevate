import { randomUUID } from "node:crypto";
import type { ISql } from "postgres";
import type { createFieldCrypto } from "@/lib/crypto-core";
import type { LineAmountsJson } from "@/modules/payroll/service";
import { SEED_PAY_LINES } from "./data";

/**
 * The invented pay lines of `pnpm db:seed`, with amounts encrypted in the shape and context the app uses (`pay_line:<id>`).
 * A person who already has a pay line gets no new one. Returns how many were added.
 */
export async function insertSeedPayLines(sql: ISql, crypto: ReturnType<typeof createFieldCrypto>, employeeIds: string[], authorId: string): Promise<number> {
  let added = 0;
  for (const l of SEED_PAY_LINES) {
    const employeeId = employeeIds.at(l.employeeIndex);
    if (!employeeId) continue;
    const [has] = await sql`select 1 from payroll.pay_lines where employee_id = ${employeeId} limit 1`;
    if (has) continue;
    const id = randomUUID();
    const amounts: LineAmountsJson = { monthlyCentavos: l.monthlyCentavos, fteHundredths: l.fteHundredths };
    await sql`
      insert into payroll.pay_lines (id, line_key, employee_id, alias, hours_per_day, payment_method, effective_from, amounts_enc, created_by)
      values (${id}, ${randomUUID()}, ${employeeId}, ${l.alias}, ${l.hoursPerDay}, 'remitly', ${l.effectiveFrom}::date,
              ${crypto.encrypt(JSON.stringify(amounts), `pay_line:${id}`)}, ${authorId})`;
    added += 1;
  }
  return added;
}

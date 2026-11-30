import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import type { FieldCrypto } from "@/lib/crypto-core";
import type { SeedPayLine } from "./data";

/** Writes one fake pay line the way the app stores it: amounts encrypted with the context `pay_line:<id>`. */
export async function insertSeedPayLine(sql: Sql, crypto: Pick<FieldCrypto, "encrypt">, line: SeedPayLine, ids: { employeeId: string; authorId: string }): Promise<string> {
  const id = randomUUID();
  const amounts = JSON.stringify({ monthlyCentavos: line.monthlyCentavos, fteHundredths: line.fteHundredths, pesoAllowanceCentavos: line.pesoAllowanceCentavos, dollarAllowanceCents: line.dollarAllowanceCents });
  await sql`
    insert into payroll.pay_lines (id, line_key, employee_id, alias, hours_per_day, payment_method, effective_from, amounts_enc, created_by)
    values (${id}, ${randomUUID()}, ${ids.employeeId}, ${line.alias}, ${line.hoursPerDay}, 'remitly', ${line.effectiveFrom}::date,
            ${crypto.encrypt(amounts, `pay_line:${id}`)}, ${ids.authorId})`;
  return id;
}

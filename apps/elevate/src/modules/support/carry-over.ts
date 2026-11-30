import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { fieldCrypto } from "@/lib/crypto";
import { db } from "@/lib/db";
import { DEFAULT_TIMEZONE, formatInZone, resolveTimeZone } from "@/lib/time";
import { writeAudit } from "@/modules/audit/write";
import { messageContext as oldMessageContext } from "@/modules/reports/constants";
import { CATEGORY_INFO, SUBJECT_MAX, defaultPriority, needsWorkDate, replyDueAt, routeFor, type Category } from "./rules";
import { supportTicketEvents, supportTicketFiles, supportTicketMessages, supportTickets } from "./schema";
import { bodyContext, messageContext, readTargets, subjectContext } from "./ticket-service";

// One-time copy of the OPEN items of the two old inboxes (Contact support and technical issue reports) into Support desk tickets
// (owner decision 2026-11-27). The old tables are read, never changed. Safe to run again: what was copied is skipped. Nobody is
// notified. Run with `pnpm support:carry-over` (a preview) and then with --apply.

const TOPIC: Record<string, Category> = { sign_in: "sign_in", time_clock: "hours", jibble: "tracker_app", data: "other", other: "other" };
const KIND: Record<string, Category> = { clock: "hours", jibble: "tracker_app", internet_power: "internet_power", device: "device", other: "other" };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type OldItem = {
  legacyType: "support" | "tech_issue";
  legacyId: string;
  requesterUserId: string;
  employeeId: string | null;
  category: Category;
  subject: string;
  body: string;
  workDate: string | null;
  createdAt: Date;
};

export type CarryOverResult = { support: number; techIssues: number; messages: number; files: number; skipped: number };

const rowsOf = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

async function oldItems(tx: Tx): Promise<OldItem[]> {
  const support = await rowsOf<{ id: string; user_id: string; employee_id: string | null; topic: string; subject: string; message: string; page: string | null; created_at: string }>(
    tx,
    sql`select s.id::text as id, s.user_id::text as user_id, (select e.id::text from core.employees e where e.user_id = s.user_id and e.archived_at is null limit 1) as employee_id,
               s.topic, s.subject, s.message, s.page, s.created_at from ops.support_requests s where s.status = 'open' order by s.created_at`,
  );
  const issues = await rowsOf<{ id: string; requester: string; employee_id: string; kind: string; details: string; happened_at: string; created_at: string; zone: string | null }>(
    tx,
    sql`select r.id::text as id, coalesce(e.user_id, r.reported_by)::text as requester, r.employee_id::text as employee_id, r.kind, r.details, r.happened_at, r.created_at,
               (select p.time_zone from time.clock_prefs p where p.employee_id = r.employee_id) as zone
        from time.tech_issue_reports r join core.employees e on e.id = r.employee_id where r.status = 'open' order by r.created_at`,
  );
  const items: OldItem[] = [
    ...support.map((s) => ({
      legacyType: "support" as const,
      legacyId: s.id,
      requesterUserId: s.user_id,
      employeeId: s.employee_id,
      category: TOPIC[s.topic] ?? "other",
      subject: s.subject.slice(0, SUBJECT_MAX),
      body: s.page ? `${s.message}\n\nPage: ${s.page}` : s.message,
      workDate: null,
      createdAt: new Date(s.created_at),
    })),
    ...issues.map((r) => {
      const category = KIND[r.kind] ?? "other";
      return {
        legacyType: "tech_issue" as const,
        legacyId: r.id,
        requesterUserId: r.requester,
        employeeId: r.employee_id,
        category,
        subject: `${CATEGORY_INFO[category].label} problem`,
        body: r.details,
        workDate: needsWorkDate(category) ? formatInZone(new Date(r.happened_at), resolveTimeZone(r.zone ?? DEFAULT_TIMEZONE), "yyyy-MM-dd") : null,
        createdAt: new Date(r.created_at),
      };
    }),
  ];
  // Oldest first, so the new numbers follow the order people asked in.
  return items.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

class DryRun extends Error {}

export async function carryOverOldInboxes({ apply, now = new Date() }: { apply: boolean; now?: Date }): Promise<CarryOverResult> {
  const result: CarryOverResult = { support: 0, techIssues: 0, messages: 0, files: 0, skipped: 0 };
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('support:carry-over'))`);
      const targets = await readTargets(tx);
      for (const item of await oldItems(tx)) {
        const [done] = await rowsOf<{ id: string }>(tx, sql`select id from ops.support_tickets where legacy_type = ${item.legacyType} and legacy_id = ${item.legacyId}`);
        if (done) {
          result.skipped += 1;
          continue;
        }
        const messages = await rowsOf<{ id: string; author_user_id: string; author_kind: string; body_enc: string; created_at: string }>(
          tx,
          sql`select id::text as id, author_user_id::text as author_user_id, author_kind, body_enc, created_at from ops.report_messages
              where report_type = ${item.legacyType} and report_id = ${item.legacyId} order by created_at, id`,
        );
        const answeredAt = messages.find((m) => m.author_kind === "handler")?.created_at;
        const id = randomUUID();
        const priority = defaultPriority(item.category);
        await tx.insert(supportTickets).values({
          id,
          requesterUserId: item.requesterUserId,
          employeeId: item.employeeId,
          category: item.category,
          route: routeFor(item.category),
          priority,
          status: answeredAt ? "open" : "new",
          subjectEnc: fieldCrypto().encrypt(item.subject, subjectContext(id)),
          bodyEnc: fieldCrypto().encrypt(item.body, bodyContext(id)),
          workDate: item.workDate,
          // Counted from now, not from the old date: an old item must not arrive already overdue.
          firstReplyDueAt: replyDueAt(now, priority, targets),
          firstRepliedAt: answeredAt ? new Date(answeredAt) : null,
          legacyType: item.legacyType,
          legacyId: item.legacyId,
          createdAt: item.createdAt,
          updatedAt: now,
        });
        await tx.insert(supportTicketEvents).values({ ticketId: id, actorUserId: null, kind: "created", toValue: item.category, createdAt: item.createdAt });
        for (const m of messages) {
          const messageId = randomUUID();
          const body = fieldCrypto().decrypt(m.body_enc, oldMessageContext(item.legacyId, m.id));
          await tx.insert(supportTicketMessages).values({ id: messageId, ticketId: id, authorUserId: m.author_user_id, kind: "reply", bodyEnc: fieldCrypto().encrypt(body, messageContext(id, messageId)), createdAt: new Date(m.created_at) });
          result.messages += 1;
        }
        if (item.legacyType === "tech_issue") {
          // The screenshots stay where they are (the people bucket); the ticket points at them and deletes them on its own schedule.
          const shots = await rowsOf<{ storage_path: string; mime: string; size_bytes: number | null; sha256: string | null; uploaded_by: string | null; created_at: string }>(
            tx,
            sql`select storage_path, mime, size_bytes, sha256, uploaded_by::text as uploaded_by, created_at from time.correction_evidence where issue_id = ${item.legacyId} and purged_at is null`,
          );
          for (const s of shots) {
            const [known] = s.uploaded_by ? await rowsOf<{ id: string }>(tx, sql`select id from core.users where id = ${s.uploaded_by}`) : [];
            await tx.insert(supportTicketFiles).values({ ticketId: id, uploadedBy: known ? s.uploaded_by! : item.requesterUserId, bucket: "employee-docs", storagePath: s.storage_path, mime: s.mime, sizeBytes: s.size_bytes, sha256: s.sha256, createdAt: new Date(s.created_at) });
            result.files += 1;
          }
          result.techIssues += 1;
        } else result.support += 1;
      }
      // A preview does the same work and then throws it away, so its counts are exact.
      if (!apply) throw new DryRun();
      await writeAudit({ actor: null, action: "support.carry_over", targetType: "support_ticket", targetId: "carry-over", metadata: { ...result } }, tx);
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  return result;
}

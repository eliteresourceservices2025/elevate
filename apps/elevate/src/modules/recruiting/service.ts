import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { authorize, type ActionName, type AuthzUser } from "@/lib/authz";
import { db } from "@/lib/db";
import { ActionFailure } from "@/lib/run-action";
import { writeAudit } from "@/modules/audit/write";
import { applicantSelfIdSchema } from "@/modules/demographics/validators";
import { saveApplicantSelfId } from "@/modules/demographics/service";
import { sniffFileKind } from "@/modules/documents/files";
import { BUCKETS, getDocumentStorage } from "@/modules/documents/storage";
import { userRoles, users } from "@/modules/core/schema";
import { notify } from "@/modules/notifications/service";
import { POOL_MONTHS, RESUME_KINDS, RESUME_MAX_BYTES, addMonthsUtc, isApplyable, isTerminalStage, type OpeningStatus, type Stage } from "./constants";
import { keywordColumns } from "./keywords";
import { BUILT_IN_TEMPLATES, receivedMail, type MailTemplate, type TemplateKind } from "./mail";
import { extractResumeText } from "./resume-text";
import { slugify, uniqueSlug } from "./slug";
import { applicationStageHistory, applications, candidateEmails, candidates, emailTemplates, jobOpenings, openingHiringTeam, recruitingSettings } from "./schema";
import { applySchema } from "./validators";

// Internals that take the acting user as an argument: not a "use server" file, so they are not public endpoints.

type Executor = Pick<typeof db, "insert" | "select" | "update" | "delete" | "execute">;

export async function hiringTeamIds(executor: Executor, openingId: string): Promise<string[]> {
  const rows = await executor.select({ userId: openingHiringTeam.userId }).from(openingHiringTeam).where(eq(openingHiringTeam.openingId, openingId));
  return rows.map((r) => r.userId);
}

/** Roles that hold `recruiting.view` (keep in step with permissions.ts). */
export const RECRUITING_ROLES = ["super_admin", "hr_admin", "recruiter", "team_lead"] as const;

/**
 * Keeps only the people who still hold a recruiting role today. An opening's creator, hiring team and interview panel are saved ids:
 * after a role is taken away they must stop getting recruiting notices.
 */
export async function stillOnRecruiting(executor: Executor, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await executor
    .select({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(and(inArray(users.id, userIds), inArray(userRoles.roleSlug, [...RECRUITING_ROLES]), isNull(users.archivedAt)));
  return [...new Set(rows.map((r) => r.id))];
}

/** Authorizes an action on one opening. A team lead's "team" scope means "on this opening's hiring team". */
export async function authorizeForOpening(user: AuthzUser, action: ActionName, openingId: string) {
  await authorize(user, action, { managerChainUserIds: await hiringTeamIds(db, openingId) });
}

export async function openingIdOfApplication(executor: Executor, applicationId: string): Promise<string | null> {
  const [row] = await executor.select({ openingId: applications.openingId }).from(applications).where(eq(applications.id, applicationId));
  return row?.openingId ?? null;
}

export async function loadTemplate(executor: Executor, kind: TemplateKind): Promise<MailTemplate> {
  const [row] = await executor.select({ subject: emailTemplates.subject, body: emailTemplates.body }).from(emailTemplates).where(eq(emailTemplates.kind, kind));
  return row ?? BUILT_IN_TEMPLATES[kind];
}

export async function getRetentionSettings(executor: Executor = db) {
  const [row] = await executor.select().from(recruitingSettings).where(eq(recruitingSettings.id, 1));
  return row ?? { id: 1, retentionEnabled: false, rejectedMonths: 12, withdrawnMonths: 6, updatedBy: null, updatedAt: new Date() };
}

export async function queueCandidateEmail(executor: Executor, mail: { applicationId: string; toEmail: string; kind: "received" | "rejection" | "interview"; subject: string; text: string; html: string; dedupeKey: string; attachment?: { fileName: string; mimeType: string; content: string } }) {
  await executor
    .insert(candidateEmails)
    .values({ applicationId: mail.applicationId, toEmail: mail.toEmail, kind: mail.kind, subject: mail.subject, body: JSON.stringify({ text: mail.text, html: mail.html }), attachment: mail.attachment ?? null, dedupeKey: mail.dedupeKey })
    .onConflictDoNothing();
}

/**
 * Marks an application Hired inside the caller's transaction (stage, stage history, audit). Only offers/hiring calls this, after it
 * has authorized. A hire is final; an already hired or terminal application is refused.
 */
export async function markHired(tx: Executor, actor: { id: string; email: string }, applicationId: string): Promise<void> {
  const [app] = await tx.select().from(applications).where(eq(applications.id, applicationId)).for("update");
  if (!app) throw new ActionFailure("That application was not found.");
  if (app.stage === "hired") throw new ActionFailure("They were already hired.");
  if (isTerminalStage(app.stage as Stage)) throw new ActionFailure("Reopen the application before hiring.");
  await tx.update(applications).set({ stage: "hired", stageChangedAt: new Date(), closedAt: new Date() }).where(eq(applications.id, applicationId));
  await tx.insert(applicationStageHistory).values({ applicationId, fromStage: app.stage, toStage: "hired", byUserId: actor.id, note: "Hired" });
  await writeAudit({ actor, action: "recruiting.move", targetType: "application", targetId: applicationId, before: { stage: app.stage }, after: { stage: "hired" } }, tx);
}

export type ApplyResult = { ok: true } | { ok: false; error: string; field?: string };

/**
 * The public application. The caller (the /api/careers/apply route) has already applied the rate limit. Everything is checked
 * here: the honeypot, the privacy consent, the file by its bytes. A second application to the same opening looks exactly like
 * the first one to the applicant (no hint that an address is known), and adds nothing.
 */
export async function submitApplication(raw: Record<string, unknown>, file: { bytes: Uint8Array; name: string } | null): Promise<ApplyResult> {
  const parsed = applySchema.safeParse(raw);
  if (!parsed.success) {
    // A filled honeypot gets the same answer as success, so a bot learns nothing.
    if (parsed.error.issues.some((i) => i.path[0] === "website")) return { ok: true };
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form and try again.", field: String(issue?.path[0] ?? "") };
  }
  const v = parsed.data;

  // The optional self-identification answers are checked on their own. They never decide anything about the application.
  const selfId = applicantSelfIdSchema.safeParse({ gender: v.gender, genderOther: v.genderOther, orientation: v.orientation, orientationOther: v.orientationOther, religion: v.religion, religionOther: v.religionOther });
  if (!selfId.success) return { ok: false, error: selfId.error.issues[0]?.message ?? "Check your answers and try again.", field: String(selfId.error.issues[0]?.path[0] ?? "gender") };

  if (!file || file.bytes.length === 0) return { ok: false, error: "Please attach your resume (PDF or DOCX).", field: "resume" };
  if (file.bytes.length > RESUME_MAX_BYTES) return { ok: false, error: "Your resume is too large. The limit is 4 MB.", field: "resume" };
  const kind = sniffFileKind(file.bytes);
  if (kind !== "pdf" && kind !== "docx") return { ok: false, error: "Your resume must be a PDF or a Word (DOCX) file.", field: "resume" };
  if (!(RESUME_KINDS as readonly string[]).includes(kind)) return { ok: false, error: "Your resume must be a PDF or a Word (DOCX) file.", field: "resume" };

  const [opening] = await db.select().from(jobOpenings).where(eq(jobOpenings.id, v.openingId));
  if (!opening || !isApplyable(opening.status as OpeningStatus, opening.archivedAt !== null)) return { ok: false, error: "This job is no longer accepting applications." };

  // Keyword match: the resume is read here, on our server, once; only the percentage and the found/missing words are kept.
  const sets = { required: opening.keywordsRequired, nice: opening.keywordsNice };
  const keyword = keywordColumns(sets.required.length + sets.nice.length > 0 ? await extractResumeText(file.bytes, kind) : null, sets);

  // Optional consent to keep their details for future roles; it only starts the clock, staff still choose who goes in the pool.
  const poolColumns = v.poolConsent ? { poolConsentAt: new Date(), poolExpiresAt: addMonthsUtc(new Date(), POOL_MONTHS) } : {};

  const path = `resumes/${randomUUID()}.${kind}`;
  const sha = createHash("sha256").update(file.bytes).digest("hex");
  const storage = getDocumentStorage();
  await storage.write(BUCKETS.recruiting, path, file.bytes, kind === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");

  const displayName = `${v.fullName.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 60) || "resume"} - resume.${kind}`;
  try {
    const result = await db.transaction(async (tx) => {
      const [notice] = await tx.execute<{ version: number }>(sql`
        select pv.version from docs.policy_versions pv join docs.policies p on p.id = pv.policy_id
        where p.kind = 'privacy_notice' and pv.status = 'published' order by pv.version desc limit 1`);
      const noticeVersion = notice ? `v${notice.version}` : null;

      const [existing] = await tx.select().from(candidates).where(and(sql`lower(${candidates.email}) = ${v.email}`, sql`${candidates.anonymizedAt} is null`));
      let candidateId: string;
      let oldResume: string | null = null;
      if (existing) {
        const [again] = await tx.select({ id: applications.id }).from(applications).where(and(eq(applications.openingId, opening.id), eq(applications.candidateId, existing.id)));
        if (again) return { duplicate: true as const, oldResume: null };
        candidateId = existing.id;
        oldResume = existing.resumePath;
        await tx.update(candidates).set({ fullName: v.fullName, phone: v.phone ?? existing.phone, country: v.country ?? existing.country, resumePath: path, resumeName: displayName, resumeKind: kind, resumeSha256: sha, consentNoticeVersion: noticeVersion, consentAt: new Date(), ...poolColumns }).where(eq(candidates.id, candidateId));
      } else {
        const [created] = await tx
          .insert(candidates)
          .values({ email: v.email, fullName: v.fullName, phone: v.phone ?? null, country: v.country ?? null, consentNoticeVersion: noticeVersion, resumePath: path, resumeName: displayName, resumeKind: kind, resumeSha256: sha, ...poolColumns })
          .returning({ id: candidates.id });
        candidateId = created.id;
      }

      const [app] = await tx.insert(applications).values({ openingId: opening.id, candidateId, note: v.note ?? null, source: v.source ?? null, sourceDetail: v.sourceDetail ?? null, ...(keyword ?? {}) }).onConflictDoNothing().returning({ id: applications.id });
      if (!app) return { duplicate: true as const, oldResume: null };

      await saveApplicantSelfId(tx, candidateId, selfId.data);
      await tx.insert(applicationStageHistory).values({ applicationId: app.id, fromStage: null, toStage: "applied" });
      await writeAudit({ actor: null, action: "recruiting.apply", targetType: "application", targetId: app.id, after: { openingId: opening.id, noticeVersion } }, tx);

      if (opening.sendAck) {
        const mail = receivedMail({ fullName: v.fullName, jobTitle: opening.title }, await loadTemplate(tx, "received"));
        await queueCandidateEmail(tx, { applicationId: app.id, toEmail: v.email, kind: "received", subject: mail.subject, text: mail.text, html: mail.html, dedupeKey: `received:${app.id}` });
      }
      const team = new Set(await stillOnRecruiting(tx, [...(opening.createdBy ? [opening.createdBy] : []), ...(await hiringTeamIds(tx, opening.id))]));
      if (team.size > 0) {
        await notify(tx, [...team].map((userId) => ({ userId, kind: "recruiting.new_application", title: "New application", body: `For ${opening.title}.`, link: `/recruiting/${opening.id}` })));
      }
      return { duplicate: false as const, oldResume };
    });

    if (result.duplicate) {
      await storage.remove(BUCKETS.recruiting, [path]).catch(() => undefined);
      return { ok: true };
    }
    // The "we got your application" note goes out now, not at the next 30-minute run (imported here: jobs.ts imports this file).
    await (await import("./immediate")).sendRecruitingEmailsNow();
    // The newest resume replaces the old one (applicants fix their file); the old object is removed only after the commit.
    if (result.oldResume) await storage.remove(BUCKETS.recruiting, [result.oldResume]).catch(() => undefined);
    return { ok: true };
  } catch (error) {
    await storage.remove(BUCKETS.recruiting, [path]).catch(() => undefined);
    throw error;
  }
}

// ---- Import from TalentHR (Phase 5) ---------------------------------------------------------------------------------------------
// Used by the TalentHR pull to load ACTIVE applicants. Jobs come in closed (HR reopens one to use it) and no email is ever queued for an
// imported applicant. These take the acting user as a parameter, so they are internals, not public endpoints.

export const IMPORT_NOTICE = "talenthr-import";

/** The readable address for a job: the title's, numbered when another job already has it. `excludeId` is the job being edited. */
export async function freeSlug(tx: Executor, title: string, excludeId?: string): Promise<string> {
  const rows = await tx.select({ slug: jobOpenings.slug }).from(jobOpenings).where(excludeId ? and(sql`${jobOpenings.slug} is not null`, sql`${jobOpenings.id} <> ${excludeId}`) : sql`${jobOpenings.slug} is not null`);
  return uniqueSlug(slugify(title), new Set(rows.map((r) => (r.slug as string).toLowerCase())));
}

/** Whether another job already uses this address. */
export async function slugTaken(tx: Executor, slug: string, excludeId?: string): Promise<boolean> {
  const rows = await tx.select({ id: jobOpenings.id }).from(jobOpenings).where(and(sql`lower(${jobOpenings.slug}) = ${slug.toLowerCase()}`, excludeId ? sql`${jobOpenings.id} <> ${excludeId}` : sql`true`)).limit(1);
  return rows.length > 0;
}

export async function createImportedOpening(tx: Executor, actor: { id: string; email: string }, input: { title: string; description: string; location?: string | null }): Promise<string> {
  const [o] = await tx
    .insert(jobOpenings)
    .values({ title: input.title.trim().slice(0, 120) || "Imported job", slug: await freeSlug(tx, input.title.trim().slice(0, 120) || "Imported job"), description: (input.description.trim() || "Imported from TalentHR.").slice(0, 8000), location: (input.location ?? "").trim().slice(0, 80) || "Remote", status: "closed", sendAck: false, sendRejection: false, createdBy: actor.id, closedAt: new Date() })
    .returning({ id: jobOpenings.id });
  await writeAudit({ actor, action: "recruiting.import_opening", targetType: "job_opening", targetId: o.id }, tx);
  return o.id;
}

/**
 * A DRAFT job opening made from a signed client pipeline deal (owner decision 2026-12-04: Executives may press it too, under
 * `clientpipeline.edit`, checked by the caller). Only a draft: HR or a Recruiter reviews and publishes it in Recruiting as usual.
 */
export async function createDraftOpeningFromPipeline(tx: Executor, actor: { id: string; email: string }, input: { title: string; description: string; clientId: string | null; dealId: string }): Promise<string> {
  const title = input.title.trim().slice(0, 120) || "New opening";
  const [o] = await tx
    .insert(jobOpenings)
    .values({ title, slug: await freeSlug(tx, title), description: input.description.trim().slice(0, 8000) || title, location: "Remote", clientId: input.clientId, status: "draft", createdBy: actor.id })
    .returning({ id: jobOpenings.id });
  await writeAudit({ actor, action: "recruiting.opening_create", targetType: "job_opening", targetId: o.id, after: { via: "client_pipeline", dealId: input.dealId } }, tx);
  return o.id;
}

export type ImportedApplication = {
  openingId: string;
  email: string;
  fullName: string;
  phone?: string | null;
  stage: "applied" | "screening" | "interview" | "assessment" | "offer";
  appliedAt?: Date | null;
  note?: string | null;
  /** Already stored in the recruiting bucket by the caller. */
  resume?: { path: string; name: string; kind: "pdf" | "docx"; sha256: string } | null;
};

/** Adds an applicant and their application. Returns null when this person already applied to that opening. An existing candidate keeps their own details and resume. */
export async function importApplication(tx: Executor, actor: { id: string; email: string }, input: ImportedApplication): Promise<{ applicationId: string; candidateCreated: boolean } | null> {
  const email = input.email.trim().toLowerCase();
  const [existing] = await tx.select().from(candidates).where(and(sql`lower(${candidates.email}) = ${email}`, sql`${candidates.anonymizedAt} is null`));
  let candidateId: string;
  let candidateCreated = false;
  if (existing) {
    const [again] = await tx.select({ id: applications.id }).from(applications).where(and(eq(applications.openingId, input.openingId), eq(applications.candidateId, existing.id)));
    if (again) return null;
    candidateId = existing.id;
    if (!existing.resumePath && input.resume) await tx.update(candidates).set({ resumePath: input.resume.path, resumeName: input.resume.name, resumeKind: input.resume.kind, resumeSha256: input.resume.sha256 }).where(eq(candidates.id, existing.id));
  } else {
    const [made] = await tx
      .insert(candidates)
      .values({ email, fullName: input.fullName.trim().slice(0, 120) || email, phone: input.phone?.trim().slice(0, 40) || null, consentNoticeVersion: IMPORT_NOTICE, resumePath: input.resume?.path ?? null, resumeName: input.resume?.name ?? null, resumeKind: input.resume?.kind ?? null, resumeSha256: input.resume?.sha256 ?? null })
      .returning({ id: candidates.id });
    candidateId = made.id;
    candidateCreated = true;
  }
  const at = input.appliedAt ?? new Date();
  const [app] = await tx.insert(applications).values({ openingId: input.openingId, candidateId, stage: input.stage, note: input.note?.trim().slice(0, 2000) || null, appliedAt: at, stageChangedAt: new Date() }).onConflictDoNothing().returning({ id: applications.id });
  if (!app) return null;
  await tx.insert(applicationStageHistory).values({ applicationId: app.id, fromStage: null, toStage: "applied", note: "Imported from TalentHR", at });
  if (input.stage !== "applied") await tx.insert(applicationStageHistory).values({ applicationId: app.id, fromStage: "applied", toStage: input.stage, byUserId: actor.id, note: "Stage in TalentHR" });
  await writeAudit({ actor, action: "recruiting.import_application", targetType: "application", targetId: app.id, after: { openingId: input.openingId, stage: input.stage, candidateCreated } }, tx);
  return { applicationId: app.id, candidateCreated };
}

/** What the applicant pool copies from a careers application (read only; the pool module never writes recruiting tables). Null when the application is unknown or the person's data was removed. The caller has already checked recruiting.view. */
export async function candidateForPool(applicationId: string): Promise<{ candidateId: string; fullName: string; email: string; phone: string | null; position: string; poolConsentAt: Date | null; poolExpiresAt: Date | null; anonymized: boolean } | null> {
  const [row] = await db
    .select({
      candidateId: candidates.id,
      fullName: candidates.fullName,
      email: candidates.email,
      phone: candidates.phone,
      position: jobOpenings.title,
      poolConsentAt: candidates.poolConsentAt,
      poolExpiresAt: candidates.poolExpiresAt,
      anonymizedAt: candidates.anonymizedAt,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, applicationId));
  if (!row) return null;
  const { anonymizedAt, ...rest } = row;
  return { ...rest, anonymized: anonymizedAt !== null };
}

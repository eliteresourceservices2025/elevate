import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { authorize, can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { pageInfo, type PageInfo } from "@/lib/pagination";
import { escapeLike } from "@/modules/recruiting/applicant-filters";
import { clients } from "@/modules/people/schema";
import { viewerZone } from "./interviews";
import { POOL_STATUSES, consentState, statusSortOrder, type ConsentMethod, type ConsentState, type PoolFileKind, type PoolSource, type PoolStatus, type ScResult } from "./constants";
import type { PoolFilters } from "./filters";
import { poolApplicants, poolFiles, poolFolderMembers, poolFolders, poolStatusHistory } from "./schema";

// Reads for the applicant pool. Every query starts with requireUser() and authorize("pool.view").

export type PoolRow = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  positions: string | null;
  location: string | null;
  status: PoolStatus;
  source: PoolSource | null;
  consentState: ConsentState;
  bsnRn: boolean;
  available: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  archived: boolean;
  folderIds: string[];
  /** Has an active video resume (the sheets' "VR" column). */
  hasVideo: boolean;
  hasResume: boolean;
  /** The latest system check result (by when the check was), or null when none has a result yet. */
  scResult: ScResult | null;
  followUpCount: number;
  lastFollowUpAt: Date | null;
};
export type FolderCount = { id: string; name: string; clientId: string | null; clientName: string | null; count: number };
export type ClientChoice = { id: string; name: string };

/** Staff display names by sign-in account: the people record name, else the email. */
export async function staffNames(userIds: readonly (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const rows = (await db.execute(sql`
    select u.id::text as id, coalesce(nullif(trim(coalesce(nullif(trim(e.preferred_name), ''), e.legal_first_name) || ' ' || e.legal_last_name), ''), u.email) as name
    from core.users u left join core.employees e on e.user_id = u.id and e.archived_at is null
    where u.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as { id: string; name: string }[];
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Sorting by status follows HR's working order (POOL_STATUSES), not the codes' alphabetical order. */
const statusOrder = sql`case ${poolApplicants.status} ${sql.join(
  POOL_STATUSES.map((s) => sql`when ${s} then ${statusSortOrder(s)}`),
  sql` `,
)} else ${POOL_STATUSES.length} end`;

/**
 * The latest system check that has a result, and the last follow-up, as SQL for the list filter, sort and columns. The outer column is
 * written out in full: in a select list drizzle prints a bare "id", which inside the subquery would mean the subquery's own id.
 */
const applicantIdCol = sql`"talent"."pool_applicants"."id"`;
const latestSc = sql<string | null>`(select e.outcome from talent.pool_events e where e.applicant_id = ${applicantIdCol} and e.kind = 'system_check' and e.outcome in ('sc_pass', 'sc_needs_upgrade', 'sc_mac') order by e.starts_at desc, e.id desc limit 1)`;
const lastFollowUp = sql`(select max(f.at) from talent.pool_follow_ups f where f.applicant_id = ${applicantIdCol})`;

/** Active folders with how many live (not archived) people are in each, A to Z. */
async function folderCounts(): Promise<FolderCount[]> {
  const live = and(isNull(poolFolderMembers.removedAt), isNull(poolApplicants.archivedAt), isNull(poolApplicants.anonymizedAt));
  const rows = await db
    .select({
      id: poolFolders.id,
      name: poolFolders.name,
      clientId: poolFolders.clientId,
      clientName: clients.name,
      count: sql<number>`count(${poolApplicants.id})::int`,
    })
    .from(poolFolders)
    .leftJoin(clients, eq(clients.id, poolFolders.clientId))
    .leftJoin(poolFolderMembers, eq(poolFolderMembers.folderId, poolFolders.id))
    .leftJoin(poolApplicants, and(eq(poolApplicants.id, poolFolderMembers.applicantId), live))
    .where(isNull(poolFolders.archivedAt))
    .groupBy(poolFolders.id, clients.name)
    .orderBy(asc(sql`lower(${poolFolders.name})`));
  return rows;
}

export async function listClientChoices(): Promise<ClientChoice[]> {
  const user = await requireUser();
  await authorize(user, "pool.view");
  return db.select({ id: clients.id, name: clients.name }).from(clients).where(isNull(clients.archivedAt)).orderBy(asc(clients.name));
}

export async function listPoolApplicants(filters: PoolFilters, paging: { page: number; pageSize: number }): Promise<{ rows: PoolRow[]; info: PageInfo; folders: FolderCount[]; canManage: boolean; total: number }> {
  const user = await requireUser();
  await authorize(user, "pool.view");

  const conditions: (SQL | undefined)[] = [isNull(poolApplicants.anonymizedAt), filters.archived ? isNotNull(poolApplicants.archivedAt) : isNull(poolApplicants.archivedAt)];
  if (filters.status) conditions.push(eq(poolApplicants.status, filters.status));
  if (filters.source) conditions.push(eq(poolApplicants.source, filters.source));
  if (filters.folderId)
    conditions.push(
      inArray(
        poolApplicants.id,
        db
          .select({ id: poolFolderMembers.applicantId })
          .from(poolFolderMembers)
          // A removed (archived) folder's old link shows nobody, as the folder is gone everywhere else.
          .innerJoin(poolFolders, and(eq(poolFolders.id, poolFolderMembers.folderId), isNull(poolFolders.archivedAt)))
          .where(and(eq(poolFolderMembers.folderId, filters.folderId), isNull(poolFolderMembers.removedAt))),
      ),
    );
  if (filters.consent === "valid") conditions.push(sql`${poolApplicants.consentExpiresAt} > now()`);
  if (filters.consent === "missing") conditions.push(sql`(${poolApplicants.consentExpiresAt} is null or ${poolApplicants.consentExpiresAt} <= now())`);
  if (filters.bsnRn) conditions.push(eq(poolApplicants.bsnRn, true));
  if (filters.available === "yes") conditions.push(eq(poolApplicants.available, true));
  if (filters.available === "no") conditions.push(eq(poolApplicants.available, false));
  if (filters.available === "unknown") conditions.push(isNull(poolApplicants.available));
  const activeFile = (kind: string) => sql`exists (select 1 from talent.pool_files pf where pf.applicant_id = ${poolApplicants.id} and pf.kind = ${kind} and pf.state = 'active')`;
  if (filters.vr === "yes") conditions.push(activeFile("video"));
  if (filters.vr === "no") conditions.push(sql`not ${activeFile("video")}`);
  if (filters.sc === "none") conditions.push(sql`${latestSc} is null`);
  else if (filters.sc) conditions.push(sql`${latestSc} = ${`sc_${filters.sc}`}`);
  if (filters.q) {
    const like = `%${escapeLike(filters.q.toLowerCase())}%`;
    conditions.push(or(sql`lower(${poolApplicants.fullName}) like ${like}`, sql`lower(coalesce(${poolApplicants.email}, '')) like ${like}`, sql`lower(coalesce(${poolApplicants.phone}, '')) like ${like}`, sql`lower(coalesce(${poolApplicants.positions}, '')) like ${like}`));
  }
  const where = and(...conditions);

  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(poolApplicants).where(where);
  const info = pageInfo(total, paging.page, paging.pageSize);
  const by = filters.dir === "asc" ? asc : desc;
  const order =
    filters.sort === "name"
      ? [by(sql`lower(${poolApplicants.fullName})`)]
      : filters.sort === "status"
        ? [by(statusOrder), asc(sql`lower(${poolApplicants.fullName})`)]
        : filters.sort === "followup"
          ? [filters.dir === "asc" ? sql`${lastFollowUp} asc nulls first` : sql`${lastFollowUp} desc nulls last`]
          : filters.sort === "updated"
          ? [by(poolApplicants.updatedAt)]
          : [by(poolApplicants.createdAt)];

  const raw = await db
    .select()
    .from(poolApplicants)
    .where(where)
    .orderBy(...order, asc(poolApplicants.id))
    .limit(info.pageSize)
    .offset(info.offset);

  const ids = raw.map((r) => r.id);
  const memberships = ids.length
    ? await db
        .select({ applicantId: poolFolderMembers.applicantId, folderId: poolFolderMembers.folderId })
        .from(poolFolderMembers)
        .innerJoin(poolFolders, and(eq(poolFolders.id, poolFolderMembers.folderId), isNull(poolFolders.archivedAt)))
        .where(and(inArray(poolFolderMembers.applicantId, ids), isNull(poolFolderMembers.removedAt)))
    : [];
  const foldersOf = new Map<string, string[]>();
  for (const m of memberships) foldersOf.set(m.applicantId, [...(foldersOf.get(m.applicantId) ?? []), m.folderId]);

  const fileKinds = ids.length
    ? await db
        .selectDistinct({ applicantId: poolFiles.applicantId, kind: poolFiles.kind })
        .from(poolFiles)
        .where(and(inArray(poolFiles.applicantId, ids), eq(poolFiles.state, "active")))
    : [];
  const has = new Set(fileKinds.map((f) => `${f.applicantId}:${f.kind}`));

  const tracking = ids.length
    ? await db
        .select({ id: poolApplicants.id, sc: latestSc, followUps: sql<number>`(select count(*)::int from talent.pool_follow_ups f where f.applicant_id = ${applicantIdCol})`, last: sql<string | null>`${lastFollowUp}::text` })
        .from(poolApplicants)
        .where(inArray(poolApplicants.id, ids))
    : [];
  const trackingOf = new Map(tracking.map((t) => [t.id, t]));

  const now = new Date();
  const rows: PoolRow[] = raw.map((r) => ({
    id: r.id,
    fullName: r.fullName,
    email: r.email,
    phone: r.phone,
    positions: r.positions,
    location: r.location,
    status: r.status as PoolStatus,
    source: r.source as PoolSource | null,
    consentState: consentState(r, now),
    bsnRn: r.bsnRn,
    available: r.available,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    archived: r.archivedAt !== null,
    folderIds: foldersOf.get(r.id) ?? [],
    hasVideo: has.has(`${r.id}:video`),
    hasResume: has.has(`${r.id}:resume`),
    scResult: (trackingOf.get(r.id)?.sc ?? null) as ScResult | null,
    followUpCount: trackingOf.get(r.id)?.followUps ?? 0,
    lastFollowUpAt: trackingOf.get(r.id)?.last ? new Date(trackingOf.get(r.id)!.last!) : null,
  }));

  return { rows, info, total, folders: await folderCounts(), canManage: can(user, "pool.manage") };
}

export type PoolApplicantDetail = Omit<PoolRow, "folderIds" | "hasVideo" | "hasResume" | "scResult" | "followUpCount" | "lastFollowUpAt"> & {
  sourceDetail: string | null;
  discDone: boolean;
  offerNote: string | null;
  notes: string | null;
  availabilityCheckedAt: Date | null;
  consentAt: Date | null;
  consentMethod: ConsentMethod | null;
  consentExpiresAt: Date | null;
  consentByName: string | null;
  createdByName: string | null;
};
export type PoolFileRow = { id: string; kind: PoolFileKind; fileName: string; sizeBytes: number; createdAt: Date; uploadedByName: string | null };
export type StatusHistoryRow = { id: string; fromStatus: PoolStatus | null; toStatus: PoolStatus; byName: string | null; note: string | null; at: Date };

/** One person in the pool, with their status history (newest first) and folders. Null for someone unknown or erased. */
export async function getPoolApplicant(id: string): Promise<{ applicant: PoolApplicantDetail; history: StatusHistoryRow[]; files: PoolFileRow[]; folders: FolderCount[]; memberOf: string[]; canManage: boolean; canErase: boolean; viewerZone: string } | null> {
  const user = await requireUser();
  await authorize(user, "pool.view");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;

  const [a] = await db
    .select()
    .from(poolApplicants)
    .where(and(eq(poolApplicants.id, id), isNull(poolApplicants.anonymizedAt)));
  if (!a) return null;

  const history = await db
    .select({ id: poolStatusHistory.id, fromStatus: poolStatusHistory.fromStatus, toStatus: poolStatusHistory.toStatus, byUserId: poolStatusHistory.byUserId, note: poolStatusHistory.note, at: poolStatusHistory.at })
    .from(poolStatusHistory)
    .where(eq(poolStatusHistory.applicantId, id))
    .orderBy(desc(poolStatusHistory.at), desc(poolStatusHistory.id));
  const memberOf = await db
    .select({ folderId: poolFolderMembers.folderId })
    .from(poolFolderMembers)
    .innerJoin(poolFolders, and(eq(poolFolders.id, poolFolderMembers.folderId), isNull(poolFolders.archivedAt)))
    .where(and(eq(poolFolderMembers.applicantId, id), isNull(poolFolderMembers.removedAt)));

  const fileRows = await db
    .select({ id: poolFiles.id, kind: poolFiles.kind, fileName: poolFiles.fileName, sizeBytes: poolFiles.sizeBytes, createdAt: poolFiles.createdAt, uploadedBy: poolFiles.uploadedBy })
    .from(poolFiles)
    .where(and(eq(poolFiles.applicantId, id), eq(poolFiles.state, "active")))
    .orderBy(desc(poolFiles.createdAt), desc(poolFiles.id));

  const names = await staffNames([a.consentBy, a.createdBy, ...history.map((h) => h.byUserId), ...fileRows.map((f) => f.uploadedBy)]);
  const nameOf = (userId: string | null) => (userId ? (names.get(userId) ?? null) : null);

  return {
    applicant: {
      id: a.id,
      fullName: a.fullName,
      email: a.email,
      phone: a.phone,
      positions: a.positions,
      location: a.location,
      status: a.status as PoolStatus,
      source: a.source as PoolSource | null,
      sourceDetail: a.sourceDetail,
      consentState: consentState(a),
      bsnRn: a.bsnRn,
      discDone: a.discDone,
      offerNote: a.offerNote,
      notes: a.notes,
      available: a.available,
      availabilityCheckedAt: a.availabilityCheckedAt,
      consentAt: a.consentAt,
      consentMethod: a.consentMethod as ConsentMethod | null,
      consentExpiresAt: a.consentExpiresAt,
      consentByName: nameOf(a.consentBy),
      createdByName: nameOf(a.createdBy),
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      archived: a.archivedAt !== null,
    },
    history: history.map(({ byUserId, ...h }) => ({ ...h, byName: nameOf(byUserId), fromStatus: h.fromStatus as PoolStatus | null, toStatus: h.toStatus as PoolStatus })),
    files: fileRows.map(({ uploadedBy, ...f }) => ({ ...f, kind: f.kind as PoolFileKind, uploadedByName: nameOf(uploadedBy) })),
    folders: await folderCounts(),
    memberOf: memberOf.map((m) => m.folderId),
    canManage: can(user, "pool.manage"),
    canErase: can(user, "pool.erase"),
    viewerZone: await viewerZone(user.id),
  };
}

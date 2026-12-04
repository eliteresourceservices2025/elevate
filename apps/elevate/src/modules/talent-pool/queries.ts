import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { authorize, can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { pageInfo, type PageInfo } from "@/lib/pagination";
import { escapeLike } from "@/modules/recruiting/applicant-filters";
import { clients } from "@/modules/people/schema";
import { consentState, type ConsentState, type PoolSource, type PoolStatus } from "./constants";
import type { PoolFilters } from "./filters";
import { poolApplicants, poolFolderMembers, poolFolders } from "./schema";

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
};
export type FolderCount = { id: string; name: string; clientId: string | null; clientName: string | null; count: number };
export type ClientChoice = { id: string; name: string };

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
          .where(and(eq(poolFolderMembers.folderId, filters.folderId), isNull(poolFolderMembers.removedAt))),
      ),
    );
  if (filters.consent === "valid") conditions.push(sql`${poolApplicants.consentExpiresAt} > now()`);
  if (filters.consent === "missing") conditions.push(sql`(${poolApplicants.consentExpiresAt} is null or ${poolApplicants.consentExpiresAt} <= now())`);
  if (filters.bsnRn) conditions.push(eq(poolApplicants.bsnRn, true));
  if (filters.available === "yes") conditions.push(eq(poolApplicants.available, true));
  if (filters.available === "no") conditions.push(eq(poolApplicants.available, false));
  if (filters.available === "unknown") conditions.push(isNull(poolApplicants.available));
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
        ? [by(poolApplicants.status), asc(sql`lower(${poolApplicants.fullName})`)]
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
  }));

  return { rows, info, total, folders: await folderCounts(), canManage: can(user, "pool.manage") };
}

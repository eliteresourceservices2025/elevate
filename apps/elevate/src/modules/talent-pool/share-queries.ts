import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { authorize, can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { pageInfo, type PageInfo } from "@/lib/pagination";
import { clients } from "@/modules/people/schema";
import { shareProblem, shareState, type PoolStatus, type ShareDecision, type ShareProblem, type ShareState } from "./constants";
import { viewerZone } from "./interviews";
import { staffNames } from "./queries";
import { poolApplicants, poolFiles, poolShareItems, poolShareResponses, poolShares } from "./schema";

// Reads for client links (phase 4). Every query starts with requireUser() and authorize("pool.view"): Executives read links and the
// clients' answers; only pool.share changes them.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ShareListRow = {
  id: string;
  title: string;
  clientName: string | null;
  state: ShareState;
  expiresAt: Date;
  people: number;
  interview: number;
  notFit: number;
  viewCount: number;
  lastViewedAt: Date | null;
  createdByName: string | null;
  createdAt: Date;
};

type Answer = { decision: ShareDecision; note: string | null; responderName: string | null; at: Date };

/** Every link, newest first, with how many people are on it and how many the client picked (latest answer per person). */
export async function listShares(paging: { page: number; pageSize: number }): Promise<{ rows: ShareListRow[]; info: PageInfo; canShare: boolean; viewerZone: string }> {
  const user = await requireUser();
  await authorize(user, "pool.view");
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(poolShares);
  const info = pageInfo(n, paging.page, paging.pageSize);
  const rows = await db
    .select({ s: poolShares, clientName: clients.name })
    .from(poolShares)
    .leftJoin(clients, eq(clients.id, poolShares.clientId))
    .orderBy(desc(poolShares.createdAt), desc(poolShares.id))
    .limit(info.pageSize)
    .offset(info.offset);
  const ids = rows.map((r) => r.s.id);
  const people = ids.length
    ? await db
        .select({ shareId: poolShareItems.shareId, n: sql<number>`count(*)::int` })
        .from(poolShareItems)
        .where(and(inArray(poolShareItems.shareId, ids), isNull(poolShareItems.removedAt)))
        .groupBy(poolShareItems.shareId)
    : [];
  const latest = ids.length ? await latestAnswers(ids) : [];
  const names = await staffNames(rows.map((r) => r.s.createdBy));
  const now = new Date();
  return {
    info,
    canShare: can(user, "pool.share"),
    viewerZone: await viewerZone(user.id),
    rows: rows.map(({ s, clientName }) => ({
      id: s.id,
      title: s.title,
      clientName: clientName ?? s.clientLabel,
      state: shareState(s, now),
      expiresAt: s.expiresAt,
      people: people.find((p) => p.shareId === s.id)?.n ?? 0,
      interview: latest.filter((a) => a.shareId === s.id && a.decision === "interview").length,
      notFit: latest.filter((a) => a.shareId === s.id && a.decision === "not_fit").length,
      viewCount: s.viewCount,
      lastViewedAt: s.lastViewedAt,
      createdByName: s.createdBy ? (names.get(s.createdBy) ?? null) : null,
      createdAt: s.createdAt,
    })),
  };
}

/** The latest answer per person on each link, for people still on it. */
async function latestAnswers(shareIds: string[]) {
  const rows = await db
    .selectDistinctOn([poolShareResponses.shareId, poolShareResponses.applicantId], {
      shareId: poolShareResponses.shareId,
      applicantId: poolShareResponses.applicantId,
      decision: poolShareResponses.decision,
      note: poolShareResponses.note,
      responderName: poolShareResponses.responderName,
      at: poolShareResponses.at,
    })
    .from(poolShareResponses)
    .innerJoin(poolShareItems, and(eq(poolShareItems.shareId, poolShareResponses.shareId), eq(poolShareItems.applicantId, poolShareResponses.applicantId), isNull(poolShareItems.removedAt)))
    .where(inArray(poolShareResponses.shareId, shareIds))
    .orderBy(poolShareResponses.shareId, poolShareResponses.applicantId, desc(poolShareResponses.at), desc(poolShareResponses.id));
  return rows.map((r) => ({ ...r, decision: r.decision as ShareDecision }));
}

export type ShareItemRow = {
  applicantId: string;
  fullName: string;
  positions: string | null;
  /** Why the client cannot see them right now (consent ran out, archived...), or null when they can. */
  problem: ShareProblem | null;
  hasResume: boolean;
  hasVideo: boolean;
  answer: Answer | null;
  answers: number;
};

export type ShareDetail = {
  id: string;
  title: string;
  clientId: string | null;
  clientName: string | null;
  clientLabel: string | null;
  message: string | null;
  showContact: boolean;
  state: ShareState;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  createdByName: string | null;
  viewCount: number;
  lastViewedAt: Date | null;
  items: ShareItemRow[];
  history: (Answer & { id: string; fullName: string })[];
  canShare: boolean;
  viewerZone: string;
};

/** One link with its people (in the link's order), each person's latest answer, and every answer newest first. */
export async function getShare(id: string): Promise<ShareDetail | null> {
  const user = await requireUser();
  await authorize(user, "pool.view");
  if (!UUID.test(id)) return null;
  const [row] = await db.select({ s: poolShares, clientName: clients.name }).from(poolShares).leftJoin(clients, eq(clients.id, poolShares.clientId)).where(eq(poolShares.id, id));
  if (!row) return null;
  const { s } = row;
  const items = await db
    .select({ item: poolShareItems, a: poolApplicants })
    .from(poolShareItems)
    .innerJoin(poolApplicants, eq(poolApplicants.id, poolShareItems.applicantId))
    .where(and(eq(poolShareItems.shareId, s.id), isNull(poolShareItems.removedAt)))
    .orderBy(asc(poolShareItems.sortOrder), asc(poolShareItems.addedAt));
  const history = await db
    .select({ r: poolShareResponses, fullName: poolApplicants.fullName })
    .from(poolShareResponses)
    .innerJoin(poolApplicants, eq(poolApplicants.id, poolShareResponses.applicantId))
    .where(eq(poolShareResponses.shareId, s.id))
    .orderBy(desc(poolShareResponses.at), desc(poolShareResponses.id))
    .limit(500);
  // A picked file counts as shown only while it is still active (the client sees nothing for an archived one).
  const picked = items.flatMap(({ item }) => [item.resumeFileId, item.videoFileId]).filter((f): f is string => Boolean(f));
  const active = new Set(picked.length ? (await db.select({ id: poolFiles.id }).from(poolFiles).where(and(inArray(poolFiles.id, picked), eq(poolFiles.state, "active")))).map((f) => f.id) : []);
  const names = await staffNames([s.createdBy]);
  const now = new Date();
  const toAnswer = (r: typeof poolShareResponses.$inferSelect): Answer => ({ decision: r.decision as ShareDecision, note: r.note, responderName: r.responderName, at: r.at });
  return {
    id: s.id,
    title: s.title,
    clientId: s.clientId,
    clientName: row.clientName ?? s.clientLabel,
    clientLabel: s.clientLabel,
    message: s.message,
    showContact: s.showContact,
    state: shareState(s, now),
    expiresAt: s.expiresAt,
    revokedAt: s.revokedAt,
    createdAt: s.createdAt,
    createdByName: s.createdBy ? (names.get(s.createdBy) ?? null) : null,
    viewCount: s.viewCount,
    lastViewedAt: s.lastViewedAt,
    items: items.map(({ item, a }) => {
      const mine = history.filter((h) => h.r.applicantId === a.id);
      return {
        applicantId: a.id,
        fullName: a.fullName,
        positions: a.positions,
        problem: shareProblem({ ...a, status: a.status as PoolStatus }, now),
        hasResume: Boolean(item.resumeFileId && active.has(item.resumeFileId)),
        hasVideo: Boolean(item.videoFileId && active.has(item.videoFileId)),
        answer: mine[0] ? toAnswer(mine[0].r) : null,
        answers: mine.length,
      };
    }),
    history: history.map(({ r, fullName }) => ({ id: r.id, fullName, ...toAnswer(r) })),
    canShare: can(user, "pool.share"),
    viewerZone: await viewerZone(user.id),
  };
}

export type ApplicantShareRow = { shareId: string; title: string; clientName: string | null; state: ShareState; expiresAt: Date; answer: Answer | null };

/** The links one person is on now, newest first, with the client's latest answer about them. */
export async function sharesForApplicant(applicantId: string): Promise<ApplicantShareRow[]> {
  const user = await requireUser();
  await authorize(user, "pool.view");
  if (!UUID.test(applicantId)) return [];
  const rows = await db
    .select({ s: poolShares, clientName: clients.name })
    .from(poolShareItems)
    .innerJoin(poolShares, eq(poolShares.id, poolShareItems.shareId))
    .leftJoin(clients, eq(clients.id, poolShares.clientId))
    .where(and(eq(poolShareItems.applicantId, applicantId), isNull(poolShareItems.removedAt)))
    .orderBy(desc(poolShares.createdAt))
    .limit(100);
  const answers = rows.length
    ? await db
        .select()
        .from(poolShareResponses)
        .where(and(eq(poolShareResponses.applicantId, applicantId), inArray(poolShareResponses.shareId, rows.map((r) => r.s.id))))
        .orderBy(desc(poolShareResponses.at), desc(poolShareResponses.id))
    : [];
  const now = new Date();
  return rows.map(({ s, clientName }) => {
    const a = answers.find((r) => r.shareId === s.id);
    return { shareId: s.id, title: s.title, clientName: clientName ?? s.clientLabel, state: shareState(s, now), expiresAt: s.expiresAt, answer: a ? { decision: a.decision as ShareDecision, note: a.note, responderName: a.responderName, at: a.at } : null };
  });
}

export type ActiveShareChoice = { id: string; title: string };

/** Links that are not turned off, newest first, for "Add to a link" in the pool's bulk bar. */
export async function activeShareChoices(): Promise<ActiveShareChoice[]> {
  const user = await requireUser();
  await authorize(user, "pool.share");
  return db.select({ id: poolShares.id, title: poolShares.title }).from(poolShares).where(isNull(poolShares.revokedAt)).orderBy(desc(poolShares.createdAt)).limit(100);
}

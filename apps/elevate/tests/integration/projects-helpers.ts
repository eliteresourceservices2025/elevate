import { sql } from "drizzle-orm";
import type { RoleSlug } from "@/lib/roles";
import { makePerson, rows, uniq, type Person, type TestUser } from "./support-desk-helpers";

// People for the boards' database tests. A "staff" person has an internal role; a "va" holds only the contractor/VA role.

export const staff = (label: string, role: RoleSlug = "team_lead") => makePerson(label, { roles: [role, "employee"] });
export const va = (label = "pjva") => makePerson(label, { roles: ["employee"] });
export const boardName = () => `Board ${uniq("b")}`;

export const columnsOf = (boardId: string) =>
  rows<{ id: string; name: string; rank: string; is_done: boolean }>(sql`select id, name, rank, is_done from ops.board_columns where board_id = ${boardId} and archived_at is null order by rank, id`);

export const roleOn = async (boardId: string, userId: string) =>
  (await rows<{ role: string }>(sql`select role from ops.board_members where board_id = ${boardId} and user_id = ${userId}`))[0]?.role ?? null;

export const audits = (targetId: string, action: string) =>
  rows<{ actor_user_id: string; metadata: Record<string, unknown> | null; before: unknown; after: unknown }>(sql`select actor_user_id, metadata, before, after from ops.audit_log where target_id = ${targetId} and action = ${action} order by id`);

export type { Person, TestUser };

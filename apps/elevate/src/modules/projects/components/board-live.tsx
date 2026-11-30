"use client";

import { useBoardRefresh } from "./use-board-refresh";

/** Mounted on a board page so it reloads when someone else changes the board. */
export function BoardLive({ boardId, version }: { boardId: string; version: number }) {
  useBoardRefresh(boardId, version);
  return null;
}

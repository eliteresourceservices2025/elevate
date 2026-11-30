"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { pollBoard } from "../board-actions";

const EVERY_MS = 20_000;

/**
 * Keeps an open board current without Realtime: on focus and every 20 seconds it asks for the board's version and reloads the page's
 * data only when that changed. A reload keeps what is being typed.
 */
export function useBoardRefresh(boardId: string, version: number) {
  const router = useRouter();
  const seen = useRef(version);
  useEffect(() => {
    seen.current = version;
  }, [version]);
  useEffect(() => {
    let asking = false;
    const check = async () => {
      if (asking || document.hidden) return;
      asking = true;
      try {
        const result = await pollBoard({ boardId });
        // A refusal means the person lost access: reload, so the page says so.
        if (!result.ok || result.data.version !== seen.current) {
          if (result.ok) seen.current = result.data.version;
          router.refresh();
        }
      } catch {
        // No connection: try again next time.
      } finally {
        asking = false;
      }
    };
    const timer = window.setInterval(check, EVERY_MS);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [boardId, router]);
}

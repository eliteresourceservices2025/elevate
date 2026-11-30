"use client";

import { useState } from "react";
import { afterRefresh, dropped, shownWith, started, stored, type Unsaved } from "../unsaved";

/** Changes shown before the server has them. `source` is the page's data: a new one means it was read again. */
export function useUnsaved<P>(source: unknown) {
  const [changes, setChanges] = useState<Unsaved<P>>({});
  const [seen, setSeen] = useState(source);
  if (source !== seen) {
    setSeen(source);
    setChanges(afterRefresh);
  }
  return {
    shown: <C extends { id: string }>(card: C): C => shownWith(changes, card),
    start: (id: string, patch: P) => setChanges((now) => started(now, id, patch)),
    stored: (id: string) => setChanges((now) => stored(now, id)),
    drop: (id: string) => setChanges((now) => dropped(now, id)),
  };
}

// Changes shown on screen before the server has them. The page's data can be read again at any moment (the board checks every 20 seconds),
// so a change is laid over that data until a refresh that is sure to include it. Pure; the hook is components/use-unsaved.ts.

export type Unsaved<P> = Record<string, { patch: P; stored: boolean }>;

export const started = <P>(now: Unsaved<P>, id: string, patch: P): Unsaved<P> => ({ ...now, [id]: { patch, stored: false } });

/** The server has it: the next data read includes it. */
export const stored = <P>(now: Unsaved<P>, id: string): Unsaved<P> => {
  const change = now[id];
  return change ? { ...now, [id]: { ...change, stored: true } } : now;
};

/** Refused, or it never arrived. */
export const dropped = <P>(now: Unsaved<P>, id: string): Unsaved<P> => Object.fromEntries(Object.entries(now).filter(([key]) => key !== id));

/** New page data arrived: what the server already had is in it; what is still being saved stays on screen. */
export const afterRefresh = <P>(now: Unsaved<P>): Unsaved<P> => Object.fromEntries(Object.entries(now).filter(([, change]) => !change.stored));

export const shownWith = <P, C extends { id: string }>(now: Unsaved<P>, card: C): C => {
  const change = now[card.id];
  return change ? { ...card, ...change.patch } : card;
};

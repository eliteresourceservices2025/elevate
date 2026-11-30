import type { ActionResult } from "@/lib/run-action";
import { BAD_CARD_FILE, NOT_ARRIVED, STALE_CARD_UPLOAD, cardFileProblem } from "./file-rules";

// The browser's side of "Add file": ask for a slot, send the bytes, then have the server check them. A retry reuses the slot and does not
// send the same file twice.

type Slot = { fileId: string; path: string; token: string };
/** What already went up, kept by the form between attempts. */
export type SentUploads = Map<File, Slot & { arrived: boolean }>;

export type SendFileDeps = {
  request: (input: { cardId: string; name: string; mime: string; size: number }) => Promise<ActionResult<Slot>>;
  /** Puts the file in storage with the one-time token; false when it did not arrive. */
  put: (path: string, token: string, file: File) => Promise<boolean>;
  finalize: (input: { fileId: string }) => Promise<ActionResult>;
};

export async function sendCardFile(cardId: string, file: File, cache: SentUploads, deps: SendFileDeps): Promise<ActionResult> {
  const problem = cardFileProblem(file);
  if (problem) return { ok: false, error: problem };

  let slot = cache.get(file);
  if (!slot) {
    const asked = await deps.request({ cardId, name: file.name, mime: file.type, size: file.size });
    if (!asked.ok) return asked;
    slot = { ...asked.data, arrived: false };
    cache.set(file, slot);
  }
  if (!slot.arrived) {
    if (!(await deps.put(slot.path, slot.token, file))) return { ok: false, error: NOT_ARRIVED };
    slot.arrived = true;
  }

  const done = await deps.finalize({ fileId: slot.fileId });
  // The server removed the upload (refused, or cleaned up after a day): start afresh next time.
  if (done.ok || done.error === STALE_CARD_UPLOAD || done.error === BAD_CARD_FILE) cache.delete(file);
  else if (done.error === NOT_ARRIVED) slot.arrived = false;
  return done;
}

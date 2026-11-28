import type { ActionResult } from "@/lib/run-action";
import { STALE_UPLOAD, type Category } from "../rules";
import { createTicketSchema } from "../ticket-validators";

// The browser's side of "Send ticket". A screenshot waiting on the server counts against the person (a few at most, for a day), so the
// form is checked before anything is uploaded and a retry reuses what already went up.

/** The upload id of each picked file, kept by the form between attempts. */
export type UploadCache = Map<File, string>;

export type SendDeps = {
  requestUpload: (input: { mime: string; size: number }) => Promise<ActionResult<{ id: string; path: string; token: string }>>;
  /** Puts the file in storage with the one-time token; false when it did not arrive. */
  put: (path: string, token: string, file: File) => Promise<boolean>;
  create: (input: unknown) => Promise<ActionResult<{ id: string; ref: string }>>;
};

export type TicketFields = { category: Category; subject: string; details: string; workDate: string };

/** Stands in for the ids that do not exist yet, so the form can be checked before uploading. */
const PENDING_ID = "00000000-0000-4000-8000-000000000000";

export async function sendTicket(fields: TicketFields, files: File[], cache: UploadCache, deps: SendDeps): Promise<ActionResult<{ id: string; ref: string }>> {
  const checked = createTicketSchema.safeParse({ ...fields, fileIds: files.map(() => PENDING_ID) });
  if (!checked.success) return { ok: false, error: checked.error.issues[0].message };

  const fileIds: string[] = [];
  for (const file of files) {
    let id = cache.get(file);
    if (!id) {
      const upload = await deps.requestUpload({ mime: file.type, size: file.size });
      if (!upload.ok) return upload;
      if (!(await deps.put(upload.data.path, upload.data.token, file))) return { ok: false, error: "A screenshot did not upload. Try again." };
      id = upload.data.id;
      cache.set(file, id);
    }
    fileIds.push(id);
  }

  const result = await deps.create({ ...fields, fileIds });
  // The server dropped an earlier upload (for example the page sat open for a day): upload afresh next time.
  if (!result.ok && result.error === STALE_UPLOAD) cache.clear();
  return result;
}

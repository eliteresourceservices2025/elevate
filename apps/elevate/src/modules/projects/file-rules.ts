import { ALLOWED_TYPES_TEXT, MAX_FILE_BYTES, kindFromMime } from "@/modules/documents/files";

// File rules shared by the upload form and the server. Pure (no server-only imports).

export const BAD_CARD_FILE = `That file cannot be used. Add a ${ALLOWED_TYPES_TEXT} under 10 MB, without macros.`;
export const STALE_CARD_UPLOAD = "That upload is no longer there. Add the file again.";
export const NOT_ARRIVED = "The file did not upload. Try again.";

/** Why a picked file would be refused before anything is uploaded, or null. The server checks the real type by its bytes afterwards. */
export function cardFileProblem(file: { type: string; size: number }): string | null {
  return kindFromMime(file.type) && file.size > 0 && file.size <= MAX_FILE_BYTES ? null : BAD_CARD_FILE;
}

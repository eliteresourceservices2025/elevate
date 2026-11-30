import { describe, expect, it, vi } from "vitest";
import { BAD_CARD_FILE, STALE_CARD_UPLOAD } from "./file-rules";
import { sendCardFile, type SendFileDeps, type SentUploads } from "./send-file";

// What the browser does on "Add file". An unfinished upload counts against the person (six at most), so nothing is asked for a file the
// server would refuse, and a retry never uploads the same file twice.

const CARD = "11111111-1111-4111-8111-111111111111";
const pdf = (name = "plan.pdf", size = 20, type = "application/pdf") => new File([new Uint8Array(size)], name, { type });

function deps(finalize: SendFileDeps["finalize"] = async () => ({ ok: true, data: undefined })) {
  let n = 0;
  return {
    request: vi.fn<SendFileDeps["request"]>(async () => {
      n += 1;
      return { ok: true, data: { fileId: `f${n}`, path: `p${n}`, token: "k" } };
    }),
    put: vi.fn<SendFileDeps["put"]>(async () => true),
    finalize: vi.fn<SendFileDeps["finalize"]>(finalize),
  };
}

describe("adding a file from the browser", () => {
  it("asks for nothing when the file would be refused", async () => {
    const d = deps();
    expect((await sendCardFile(CARD, pdf("a.xlsx", 20, "application/vnd.ms-excel"), new Map(), d)).ok).toBe(false);
    expect((await sendCardFile(CARD, pdf("big.pdf", 10 * 1024 * 1024 + 1), new Map(), d)).ok).toBe(false);
    expect((await sendCardFile(CARD, pdf("empty.pdf", 0), new Map(), d)).ok).toBe(false);
    expect(d.request).not.toHaveBeenCalled();
  });

  it("does not upload twice when finishing failed and the person tries again", async () => {
    const d = deps();
    d.finalize.mockResolvedValueOnce({ ok: false, error: "Something went wrong. Try again." });
    const cache: SentUploads = new Map();
    const file = pdf();
    expect((await sendCardFile(CARD, file, cache, d)).ok).toBe(false);
    expect((await sendCardFile(CARD, file, cache, d)).ok).toBe(true);
    expect(d.request).toHaveBeenCalledTimes(1);
    expect(d.put).toHaveBeenCalledTimes(1);
    expect(d.finalize.mock.calls[1][0]).toEqual({ fileId: "f1" });
  });

  it("reuses the same upload slot when the file did not arrive", async () => {
    const d = deps();
    d.put.mockResolvedValueOnce(false);
    const cache: SentUploads = new Map();
    const file = pdf();
    expect(await sendCardFile(CARD, file, cache, d)).toEqual({ ok: false, error: "The file did not upload. Try again." });
    expect((await sendCardFile(CARD, file, cache, d)).ok).toBe(true);
    expect(d.request).toHaveBeenCalledTimes(1);
    expect(d.put).toHaveBeenCalledTimes(2);
  });

  it("starts afresh when the server dropped the upload or refused the file", async () => {
    for (const error of [STALE_CARD_UPLOAD, BAD_CARD_FILE]) {
      const d = deps();
      d.finalize.mockResolvedValueOnce({ ok: false, error });
      const cache: SentUploads = new Map();
      const file = pdf();
      await sendCardFile(CARD, file, cache, d);
      await sendCardFile(CARD, file, cache, d);
      expect(d.request).toHaveBeenCalledTimes(2);
    }
  });
});

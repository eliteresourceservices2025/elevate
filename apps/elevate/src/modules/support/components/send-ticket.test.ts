import { describe, expect, it, vi } from "vitest";
import { STALE_UPLOAD } from "../rules";
import { sendTicket, type SendDeps, type UploadCache } from "./send-ticket";

// What the browser does on "Send ticket". A screenshot waiting on the server counts against the person (six at most), so nothing is
// uploaded for a form the server would refuse, and a retry never uploads the same picture twice.

const picture = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
const good = { category: "device" as const, subject: "Headset has no sound", details: "The left side stopped working this morning.", workDate: "" };

function deps(create: SendDeps["create"] = async () => ({ ok: true, data: { id: "t1", ref: "HD-0001" } })) {
  let n = 0;
  return {
    requestUpload: vi.fn<SendDeps["requestUpload"]>(async () => {
      n += 1;
      return { ok: true, data: { id: `00000000-0000-4000-8000-00000000000${n}`, path: `p${n}`, token: "k" } };
    }),
    put: vi.fn<SendDeps["put"]>(async () => true),
    create: vi.fn<SendDeps["create"]>(create),
  };
}

describe("sending a ticket from the browser", () => {
  it("uploads nothing when the form itself would be refused", async () => {
    const d = deps();
    const result = await sendTicket({ ...good, details: "short" }, [picture("a.png")], new Map(), d);
    expect(result).toEqual({ ok: false, error: "Tell us a little more so we can help" });
    expect(d.requestUpload).not.toHaveBeenCalled();
    expect(d.create).not.toHaveBeenCalled();
  });

  it("reuses the uploaded screenshot when the server says no and the person tries again", async () => {
    const d = deps(async () => ({ ok: false, error: "That day is in the future." }));
    const cache: UploadCache = new Map();
    const files = [picture("a.png")];
    await sendTicket(good, files, cache, d);
    await sendTicket(good, files, cache, d);
    expect(d.requestUpload).toHaveBeenCalledTimes(1);
    expect(d.create).toHaveBeenCalledTimes(2);
    expect(d.create.mock.calls[1][0]).toEqual(d.create.mock.calls[0][0]);
  });

  it("keeps what did upload when a later picture fails", async () => {
    const d = deps();
    d.put.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const cache: UploadCache = new Map();
    const files = [picture("a.png"), picture("b.png")];
    expect(await sendTicket(good, files, cache, d)).toEqual({ ok: false, error: "A screenshot did not upload. Try again." });
    expect((await sendTicket(good, files, cache, d)).ok).toBe(true);
    expect(d.requestUpload).toHaveBeenCalledTimes(3);
  });

  it("uploads again when the server no longer accepts the earlier upload", async () => {
    const d = deps();
    d.create.mockResolvedValueOnce({ ok: false, error: STALE_UPLOAD });
    const cache: UploadCache = new Map();
    const files = [picture("a.png")];
    await sendTicket(good, files, cache, d);
    expect((await sendTicket(good, files, cache, d)).ok).toBe(true);
    expect(d.requestUpload).toHaveBeenCalledTimes(2);
  });
});

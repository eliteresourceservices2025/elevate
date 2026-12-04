"use client";

import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { useAsk } from "@/components/confirm-dialog";
import { DocumentViewer } from "@/components/document-viewer";
import { toast } from "@/components/feedback-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { MAX_FILE_BYTES, videoKindFromMime } from "@/modules/documents/files";
import { useRun } from "@/modules/recruiting/components/use-run";
import { MAX_POOL_VIDEO_BYTES, POOL_FILE_KIND_LABELS, type PoolFileKind } from "../constants";
import { archivePoolFile, cancelPoolFileUpload, finalizePoolFileUpload, requestPoolFileUpload } from "../file-actions";
import type { PoolFileRow } from "../queries";

// Resumes, portfolios and video resumes on an applicant's profile. Files go straight from the browser to storage (request, upload,
// finalize), so a 200 MB video never passes through a server request. Shown only through our own signed-in route.

const DOCUMENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

const fileUrl = (id: string, mode: "preview" | "download" | "play") => `/api/talent-pool/files/${id}?mode=${mode}`;

function size(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function mimeFor(kind: PoolFileKind, file: File): string {
  if (kind === "video") return file.type || (file.name.toLowerCase().endsWith(".webm") ? "video/webm" : "video/mp4");
  if (Object.values(DOCUMENT_TYPES).includes(file.type)) return file.type;
  return DOCUMENT_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "";
}

/** Request, upload straight to storage, finalize. A failed browser upload cancels the request. */
async function sendFile(applicantId: string, kind: PoolFileKind, file: File): Promise<void> {
  const mimeType = mimeFor(kind, file);
  if (kind === "video") {
    if (!videoKindFromMime(mimeType)) throw new Error("Add an MP4 or WebM video.");
    if (file.size > MAX_POOL_VIDEO_BYTES) throw new Error("A video can be up to 200 MB.");
  } else {
    if (!mimeType) throw new Error("Attach a PDF or Word document.");
    if (file.size > MAX_FILE_BYTES) throw new Error("A file can be up to 10 MB.");
  }
  const ticket = await requestPoolFileUpload({ applicantId, kind, fileName: file.name, mimeType, sizeBytes: file.size });
  if (!ticket.ok) throw new Error(ticket.error);
  const { error } = await createSupabaseBrowserClient().storage.from(ticket.data.bucket).uploadToSignedUrl(ticket.data.path, ticket.data.token, file, { contentType: ticket.data.contentType });
  if (error) {
    await cancelPoolFileUpload({ id: ticket.data.id });
    throw new Error("The file did not upload. Check your connection and try again.");
  }
  const done = await finalizePoolFileUpload({ id: ticket.data.id });
  if (!done.ok) throw new Error(done.error);
}

const UPLOAD_LABELS: Record<PoolFileKind, string> = { resume: "Upload resume", portfolio: "Upload portfolio", video: "Upload video resume" };
const EMPTY: Record<PoolFileKind, string> = { resume: "No resume yet.", portfolio: "No portfolio yet.", video: "No video resume yet." };
const ACCEPT: Record<PoolFileKind, string> = { resume: ".pdf,.docx", portfolio: ".pdf,.docx", video: "video/mp4,video/webm,.mp4,.webm" };

function UploadButton({ applicantId, kind }: { applicantId: string; kind: PoolFileKind }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { router } = useRun();
  async function onPick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      await sendFile(applicantId, kind, file);
      toast.success(`${POOL_FILE_KIND_LABELS[kind]} added`);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "We could not upload that. Please try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <input ref={input} type="file" accept={ACCEPT[kind]} className="sr-only" tabIndex={-1} aria-hidden aria-label={UPLOAD_LABELS[kind]} onChange={(e) => void onPick(e.target.files?.[0])} />
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
        <Upload aria-hidden />
        {busy ? "Uploading…" : UPLOAD_LABELS[kind]}
      </Button>
      {busy && kind === "video" ? (
        <span role="status" className="text-xs text-muted-foreground">
          Uploading… keep this page open.
        </span>
      ) : null}
    </span>
  );
}

function ArchiveFileButton({ id }: { id: string }) {
  const { run, pending } = useRun();
  const ask = useAsk();
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={async () => {
        if (!(await ask("Archive this file? It leaves the profile but is not deleted."))) return;
        run(() => archivePoolFile({ id }), "File archived");
      }}
    >
      Archive
    </Button>
  );
}

export type PoolFileView = PoolFileRow & { added: string };

function FileMeta({ f }: { f: PoolFileView }) {
  return (
    <p className="text-xs text-muted-foreground">
      {size(f.sizeBytes)}, added {f.added}
      {f.uploadedByName ? ` by ${f.uploadedByName}` : ""}
    </p>
  );
}

function KindGroup({ applicantId, kind, files, canManage }: { applicantId: string; kind: PoolFileKind; files: PoolFileView[]; canManage: boolean }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{POOL_FILE_KIND_LABELS[kind]}</h3>
        {canManage ? <UploadButton applicantId={applicantId} kind={kind} /> : null}
      </div>
      {files.length === 0 ? (
        <p className="text-sm text-muted-foreground">{EMPTY[kind]}</p>
      ) : (
        <ul className="space-y-3">
          {files.map((f) => (
            <li key={f.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium break-all">{f.fileName}</p>
                  <FileMeta f={f} />
                </div>
                {canManage ? <ArchiveFileButton id={f.id} /> : null}
              </div>
              {kind === "video" ? (
                <video controls preload="none" className="aspect-video w-full rounded-md bg-black" src={fileUrl(f.id, "play")} aria-label={`Video resume: ${f.fileName}`}>
                  Your browser cannot play this video. Download it instead.
                </video>
              ) : (
                <DocumentViewer src={fileUrl(f.id, "preview")} title={f.fileName}>
                  <a href={fileUrl(f.id, "download")} className={buttonVariants({ variant: "outline" })}>
                    <Download aria-hidden />
                    Download
                  </a>
                </DocumentViewer>
              )}
              {kind === "video" ? (
                <a href={fileUrl(f.id, "download")} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  <Download aria-hidden />
                  Download
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Files section of an applicant's profile: video resume first (clients look at it first), then resumes and portfolios. */
export function PoolFiles({ applicantId, files, canManage }: { applicantId: string; files: PoolFileView[]; canManage: boolean }) {
  return (
    <div className="space-y-5">
      {(["video", "resume", "portfolio"] as const).map((kind) => (
        <KindGroup key={kind} applicantId={applicantId} kind={kind} files={files.filter((f) => f.kind === kind)} canManage={canManage} />
      ))}
    </div>
  );
}

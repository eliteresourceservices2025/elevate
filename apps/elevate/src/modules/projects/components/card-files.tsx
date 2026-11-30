"use client";

import { useRef, useState, useTransition } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { toast } from "@/components/feedback-dialog";
import { Button } from "@/components/ui/button";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { ALLOWED_MIME_TYPES, ALLOWED_TYPES_TEXT, formatBytes } from "@/modules/documents/files";
import type { CardFile } from "../card-queries";
import { finalizeCardUpload, openCardFile, removeCardFile, requestCardUpload } from "../file-actions";
import { sendCardFile, type SentUploads } from "../send-file";
import { NO_PATIENT_DATA } from "./shared";
import { useRun } from "./use-run";

async function put(path: string, token: string, file: File) {
  const { error } = await createSupabaseBrowserClient().storage.from("project-files").uploadToSignedUrl(path, token, file, { contentType: file.type });
  return !error;
}

/** Files on a card, for board members. Opening one makes a short-lived link and is recorded. */
export function CardFiles({ cardId, files, canEdit }: { cardId: string; files: CardFile[]; canEdit: boolean }) {
  const { run, pending } = useRun();
  const confirm = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const cache = useRef<SentUploads>(new Map());
  const [picked, setPicked] = useState<File | null>(null);
  const [opening, startOpening] = useTransition();

  const open = (fileId: string) =>
    startOpening(async () => {
      const result = await openCardFile({ fileId });
      if (!result.ok) return void toast.error(result.error);
      window.location.assign(result.data.url);
    });

  return (
    <section aria-label="Files" className="space-y-2">
      <h3 className="font-semibold">Files</h3>
      {files.length === 0 ? <p className="text-sm text-muted-foreground">No files.</p> : null}
      <ul className="divide-y rounded-lg border empty:hidden">
        {files.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
            <span className="min-w-0">
              <button type="button" className="font-medium break-all text-primary underline-offset-4 hover:underline" disabled={opening} onClick={() => open(f.id)}>
                {f.name}
              </button>
              <span className="block text-xs text-muted-foreground">
                {formatBytes(f.size)} · {f.uploadedByName}
              </span>
            </span>
            {canEdit ? (
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Remove file ${f.name}`}
                disabled={pending}
                onClick={async () => {
                  if (await confirm({ title: "Remove this file?", description: "The file is deleted for good. This cannot be undone.", confirmLabel: "Remove file", destructive: true })) run(() => removeCardFile({ fileId: f.id }));
                }}
              >
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!picked) return;
            run(
              async () => {
                const result = await sendCardFile(cardId, picked, cache.current, { request: requestCardUpload, put, finalize: finalizeCardUpload });
                return result;
              },
              () => {
                setPicked(null);
                if (input.current) input.current.value = "";
              },
            );
          }}
        >
          <input ref={input} type="file" aria-label="Choose a file" className="max-w-full text-sm" accept={ALLOWED_MIME_TYPES.join(",")} onChange={(e) => setPicked(e.target.files?.[0] ?? null)} />
          <Button type="submit" variant="outline" disabled={pending || !picked}>
            {pending && picked ? "Adding..." : "Add file"}
          </Button>
          <p className="basis-full text-xs text-muted-foreground">
            {ALLOWED_TYPES_TEXT}, up to 10 MB. {NO_PATIENT_DATA}
          </p>
        </form>
      ) : null}
    </section>
  );
}

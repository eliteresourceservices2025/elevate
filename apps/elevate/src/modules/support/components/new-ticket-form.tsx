"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useFormDialog } from "@/components/form-dialog";
import { toast } from "@/components/feedback-dialog";
import { TextField } from "@/components/form-fields";
import { MarkdownField } from "@/components/markdown-field";
import { Button } from "@/components/ui/button";
import { useWarnWhenEdited } from "@/components/unsaved-changes";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils";
import { EvidenceField } from "@/modules/attendance/components/evidence-field";
import { CATEGORIES, CATEGORY_INFO, DETAILS_MAX, SUBJECT_MAX, needsScreenshot, needsWorkDate, type Category } from "../rules";
import { createTicket, requestTicketUpload } from "../ticket-actions";

async function upload(files: File[]): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }> {
  const ids: string[] = [];
  for (const f of files) {
    const ticket = await requestTicketUpload({ mime: f.type, size: f.size });
    if (!ticket.ok) return ticket;
    const { error } = await createSupabaseBrowserClient().storage.from("support-files").uploadToSignedUrl(ticket.data.path, ticket.data.token, f, { contentType: f.type });
    if (error) return { ok: false, error: "A screenshot did not upload. Try again." };
    ids.push(ticket.data.id);
  }
  return { ok: true, ids };
}

/** Files a ticket. `from` is the page the person came from, written into the description for them to keep or remove. */
export function NewTicketForm({ initialCategory, from }: { initialCategory: Category | null; from: string | null }) {
  const router = useRouter();
  const dialog = useFormDialog();
  const [pending, startTransition] = useTransition();
  const [category, setCategory] = useState<Category>(initialCategory ?? "hours");
  const [subject, setSubject] = useState("");
  const [details, setDetails] = useState(from ? `I was on ${from}.\n\n` : "");
  const [workDate, setWorkDate] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const { markSaved } = useWarnWhenEdited({ subject, details });
  const missingShot = needsScreenshot(category) && files.length === 0;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          try {
            const sent = await upload(files);
            if (!sent.ok) return void toast.error(sent.error);
            const result = await createTicket({ category, subject, details, workDate: needsWorkDate(category) ? workDate : "", fileIds: sent.ids });
            if (!result.ok) return void toast.error(result.error);
            markSaved();
            dialog?.markClean();
            toast.success(`Ticket ${result.data.ref} sent.`);
            router.push(`/support/${result.data.id}`);
          } catch {
            toast.error("No connection. Try again.");
          }
        });
      }}
    >
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">What do you need help with?</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {CATEGORIES.map((c) => (
            <label key={c} className={cn("flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-sm", c === category && "border-primary ring-1 ring-primary")}>
              <input type="radio" name="category" value={c} checked={c === category} onChange={() => setCategory(c)} className="mt-0.5 accent-primary" />
              <span>
                <span className="block font-medium">{CATEGORY_INFO[c].label}</span>
                <span className="block text-xs text-muted-foreground">{CATEGORY_INFO[c].hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {category === "hours" ? (
        <p className="rounded-lg bg-muted p-2.5 text-sm">
          Need your hours fixed?{" "}
          <Link href="/attendance" className="text-primary underline-offset-4 hover:underline">
            Request a time correction
          </Link>
          . A ticket never changes your hours.
        </p>
      ) : null}
      <TextField id="tk-subject" label="Short title" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={SUBJECT_MAX} required />
      <MarkdownField id="tk-details" label="What happened?" value={details} onChange={setDetails} rows={6} maxLength={DETAILS_MAX} required hint="Say what you tried and what you saw. Never include passwords, client names or patient information." />
      {needsWorkDate(category) ? <TextField id="tk-day" label="Day affected" type="date" value={workDate} onChange={(e) => setWorkDate(e.target.value)} required hint="The day of your shift, up to 31 days back." /> : null}
      <EvidenceField id="tk-shot" label="Screenshot of the problem" required={needsScreenshot(category)} onFiles={setFiles} note="Only you and the people handling this ticket can open it, and it is deleted 90 days after the ticket closes." />
      <Button type="submit" disabled={pending || missingShot}>
        {pending ? "Sending..." : "Send ticket"}
      </Button>
    </form>
  );
}

"use client";

import { useState } from "react";
import { Download, Mail, MapPin, Phone } from "lucide-react";
import { toast } from "@/components/feedback-dialog";
import { TextField } from "@/components/form-fields";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { SHARE_DECISION_LABELS, SHARE_NOTE_MAX, type ShareDecision } from "../constants";
import type { PublicPerson } from "../share-public";

// The client's page (no account): the applicants on the left, the open one on the right (stacked on a phone). Which one is open and
// what the client typed live in page memory only: nothing is written to cookies or browser storage.

export function SharedView({ token, people }: { token: string; people: PublicPerson[] }) {
  const [openId, setOpenId] = useState(people[0]?.id ?? "");
  const [answers, setAnswers] = useState<Record<string, ShareDecision | null>>(() => Object.fromEntries(people.map((p) => [p.id, p.answer])));
  const person = people.find((p) => p.id === openId) ?? people[0];
  const base = `/api/shared/${token}`;

  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
      <nav aria-label="Applicants" className="space-y-2">
        <ul className="space-y-2">
          {people.map((p) => {
            const answer = answers[p.id];
            return (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(p.id)}
                  aria-current={p.id === person.id ? "true" : undefined}
                  className={cn("w-full rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted", p.id === person.id && "border-primary ring-1 ring-primary")}
                >
                  <span className="block font-medium">{p.fullName}</span>
                  {p.positions ? <span className="block text-xs text-muted-foreground">{p.positions}</span> : null}
                  {answer ? <span className={cn("mt-1 block text-xs font-medium", answer === "interview" ? "text-success" : "text-muted-foreground")}>{SHARE_DECISION_LABELS[answer]}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <article aria-labelledby="shared-person-name" className="min-w-0 space-y-5 rounded-xl border bg-card p-4 sm:p-6">
        <header className="space-y-2">
          <h2 id="shared-person-name" className="font-heading text-xl font-semibold">
            {person.fullName}
          </h2>
          {person.positions ? <p className="text-sm text-muted-foreground">{person.positions}</p> : null}
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {person.location ? (
              <li className="flex items-center gap-1.5">
                <MapPin aria-hidden className="size-4 text-muted-foreground" /> {person.location}
              </li>
            ) : null}
            {person.email ? (
              <li className="flex items-center gap-1.5">
                <Mail aria-hidden className="size-4 text-muted-foreground" />
                <a href={`mailto:${person.email}`} className="text-primary underline-offset-4 hover:underline">
                  {person.email}
                </a>
              </li>
            ) : null}
            {person.phone ? (
              <li className="flex items-center gap-1.5">
                <Phone aria-hidden className="size-4 text-muted-foreground" /> {person.phone}
              </li>
            ) : null}
            {person.bsnRn ? (
              <li>
                <Badge variant="secondary">BSN / RN</Badge>
              </li>
            ) : null}
          </ul>
        </header>

        <section aria-label="Video resume" className="space-y-2">
          <h3 className="font-heading text-base font-semibold">Video resume</h3>
          {person.videoId ? (
            <video key={person.videoId} controls preload="none" className="aspect-video w-full rounded-lg bg-black" src={`${base}/video/${person.videoId}`} />
          ) : (
            <p className="text-sm text-muted-foreground">No video resume.</p>
          )}
        </section>

        <section aria-label="Resume" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-heading text-base font-semibold">Resume</h3>
            {person.resume ? (
              <a href={`${base}/resume/${person.resume.id}?mode=download`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                <Download aria-hidden /> Download
              </a>
            ) : null}
          </div>
          {person.resume ? (
            <iframe key={person.resume.id} title={`Resume of ${person.fullName}`} src={`${base}/resume/${person.resume.id}`} className="h-[70vh] w-full rounded-lg border bg-white" />
          ) : (
            <p className="text-sm text-muted-foreground">No resume.</p>
          )}
        </section>

        <AnswerForm key={person.id} base={base} person={person} answer={answers[person.id] ?? null} onAnswered={(d) => setAnswers((a) => ({ ...a, [person.id]: d }))} />
      </article>
    </div>
  );
}

function AnswerForm({ base, person, answer, onAnswered }: { base: string; person: PublicPerson; answer: ShareDecision | null; onAnswered: (d: ShareDecision) => void }) {
  const [note, setNote] = useState("");
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);

  async function send(decision: ShareDecision) {
    setPending(true);
    try {
      const res = await fetch(`${base}/respond`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ applicantId: person.id, decision, note, name }), credentials: "omit", referrerPolicy: "no-referrer" });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!body?.ok) return void toast.error(body?.error ?? "Something went wrong. Please try again.");
      onAnswered(decision);
      setNote("");
      toast.success(decision === "interview" ? "Thank you. We will set up the interview." : "Thank you for letting us know.");
    } catch {
      toast.error("No connection. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby={`answer-${person.id}`} className="space-y-3 rounded-lg border bg-muted/40 p-4">
      <h3 id={`answer-${person.id}`} className="font-heading text-base font-semibold">
        Your answer
      </h3>
      {answer ? <p className="text-sm">You answered: {SHARE_DECISION_LABELS[answer]}. You can change it below.</p> : null}
      <div className="space-y-1.5">
        <Label htmlFor={`answer-note-${person.id}`}>Note (optional)</Label>
        <Textarea id={`answer-note-${person.id}`} maxLength={SHARE_NOTE_MAX} rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Good availability for our morning shift" />
      </div>
      <TextField id={`answer-name-${person.id}`} label="Your name (optional)" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending} onClick={() => void send("interview")}>
          Interview this person
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={() => void send("not_fit")}>
          Not a fit
        </Button>
      </div>
    </section>
  );
}

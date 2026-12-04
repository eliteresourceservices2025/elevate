"use client";

import { useState } from "react";
import { useFormDialog } from "@/components/form-dialog";
import { SelectField, TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { useRun } from "@/modules/recruiting/components/use-run";
import { logFollowUp, scheduleEvent, setEventOutcome, updateEvent } from "../interview-actions";
import {
  FOLLOW_UP_ABOUT,
  FOLLOW_UP_ABOUT_LABELS,
  FOLLOW_UP_CHANNELS,
  FOLLOW_UP_CHANNEL_LABELS,
  MAX_EVENT_MINUTES,
  MIN_EVENT_MINUTES,
  POOL_EVENT_KINDS,
  POOL_EVENT_KIND_LABELS,
  POOL_OUTCOME_LABELS,
  SCHEDULED_EVENT_KINDS,
  isOpenOutcome,
  outcomesFor,
  type FollowUpAbout,
  type FollowUpChannel,
  type PoolEventKind,
  type PoolOutcome,
} from "../constants";

type Choice = { id: string; name: string };

/**
 * Schedule an interview (system checks are no longer scheduled: HR marks PASSED_CHECKS_LABEL), or (with `initial`) change one that is still open. The time is typed in the viewer's own zone,
 * named under the field, and turned into an instant on the server.
 */
export function EventForm({
  applicantId,
  interviewers,
  clients,
  zoneLabel,
  initial,
}: {
  applicantId: string;
  interviewers: Choice[];
  clients: Choice[];
  zoneLabel: string;
  initial?: { id: string; kind: PoolEventKind; startsAt: string; minutes: number; interviewerUserId: string | null; clientId: string | null; location: string | null };
}) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [kind, setKind] = useState<PoolEventKind>(initial?.kind ?? "initial_interview");
  const [startsAt, setStartsAt] = useState(initial?.startsAt ?? "");
  const [minutes, setMinutes] = useState(String(initial?.minutes ?? 30));
  const [interviewerUserId, setInterviewer] = useState(initial?.interviewerUserId ?? "");
  const [clientId, setClient] = useState(initial?.clientId ?? "");
  const [location, setLocation] = useState(initial?.location ?? "");
  const prefix = initial ? `event-${initial.id}` : "event-new";
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const input = { applicantId, kind, startsAt, minutes: Number(minutes), interviewerUserId, clientId: kind === "client_interview" ? clientId : "", location };
        if (initial) run(() => updateEvent({ ...input, id: initial.id }), "Saved", () => void dialog?.close(true));
        else run(() => scheduleEvent(input), `${POOL_EVENT_KIND_LABELS[kind]} scheduled`, () => void dialog?.close(true));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField id={`${prefix}-kind`} label="What it is" value={kind} disabled={Boolean(initial)} onChange={(e) => setKind(e.target.value as PoolEventKind)}>
          {(initial ? POOL_EVENT_KINDS : SCHEDULED_EVENT_KINDS).map((k) => (
            <option key={k} value={k}>
              {POOL_EVENT_KIND_LABELS[k]}
            </option>
          ))}
        </SelectField>
        <TextField id={`${prefix}-minutes`} label="Length (minutes)" type="number" required min={MIN_EVENT_MINUTES} max={MAX_EVENT_MINUTES} step={5} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        <TextField id={`${prefix}-starts`} label="Date and time" type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} hint={`Your time zone: ${zoneLabel}`} />
        <SelectField id={`${prefix}-interviewer`} label="Interviewer (optional)" value={interviewerUserId} onChange={(e) => setInterviewer(e.target.value)}>
          <option value="">No one yet</option>
          {interviewers.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </SelectField>
        {kind === "client_interview" ? (
          <SelectField id={`${prefix}-client`} label="Client (optional)" value={clientId} onChange={(e) => setClient(e.target.value)}>
            <option value="">Not set</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
        ) : null}
        <TextField id={`${prefix}-location`} label="Meeting link or place (optional)" maxLength={300} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="https://meet.google.com/..." />
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {initial ? "Save changes" : "Schedule"}
        </Button>
      </div>
    </form>
  );
}

/** What happened: confirmed, no show, passed, a system check result... An optional remark goes into the history. */
export function OutcomeForm({ eventId, kind, current }: { eventId: string; kind: PoolEventKind; current: PoolOutcome }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  // A finished one can be corrected to another result, never reopened (the server refuses it too).
  const choices = outcomesFor(kind).filter((o) => o !== current && (isOpenOutcome(current) || !isOpenOutcome(o)));
  const [outcome, setOutcome] = useState<PoolOutcome>(choices.find((o) => o !== "scheduled") ?? choices[0]);
  const [remark, setRemark] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => setEventOutcome({ eventId, outcome, remark }), `Marked ${POOL_OUTCOME_LABELS[outcome].toLowerCase()}`, () => void dialog?.close(true));
      }}
    >
      <SelectField id={`outcome-${eventId}`} label="Outcome" value={outcome} onChange={(e) => setOutcome(e.target.value as PoolOutcome)}>
        {choices.map((o) => (
          <option key={o} value={o}>
            {POOL_OUTCOME_LABELS[o]}
          </option>
        ))}
      </SelectField>
      <TextField id={`outcome-remark-${eventId}`} label="Remark (optional)" maxLength={500} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder={kind === "system_check" ? "Internet speed 25 Mbps" : "Moved to Friday"} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          Save outcome
        </Button>
      </div>
    </form>
  );
}

/** A follow-up HR sent. The day defaults to today; an earlier day can be picked. */
export function FollowUpForm({ applicantId, today }: { applicantId: string; today: string }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [about, setAbout] = useState<FollowUpAbout>("vr");
  const [channel, setChannel] = useState<FollowUpChannel>("email");
  const [on, setOn] = useState(today);
  const [note, setNote] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        // Today means "now", so the list keeps the real order of today's follow-ups.
        run(() => logFollowUp({ applicantId, about, channel, on: on === today ? "" : on, note }), "Follow-up logged", () => void dialog?.close(true));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField id="follow-up-about" label="About" value={about} onChange={(e) => setAbout(e.target.value as FollowUpAbout)}>
          {FOLLOW_UP_ABOUT.map((a) => (
            <option key={a} value={a}>
              {FOLLOW_UP_ABOUT_LABELS[a]}
            </option>
          ))}
        </SelectField>
        <SelectField id="follow-up-channel" label="How" value={channel} onChange={(e) => setChannel(e.target.value as FollowUpChannel)}>
          {FOLLOW_UP_CHANNELS.map((c) => (
            <option key={c} value={c}>
              {FOLLOW_UP_CHANNEL_LABELS[c]}
            </option>
          ))}
        </SelectField>
        <TextField id="follow-up-on" label="Day" type="date" required max={today} value={on} onChange={(e) => setOn(e.target.value)} />
      </div>
      <TextField id="follow-up-note" label="Note (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Sent the upload link again" />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          Log follow-up
        </Button>
      </div>
    </form>
  );
}

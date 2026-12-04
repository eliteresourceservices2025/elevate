import { FormDialog } from "@/components/form-dialog";
import { formatDual, formatInZone } from "@/lib/time";
import { FOLLOW_UP_ABOUT_LABELS, FOLLOW_UP_CHANNEL_LABELS, POOL_EVENT_KIND_LABELS, POOL_OUTCOME_LABELS, isOpenOutcome } from "../constants";
import type { FollowUpRow, PoolEventRow } from "../interview-queries";
import { EventForm, OutcomeForm } from "./interview-forms";
import { OutcomeBadge } from "./status-badge";

type Choice = { id: string; name: string };

/** A meeting link is a link only when it is https; anything else (a place, a phone number) stays text. */
export function Place({ value }: { value: string | null }) {
  if (!value) return null;
  if (/^https:\/\/\S+$/i.test(value))
    return (
      <a href={value} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-2 hover:underline">
        {value}
      </a>
    );
  return <span className="break-words">{value}</span>;
}

/** When: the viewer's zone first, Manila alongside (CLAUDE.md rule 8). */
export function When({ at, zone, minutes }: { at: Date; zone: string; minutes: number }) {
  const t = formatDual(at, { zone, pattern: "EEE MMM d, h:mm a" });
  return (
    <span>
      {t.primary}
      <span className="text-muted-foreground">
        {" "}
        · {t.secondary} Manila · {minutes} min
      </span>
    </span>
  );
}

export function EventList({ applicantId, events, zone, canEdit, interviewers, clients }: { applicantId: string; events: PoolEventRow[]; zone: string; canEdit: boolean; interviewers: Choice[]; clients: Choice[] }) {
  if (events.length === 0) return <p className="text-sm text-muted-foreground">No interviews or system checks yet.</p>;
  return (
    <ul className="divide-y">
      {events.map((e) => (
        <li key={e.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              {POOL_EVENT_KIND_LABELS[e.kind]}
              <OutcomeBadge outcome={e.outcome} />
            </p>
            {canEdit ? (
              <div className="flex flex-wrap gap-2">
                <FormDialog label="Record outcome" triggerSize="sm" variant="outline" title="Record outcome" description={`${POOL_EVENT_KIND_LABELS[e.kind]}, now ${POOL_OUTCOME_LABELS[e.outcome].toLowerCase()}.`}>
                  <OutcomeForm eventId={e.id} kind={e.kind} current={e.outcome} />
                </FormDialog>
                {isOpenOutcome(e.outcome) ? (
                  <FormDialog label="Change" triggerSize="sm" variant="outline" title={`Change the ${POOL_EVENT_KIND_LABELS[e.kind].toLowerCase()}`} size="lg">
                    <EventForm
                      applicantId={applicantId}
                      interviewers={interviewers}
                      clients={clients}
                      zoneLabel={zone}
                      initial={{ id: e.id, kind: e.kind, startsAt: formatInZone(e.startsAt, zone, "yyyy-MM-dd'T'HH:mm"), minutes: e.minutes, interviewerUserId: e.interviewerUserId, clientId: e.clientId, location: e.location }}
                    />
                  </FormDialog>
                ) : null}
              </div>
            ) : null}
          </div>
          <p className="text-sm">
            <When at={e.startsAt} zone={zone} minutes={e.minutes} />
          </p>
          <p className="text-sm text-muted-foreground">
            {[e.interviewerName ? `With ${e.interviewerName}` : null, e.clientName ? `Client: ${e.clientName}` : null].filter(Boolean).join(" · ")}
            {e.location ? (
              <>
                {e.interviewerName || e.clientName ? " · " : ""}
                <Place value={e.location} />
              </>
            ) : null}
          </p>
          {e.remarks ? <p className="text-sm whitespace-pre-line">{e.remarks}</p> : null}
          {e.history.length ? (
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">History ({e.history.length})</summary>
              <ol className="mt-1 space-y-1 pl-3">
                {e.history.map((h) => (
                  <li key={h.id}>
                    {h.fromOutcome ? `${POOL_OUTCOME_LABELS[h.fromOutcome]} to ` : ""}
                    {POOL_OUTCOME_LABELS[h.toOutcome]}, {formatInZone(h.at, zone, "MMM d, yyyy h:mm a")}
                    {h.byName ? ` by ${h.byName}` : ""}
                    {h.remark ? `: ${h.remark}` : ""}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function FollowUpList({ followUps, zone }: { followUps: FollowUpRow[]; zone: string }) {
  if (followUps.length === 0) return <p className="text-sm text-muted-foreground">No follow-ups yet.</p>;
  return (
    <ul className="space-y-2">
      {followUps.map((f) => (
        <li key={f.id} className="text-sm">
          <p>
            <span className="font-medium">{FOLLOW_UP_ABOUT_LABELS[f.about]}</span>
            <span className="text-muted-foreground">
              {" "}
              · {FOLLOW_UP_CHANNEL_LABELS[f.channel]} · {formatInZone(f.at, zone, "MMM d, yyyy")}
              {f.byName ? ` · ${f.byName}` : ""}
            </span>
          </p>
          {f.note ? <p className="whitespace-pre-line">{f.note}</p> : null}
        </li>
      ))}
    </ul>
  );
}

import { Badge } from "@/components/ui/badge";
import { initialsOf } from "@/lib/initials";
import { cn } from "@/lib/utils";
import { PRIORITY_LABELS, type LabelTone, type MemberRole, type Priority } from "../rules";

// Small pieces every board screen uses. No state, so server and client components can both render them.

export const NO_PATIENT_DATA = "Never include client or patient information.";
export const ROLE_NAMES: Record<MemberRole, string> = { owner: "Owner", editor: "Editor", viewer: "Viewer" };
export const TONE_NAMES: Record<LabelTone, string> = { neutral: "Grey", success: "Green", warning: "Amber", info: "Blue", destructive: "Red" };

const TONE_VARIANT = { neutral: "outline", success: "success", warning: "warning", info: "info", destructive: "destructive" } as const;

export function LabelChip({ name, tone }: { name: string; tone: LabelTone }) {
  // eslint-disable-next-line security/detect-object-injection -- `tone` is a typed key
  return <Badge variant={TONE_VARIANT[tone]}>{name}</Badge>;
}

/** Normal priority says nothing, so the others stand out. */
export function PriorityChip({ priority, always = false }: { priority: Priority; always?: boolean }) {
  if (priority === "normal" && !always) return null;
  const variant = priority === "urgent" ? "destructive" : priority === "high" ? "warning" : "outline";
  // eslint-disable-next-line security/detect-object-injection -- `priority` is a typed key
  return <Badge variant={variant}>{PRIORITY_LABELS[priority]}</Badge>;
}

/** People as initials, with their names for screen readers and as a tooltip. */
export function Initials({ people, max = 4, className }: { people: { userId: string; name: string }[]; max?: number; className?: string }) {
  if (people.length === 0) return null;
  const rest = people.length - max;
  return (
    <ul className={cn("flex -space-x-1.5", className)} aria-label={people.map((p) => p.name).join(", ")}>
      {people.slice(0, max).map((p) => (
        <li key={p.userId} title={p.name} className="flex size-6 items-center justify-center rounded-full border bg-secondary text-[0.65rem] font-semibold text-secondary-foreground">
          <span aria-hidden>{initialsOf(p.name, "")}</span>
        </li>
      ))}
      {rest > 0 ? <li className="flex size-6 items-center justify-center rounded-full border bg-muted text-[0.65rem] font-semibold text-muted-foreground">+{rest}</li> : null}
    </ul>
  );
}

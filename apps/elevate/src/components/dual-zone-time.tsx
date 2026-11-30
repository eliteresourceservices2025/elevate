import { dualZoneLabel } from "@/lib/time";
import { cn } from "@/lib/utils";

/** A server timestamp shown in Arizona and Manila to everyone. `compact` is for lists; the full text stays in the tooltip. */
export function DualZoneTime({ at, variant = "full", className }: { at: string; variant?: "full" | "compact"; className?: string }) {
  const label = dualZoneLabel(at);
  return (
    <time dateTime={at} title={label.full} className={cn(className)}>
      {variant === "compact" ? label.compact : label.full}
    </time>
  );
}

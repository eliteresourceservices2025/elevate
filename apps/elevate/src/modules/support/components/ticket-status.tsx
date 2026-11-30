import { StatusChip, type StatusTone } from "@/components/status-chip";
import { PRIORITY_LABELS, STATUS_LABELS, type Priority, type Status } from "../rules";

const STATUS_TONE: Record<Status, StatusTone> = { new: "info", open: "info", waiting_on_requester: "warning", resolved: "success", closed: "neutral" };
const PRIORITY_TONE: Record<Priority, StatusTone> = { low: "neutral", normal: "neutral", high: "warning", urgent: "danger" };

/** The status in words. To the person who filed the ticket, "waiting on requester" reads "Waiting on you". */
export const statusText = (status: Status, forRequester: boolean) => (status === "waiting_on_requester" && forRequester ? "Waiting on you" : STATUS_LABELS[status]);

export function TicketStatus({ status, forRequester = false }: { status: Status; forRequester?: boolean }) {
  return <StatusChip tone={STATUS_TONE[status]}>{statusText(status, forRequester)}</StatusChip>;
}

export function TicketPriority({ priority }: { priority: Priority }) {
  return <StatusChip tone={PRIORITY_TONE[priority]}>{PRIORITY_LABELS[priority]}</StatusChip>;
}

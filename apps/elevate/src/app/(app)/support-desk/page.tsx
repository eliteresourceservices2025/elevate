import type { Metadata } from "next";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { PagerLinks } from "@/components/pager";
import { TabNav } from "@/components/tab-nav";
import { SelectField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { orNotFound } from "@/lib/or-not-found";
import { parsePaging } from "@/lib/pagination";
import { DeskTable } from "@/modules/support/components/desk-table";
import { CATEGORIES, CATEGORY_INFO, PRIORITIES, PRIORITY_LABELS, STATUSES, STATUS_LABELS } from "@/modules/support/rules";
import { listDesk } from "@/modules/support/ticket-queries";

export const metadata: Metadata = { title: "Support desk" };

const VIEWS = [
  { key: "open", label: "All open" },
  { key: "mine", label: "Mine" },
  { key: "unassigned", label: "Unassigned" },
] as const;

export default async function SupportDeskPage({ searchParams }: PageProps<"/support-desk">) {
  const params = await searchParams;
  const view = VIEWS.find((v) => v.key === params.view)?.key ?? "open";
  const category = CATEGORIES.find((c) => c === params.category);
  const priority = PRIORITIES.find((p) => p === params.priority);
  const status = STATUSES.find((s) => s === params.status);
  const desk = await orNotFound(listDesk({ view, category, priority, status, ...parsePaging(params) }));
  const query = { view: view === "open" ? undefined : view, category, priority, status };

  return (
    <PageContainer width="full">
      <PageHeader title="Support desk" description="Tickets you can answer. Overdue ones come first." />
      <TabNav label="Ticket views" current={view} items={VIEWS.map((v) => ({ key: v.key, label: v.label, href: v.key === "open" ? "/support-desk" : `/support-desk?view=${v.key}` }))} />
      <form method="get" action="/support-desk" className="flex flex-wrap items-end gap-3" aria-label="Filter tickets">
        {view === "open" ? null : <input type="hidden" name="view" value={view} />}
        <SelectField id="f-category" name="category" label="Category" defaultValue={category ?? ""}>
          <option value="">Any</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_INFO[c].label}
            </option>
          ))}
        </SelectField>
        <SelectField id="f-priority" name="priority" label="Priority" defaultValue={priority ?? ""}>
          <option value="">Any</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {PRIORITY_LABELS[p]}
            </option>
          ))}
        </SelectField>
        <SelectField id="f-status" name="status" label="Status" defaultValue={status ?? ""}>
          <option value="">Open</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </SelectField>
        <Button type="submit" variant="outline">
          Apply filters
        </Button>
      </form>
      <section aria-label="Tickets" className="space-y-3">
        <DeskTable rows={desk.rows} now={new Date()} />
        {desk.rows.length > 0 ? <PagerLinks info={desk.info} basePath="/support-desk" query={query} label="tickets" /> : null}
      </section>
    </PageContainer>
  );
}

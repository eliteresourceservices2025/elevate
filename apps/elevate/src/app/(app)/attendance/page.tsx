import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { TabNav } from "@/components/tab-nav";
import { can, scopeFor } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { orNotFound } from "@/lib/or-not-found";
import { listRecordsToClaim } from "@/modules/people/duplicates-queries";
import { MyTimeOverview } from "@/modules/attendance/components/my-time";
import { MyDayCard } from "@/modules/activity/components/my-day";
import { AutoRefresh } from "@/modules/attendance/components/auto-refresh";
import { CorrectionForm, CorrectionList, FileForOthersForm, PreferencesForm, RulesForm, SetupProfileForm } from "@/modules/attendance/components/attendance-forms";
import { BulkCorrectionsPanel } from "@/modules/attendance/components/bulk-corrections-panel";
import { FormDialog } from "@/components/form-dialog";
import { HealthPanel } from "@/modules/health/components/health-panel";
import { getSystemHealth } from "@/modules/health/queries";
import { ExportPanel } from "@/modules/attendance/components/hours-panels";
import { getHoursSettings } from "@/modules/attendance/hours-queries";
import { getMyTime, listClockRules, listCorrectionBatches, listCorrectionQueue, listFilablePeople } from "@/modules/attendance/queries";

export const metadata: Metadata = { title: "Attendance" };

const ALL_TABS = [
  { key: "mine", label: "My time" },
  { key: "corrections", label: "Corrections" },
  { key: "export", label: "Hours export" },
  { key: "rules", label: "Rules" },
  { key: "health", label: "Health" },
] as const;

// Old addresses (bookmarks, notifications sent before these became their own pages) go to the page that now holds the content.
const MOVED: Record<string, string> = { team: "/team-attendance", extra: "/extra-hours", review: "/hours-review", jibble: "/clock-sources", issues: "/support" };

export default async function AttendancePage({ searchParams }: PageProps<"/attendance">) {
  const user = await requireUser();
  const params = await searchParams;
  const moved = typeof params.tab === "string" ? MOVED[params.tab] : undefined;
  if (moved) redirect(typeof params.rweek === "string" && params.tab === "review" ? `${moved}?rweek=${encodeURIComponent(params.rweek)}` : moved);
  const allowed = new Set<string>(["mine"]);
  const approve = scopeFor(user, "attendance.approve_correction");
  if (approve === "all" || approve === "team") allowed.add("corrections");
  if (scopeFor(user, "attendance.manage_rules")) allowed.add("rules");
  if (scopeFor(user, "hours.export")) allowed.add("export");
  if (scopeFor(user, "health.view")) allowed.add("health");
  const tabs = ALL_TABS.filter((t) => allowed.has(t.key));
  const tab = tabs.find((t) => t.key === params.tab)?.key ?? "mine";

  const mine = tab === "mine" ? await orNotFound(getMyTime(typeof params.week === "string" ? params.week : undefined)) : null;
  const queue = tab === "corrections" ? await orNotFound(listCorrectionQueue()) : null;
  const filable = tab === "corrections" && ["all", "team"].includes(String(scopeFor(user, "attendance.file_for_others"))) ? await orNotFound(listFilablePeople()) : null;
  const hoursSettings = tab === "export" ? await orNotFound(getHoursSettings()) : null;
  const health = tab === "health" ? await orNotFound(getSystemHealth()) : null;
  const batches = tab === "corrections" && approve === "all" ? await orNotFound(listCorrectionBatches()) : null;
  const rules = tab === "rules" ? await orNotFound(listClockRules()) : null;

  return (
    <PageContainer>
      <PageHeader
        title="Attendance"
        description="The time clock is in the header. ELEVATE is the only source of your hours."
        actions={
          <>
            {mine ? <>
              <FormDialog label="Ask for a correction" title="Ask for a time correction" variant="outline" size="lg">
                <CorrectionForm zone={mine.zone} />
              </FormDialog>
              <FormDialog label="Clock settings" title="Your clock settings" variant="outline">
                <PreferencesForm shareLocation={mine.prefs.shareLocation} timeZone={mine.prefs.timeZone} monitoringPublished={mine.monitoringPublished} />
              </FormDialog>
            </> : null}
            <Button variant="outline" nativeButton={false} render={<Link href="/support?category=hours" />}>
              Report a problem
            </Button>
          </>
        }
      />

      <TabNav label="Attendance sections" items={tabs.map((t) => ({ key: t.key, label: t.label, href: `/attendance?tab=${t.key}` }))} current={tab} />

      {tab === "mine" ? (
        mine ? (
          <div className="space-y-6">
            {mine.days.some((d) => d.open) ? <AutoRefresh seconds={30} /> : null}
            <MyTimeOverview mine={mine} />
            <MyDayCard date={typeof params.day === "string" ? params.day : undefined} />

            <div className="grid items-start gap-6">
              <section aria-label="My corrections" className="space-y-3">
                <h2 className="text-lg font-semibold">My corrections</h2>
                <CorrectionList items={mine.corrections} zone={mine.zone} mode="mine" empty="You have not asked for any corrections." />
              </section>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-muted-foreground">Your account is not linked to a people record yet, and the time clock needs one.</p>
            {can(user, "people.create") ? <SetupProfileForm records={await orNotFound(listRecordsToClaim())} /> : <p className="text-sm">Ask HR to add you in People with your sign-in email, and the clock will appear.</p>}
          </div>
        )
      ) : null}

      {queue ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{queue.scope === "team" ? "Corrections from people on your team." : "Every pending correction. HR decides when nobody above the person can."}</p>
          {filable ? <FileForOthersForm people={filable} zone="America/Phoenix" /> : null}
          {batches ? <BulkCorrectionsPanel batches={batches} /> : null}
          <CorrectionList items={queue.items} zone="America/Phoenix" mode="queue" empty="No corrections are waiting." />
        </div>
      ) : null}

      {hoursSettings ? <ExportPanel settings={hoursSettings} /> : null}

      {health ? <HealthPanel health={health} /> : null}

      {rules ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Rules apply per team. A team with no rules has no IP restriction and the default idle prompt. Selfies and location need the monitoring policy to be published{rules.monitoringPublished ? " (it is)" : " (it is not yet)"}.
          </p>
          {rules.rows.length === 0 ? <p className="text-muted-foreground">There are no teams yet.</p> : null}
          {rules.rows.map((r) => (
            <RulesForm key={r.teamId} row={r} monitoringPublished={rules.monitoringPublished} />
          ))}
        </div>
      ) : null}
    </PageContainer>
  );
}

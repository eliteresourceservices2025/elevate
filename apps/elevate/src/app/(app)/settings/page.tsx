import type { Metadata } from "next";
import Link from "next/link";
import { Bell, Camera, Compass, Gauge, FileText, FileUp, Headset, History, LifeBuoy, ListChecks, Mail, PenLine, Phone, ShieldCheck, SquareKanban, Wallet } from "lucide-react";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { PageHeader } from "@/components/page-header";
import { PageContainer } from "@/components/page-container";

export const metadata: Metadata = { title: "Settings" };

const SECTIONS = [
  {
    href: "/settings?tour=1",
    action: null,
    icon: Compass,
    title: "Quick tour",
    description: "A one-minute walk through the menu, the time clock and the header. Replay it any time.",
  },
  {
    href: "/support",
    action: null,
    icon: LifeBuoy,
    title: "Support",
    description: "Send a ticket about signing in, your hours, your device or anything not working.",
  },
  {
    href: "/settings/support",
    action: "support.manage_settings",
    icon: Headset,
    title: "Support desk",
    description: "First reply targets, and who works the desk.",
  },
  {
    href: "/settings/board-templates",
    action: "projects.manage_templates",
    icon: SquareKanban,
    title: "Board templates",
    description: "Ready-made boards for work that repeats.",
  },
  {
    href: "/settings/notifications",
    action: null,
    icon: Bell,
    title: "Email notifications",
    description: "Choose which emails ELEVATE sends you, such as the weekday summary.",
  },
  {
    href: "/settings/roles",
    action: "settings.manage_roles",
    icon: ShieldCheck,
    title: "Roles and access",
    description: "Assign roles, name Safe Voice handlers, reset an authenticator.",
  },
  {
    href: "/settings/payroll-access",
    action: "settings.set_payroll_access",
    icon: Wallet,
    title: "Payroll access",
    description: "Choose who can prepare, approve or view payroll. No role grants it.",
  },
  {
    href: "/settings/payroll-signatory",
    action: "settings.set_payroll_signatory",
    icon: PenLine,
    title: "Payment statement signatory",
    description: "The name, title and signature of the Human Resources Director on every contractor payment statement.",
  },
  {
    href: "/settings/calls",
    action: "calls.settings",
    icon: Phone,
    title: "Calls",
    description: "See how much call media you use against the free allowance and set the warning level.",
  },
  {
    href: "/settings/usage",
    action: "usage.view",
    icon: Gauge,
    title: "Service usage",
    description: "Monthly use of each outside service's free plan (email, jobs, Redis, database and more), and which are near their limit.",
  },
  {
    href: "/settings/tracker",
    action: "activity.manage",
    icon: Camera,
    title: "ELEVATE Tracker",
    description: "Idle and offline thresholds, and which apps count as work.",
  },
  {
    href: "/settings/invitations",
    action: "invitations.create",
    icon: Mail,
    title: "Invitations",
    description: "Invite people to create an ELEVATE account.",
  },
  {
    href: "/announcements?tab=policies",
    action: "settings.manage_policies",
    icon: FileText,
    title: "Policies",
    description: "Write and publish policies, including the privacy notice and the monitoring policy.",
  },
  {
    href: "/settings/import",
    action: "imports.manage",
    icon: FileUp,
    title: "Import from TalentHR",
    description: "Move people from a TalentHR export: preview, commit and reconcile.",
  },
  {
    href: "/settings/import-schedules",
    action: "scheduleimport.manage",
    icon: FileUp,
    title: "Import schedules and clients",
    description: "Read the attendance sheet and compare who works for which client and shift with ELEVATE (preview).",
  },
  {
    href: "/settings/go-live",
    action: "imports.manage",
    icon: ListChecks,
    title: "Go-live checklist",
    description: "What to check before everyone moves over from TalentHR.",
  },
  {
    href: "/settings/people-retention",
    action: "people.manage_retention",
    icon: History,
    title: "People records retention",
    description: "How long records are kept after the engagement ends, the HR-only archive and anonymizing. Off until you switch it on.",
  },
  {
    href: "/settings/audit-log",
    action: "settings.view_audit",
    icon: History,
    title: "Audit log",
    description: "Who did what and when. Cannot be edited or deleted.",
  },
] as const;

export default async function SettingsPage() {
  const user = await requireUser();
  const visible = SECTIONS.filter((s) => s.action === null || can(user, s.action));

  return (
    <PageContainer>
      <PageHeader
        title="Settings"
        description="Your email notifications and the quick tour, and (for HR and admins) access, invitations, policies, the TalentHR move and the audit log."
      />
      {visible.length === 0 ? (
        <p className="text-muted-foreground">There is nothing for you to change here.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {visible.map(({ href, icon: Icon, title, description }) => (
            <li key={href}>
              <Link href={href} className="block h-full rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Card className="h-full transition-colors hover:bg-secondary/50">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Icon className="size-4 text-primary" aria-hidden />
                      {title}
                    </CardTitle>
                    <CardDescription>{description}</CardDescription>
                  </CardHeader>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </PageContainer>
  );
}

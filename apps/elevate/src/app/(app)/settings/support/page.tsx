import type { Metadata } from "next";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { orNotFound } from "@/lib/or-not-found";
import { AgentsPanel, TargetsForm } from "@/modules/support/components/settings-panels";
import { getSupportSettings } from "@/modules/support/settings-queries";

export const metadata: Metadata = { title: "Support desk settings" };

export default async function SupportSettingsPage() {
  const settings = await orNotFound(getSupportSettings()); // authorize("support.manage_settings") inside

  return (
    <PageContainer width="form">
      <PageHeader title="Support desk settings" description="How quickly a ticket should get its first reply, and who works the desk." breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Support desk" }]} />
      <section aria-labelledby="targets-heading" className="space-y-3">
        <h2 id="targets-heading" className="text-lg font-semibold">
          First reply targets
        </h2>
        <TargetsForm targets={settings.targets} />
      </section>
      <section aria-labelledby="agents-heading" className="space-y-3">
        <h2 id="agents-heading" className="text-lg font-semibold">
          Support agents
        </h2>
        <p className="text-sm text-muted-foreground">Support agents answer device, sign-in, time tracker app and other tickets. Time and internet tickets go to the person&apos;s lead.</p>
        <AgentsPanel agents={settings.agents} canDesignate={settings.canDesignate} />
      </section>
    </PageContainer>
  );
}

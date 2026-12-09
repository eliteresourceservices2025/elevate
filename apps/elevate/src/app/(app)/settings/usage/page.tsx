import type { Metadata } from "next";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { orNotFound } from "@/lib/or-not-found";
import { DEFAULT_TIMEZONE } from "@/lib/time";
import { ServiceUsagePanel } from "@/modules/service-usage/components/service-usage-panel";
import { getServiceUsageView } from "@/modules/service-usage/service";

export const metadata: Metadata = { title: "Service usage" };

// Super Admins and executives only: anyone else gets a 404 (the query checks usage.view). No loading.tsx: this route can call notFound().
export default async function ServiceUsagePage() {
  const view = await orNotFound(getServiceUsageView());
  return (
    <PageContainer width="wide">
      <PageHeader
        title="Service usage"
        description="How much of each outside service's plan we use this month, and which ones are close to needing an upgrade or extra spend."
        breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Service usage" }]}
      />
      <ServiceUsagePanel view={view} timeZone={DEFAULT_TIMEZONE} />
    </PageContainer>
  );
}

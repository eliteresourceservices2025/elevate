import type { Metadata } from "next";
import Link from "next/link";
import { SquareKanban } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { orNotFound } from "@/lib/or-not-found";
import { TemplatesTable } from "@/modules/projects/components/templates-table";
import { listManagedTemplates, listTemplates } from "@/modules/projects/template-queries";

export const metadata: Metadata = { title: "Board templates" };

export default async function BoardTemplatesPage({ searchParams }: PageProps<"/settings/board-templates">) {
  const archived = (await searchParams).archived === "1";
  // listManagedTemplates authorizes projects.manage_templates, so anyone else gets "not found".
  const saved = await orNotFound(listManagedTemplates({ archived }));
  const builtin = (await orNotFound(listTemplates())).filter((t) => t.builtin);

  return (
    <PageContainer width="wide">
      <PageHeader title="Board templates" description="Ready-made boards for work that repeats. To add one, open a board and use Board settings, then Save as template." breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Board templates" }]} />
      <section aria-labelledby="saved-heading" className="space-y-3">
        <h2 id="saved-heading" className="text-lg font-semibold">
          {archived ? "Archived templates" : "Your templates"}
        </h2>
        <Link href={archived ? "/settings/board-templates" : "/settings/board-templates?archived=1"} className="text-sm text-primary underline-offset-4 hover:underline">
          {archived ? "Back to current templates" : "Show archived"}
        </Link>
        {saved.length > 0 ? (
          <TemplatesTable templates={saved} label={archived ? "archived templates" : "templates"} />
        ) : (
          <EmptyState icon={SquareKanban} title={archived ? "No archived templates" : "No templates of your own yet"} description={archived ? "Templates you archive show here." : "Save a board as a template to see it here."} />
        )}
        <p className="text-sm text-muted-foreground">Edit changes the name, description and key date wording. To change the tasks, save a board as a new template and archive this one.</p>
      </section>
      <section aria-labelledby="builtin-heading" className="space-y-3">
        <h2 id="builtin-heading" className="text-lg font-semibold">
          Built in
        </h2>
        <TemplatesTable templates={builtin} label="built-in templates" />
      </section>
    </PageContainer>
  );
}

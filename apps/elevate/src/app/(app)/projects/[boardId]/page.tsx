import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { orNotFound } from "@/lib/or-not-found";
import { getBoard } from "@/modules/projects/card-queries";

export const metadata: Metadata = { title: "Board" };

export default async function BoardPage({ params }: PageProps<"/projects/[boardId]">) {
  const { boardId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(boardId)) notFound();
  const view = await orNotFound(getBoard(boardId));

  return (
    <PageContainer width="canvas">
      <PageHeader
        title={view.board.name}
        breadcrumbs={[{ label: "Projects", href: "/projects" }, { label: view.board.name }]}
        actions={
          <Link href={`/projects/${boardId}/settings`} className={buttonVariants({ variant: "outline" })}>
            Board settings
          </Link>
        }
      />
    </PageContainer>
  );
}

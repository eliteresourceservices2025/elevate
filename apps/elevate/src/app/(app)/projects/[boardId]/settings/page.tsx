import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { orNotFound } from "@/lib/or-not-found";
import { getBoardSettings } from "@/modules/projects/board-queries";
import { BoardLive } from "@/modules/projects/components/board-live";
import { BoardSettingsPanels } from "@/modules/projects/components/board-settings";

export const metadata: Metadata = { title: "Board settings" };

export default async function BoardSettingsPage({ params }: PageProps<"/projects/[boardId]/settings">) {
  const { boardId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(boardId)) notFound();
  const view = await orNotFound(getBoardSettings(boardId));

  return (
    <PageContainer width="form">
      <PageHeader title="Board settings" breadcrumbs={[{ label: "Projects", href: "/projects" }, { label: view.board.name, href: `/projects/${boardId}` }, { label: "Settings" }]} />
      {view.board.archived ? <Alert variant="muted">This board is archived. Restore it to make changes.</Alert> : null}
      <BoardSettingsPanels view={view} />
      <BoardLive boardId={boardId} version={view.version} />
    </PageContainer>
  );
}

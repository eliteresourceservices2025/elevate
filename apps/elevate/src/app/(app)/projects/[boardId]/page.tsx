import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { TabNav } from "@/components/tab-nav";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { ForbiddenError } from "@/lib/authz";
import { orNotFound } from "@/lib/or-not-found";
import { parsePaging } from "@/lib/pagination";
import { getBoard, getCard, isMemberCard, listBoardCards, type CardDetail } from "@/modules/projects/card-queries";
import { BoardLive } from "@/modules/projects/components/board-live";
import { BoardView } from "@/modules/projects/components/board-view";
import { CardList } from "@/modules/projects/components/card-list";
import { CardPanel } from "@/modules/projects/components/card-panel";

export const metadata: Metadata = { title: "Board" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The card in the address, when it is one of this board's and the person may open it as a member. */
async function openCard(boardId: string, cardId: string): Promise<CardDetail | null> {
  if (!UUID.test(cardId)) return null;
  try {
    const card = await getCard(cardId);
    return isMemberCard(card) && card.boardId === boardId ? card : null;
  } catch (error) {
    if (error instanceof ForbiddenError) return null;
    throw error;
  }
}

export default async function BoardPage({ params, searchParams }: PageProps<"/projects/[boardId]">) {
  const { boardId } = await params;
  if (!UUID.test(boardId)) notFound();
  const query = await searchParams;
  const view = await orNotFound(getBoard(boardId));
  const list = query.view === "list";
  const sort = typeof query.sort === "string" ? query.sort : "column";
  const paging = parsePaging(query);
  const page = list ? await orNotFound(listBoardCards({ boardId, sort, ...paging })) : null;
  const cardId = typeof query.card === "string" ? query.card : null;
  const card = cardId ? await openCard(boardId, cardId) : null;
  const canEdit = view.role !== "viewer" && !view.board.archived;
  const closeHref = list ? `/projects/${boardId}?view=list&sort=${encodeURIComponent(sort)}&page=${page!.info.page}&size=${page!.info.pageSize}` : `/projects/${boardId}`;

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
      <TabNav
        label="Board views"
        current={list ? "list" : "board"}
        items={[
          { key: "board", label: "Board", href: `/projects/${boardId}` },
          { key: "list", label: "List", href: `/projects/${boardId}?view=list` },
        ]}
      />
      {view.board.archived ? <Alert variant="muted">This board is archived. Nothing on it can be changed.</Alert> : null}
      {cardId && !card ? <Alert variant="warning">That task is not on this board any more.</Alert> : null}
      {page ? <CardList boardId={boardId} page={page} sort={sort} /> : <BoardView view={view} canEdit={canEdit} />}
      {card ? <CardPanel key={card.id} card={card} closeHref={closeHref} boardArchived={view.board.archived} userCanManage={view.role === "owner"} /> : null}
      <BoardLive boardId={boardId} version={view.version} />
    </PageContainer>
  );
}

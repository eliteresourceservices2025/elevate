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
import { getBoard, getCalendar, getCard, getTimeline, isMemberCard, listBoardCards, type CardDetail } from "@/modules/projects/card-queries";
import { BoardLive } from "@/modules/projects/components/board-live";
import { BoardView } from "@/modules/projects/components/board-view";
import { CalendarView } from "@/modules/projects/components/calendar-view";
import { CardList } from "@/modules/projects/components/card-list";
import { CardPanel } from "@/modules/projects/components/card-panel";
import { TimelineView } from "@/modules/projects/components/timeline-view";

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
  const calendar = query.view === "calendar" ? await orNotFound(getCalendar({ boardId, month: query.month })) : null;
  const timeline = query.view === "timeline" ? await orNotFound(getTimeline({ boardId, from: query.from, zoom: query.zoom })) : null;
  const group = query.group === "assignee" ? "assignee" : "column";
  const cardId = typeof query.card === "string" ? query.card : null;
  const card = cardId ? await openCard(boardId, cardId) : null;
  const canEdit = view.role !== "viewer" && !view.board.archived;
  // Closing a task goes back to the view it was opened from.
  const closeHref = page
    ? `/projects/${boardId}?view=list&sort=${encodeURIComponent(sort)}&page=${page.info.page}&size=${page.info.pageSize}`
    : calendar
      ? `/projects/${boardId}?view=calendar&month=${calendar.month}`
      : timeline
        ? `/projects/${boardId}?view=timeline&zoom=${timeline.zoom}&from=${timeline.first}&group=${group}`
        : `/projects/${boardId}`;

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
        current={list ? "list" : calendar ? "calendar" : timeline ? "timeline" : "board"}
        items={[
          { key: "board", label: "Board", href: `/projects/${boardId}` },
          { key: "list", label: "List", href: `/projects/${boardId}?view=list` },
          { key: "calendar", label: "Calendar", href: `/projects/${boardId}?view=calendar` },
          { key: "timeline", label: "Timeline", href: `/projects/${boardId}?view=timeline` },
        ]}
      />
      {view.board.archived ? <Alert variant="muted">This board is archived. Nothing on it can be changed.</Alert> : null}
      {cardId && !card ? <Alert variant="warning">That task is not on this board any more.</Alert> : null}
      {page ? <CardList boardId={boardId} page={page} sort={sort} /> : null}
      {calendar ? <CalendarView boardId={boardId} view={calendar} canEdit={canEdit} /> : null}
      {timeline ? <TimelineView boardId={boardId} view={timeline} group={group} canEdit={canEdit} /> : null}
      {page || calendar || timeline ? null : <BoardView view={view} canEdit={canEdit} />}
      {card ? <CardPanel key={card.id} card={card} closeHref={closeHref} boardArchived={view.board.archived} userCanManage={view.role === "owner"} /> : null}
      <BoardLive boardId={boardId} version={view.version} />
    </PageContainer>
  );
}

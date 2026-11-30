import type { Metadata } from "next";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { Alert } from "@/components/ui/alert";
import { ForbiddenError } from "@/lib/authz";
import { orNotFound } from "@/lib/or-not-found";
import { getCard, isMemberCard, listMyTasks, type AssigneeCard, type CardDetail } from "@/modules/projects/card-queries";
import { AssigneeCardPanel } from "@/modules/projects/components/assignee-card";
import { CardPanel } from "@/modules/projects/components/card-panel";
import { MyTasks } from "@/modules/projects/components/my-tasks";

export const metadata: Metadata = { title: "My tasks" };

async function openCard(cardId: string): Promise<CardDetail | AssigneeCard | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cardId)) return null;
  try {
    return await getCard(cardId);
  } catch (error) {
    if (error instanceof ForbiddenError) return null;
    throw error;
  }
}

export default async function TasksPage({ searchParams }: PageProps<"/tasks">) {
  const params = await searchParams;
  const cardId = typeof params.card === "string" ? params.card : null;
  const card = cardId ? await openCard(cardId) : null;
  // Read after the card, so a change made in the panel shows in the list too.
  const groups = await orNotFound(listMyTasks());

  return (
    <PageContainer width="wide">
      <PageHeader title="My tasks" description="Tasks assigned to you, by when they are due." />
      {cardId && !card ? <Alert variant="warning">That task is not yours to open any more.</Alert> : null}
      <MyTasks groups={groups} />
      {card ? (
        isMemberCard(card) ? (
          <CardPanel key={card.id} card={card} closeHref="/tasks" boardArchived={card.boardArchived} userCanManage={card.access === "owner"} />
        ) : (
          <AssigneeCardPanel key={card.id} card={card} closeHref="/tasks" />
        )
      ) : null}
    </PageContainer>
  );
}

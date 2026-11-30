import type { Metadata } from "next";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { PageContainer } from "@/components/page-container";
import { PageHeader } from "@/components/page-header";
import { TabNav } from "@/components/tab-nav";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { orNotFound } from "@/lib/or-not-found";
import { AllBoards } from "@/modules/projects/components/all-boards";
import { BoardGrid } from "@/modules/projects/components/board-grid";
import { NewBoardForm } from "@/modules/projects/components/new-board-form";
import { listAllBoards, listMyBoards, listStaff } from "@/modules/projects/board-queries";
import { listTemplates, templateToday } from "@/modules/projects/template-queries";

export const metadata: Metadata = { title: "Projects" };

export default async function ProjectsPage({ searchParams }: PageProps<"/projects">) {
  const params = await searchParams;
  const user = await requireUser();
  const managesAll = can(user, "projects.manage_all");
  const all = managesAll && params.view === "all";
  const archived = params.archived === "1";
  const href = (view: "mine" | "all", showArchived: boolean) => {
    const query = [view === "all" ? "view=all" : "", showArchived ? "archived=1" : ""].filter(Boolean).join("&");
    return query ? `/projects?${query}` : "/projects";
  };
  const everyBoard = all ? await orNotFound(Promise.all([listAllBoards({ archived }), listStaff()])) : null;
  const mine = all ? [] : await orNotFound(listMyBoards({ archived }));
  const [templates, today] = await orNotFound(Promise.all([listTemplates(), templateToday()]));

  return (
    <PageContainer width="full">
      <PageHeader
        title="Projects"
        description="Boards for internal staff. Only a board's members can read it."
        actions={
          <FormDialog label="New board" title="New board">
            <NewBoardForm templates={templates} today={today} />
          </FormDialog>
        }
      />
      {managesAll ? (
        <TabNav
          label="Board lists"
          current={all ? "all" : "mine"}
          items={[
            { key: "mine", label: "My boards", href: href("mine", archived) },
            { key: "all", label: "All boards", href: href("all", archived) },
          ]}
        />
      ) : null}
      <Link href={href(all ? "all" : "mine", !archived)} className="self-start text-sm text-primary underline-offset-4 hover:underline">
        {archived ? "Back to current boards" : "Show archived"}
      </Link>
      {everyBoard ? <AllBoards boards={everyBoard[0]} staff={everyBoard[1]} /> : <BoardGrid boards={mine} archived={archived} />}
    </PageContainer>
  );
}

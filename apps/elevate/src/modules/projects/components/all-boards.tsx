"use client";

import Link from "next/link";
import { useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { FormDialog, useFormDialog } from "@/components/form-dialog";
import { SelectField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { archiveBoard, joinBoard, restoreBoard, transferOwnership } from "../board-actions";
import type { BoardListing, Person } from "../board-queries";
import { useRun } from "./use-run";

function TransferForm({ board, staff }: { board: BoardListing; staff: Person[] }) {
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [userId, setUserId] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => transferOwnership({ boardId: board.id, userId }), () => void dialog?.close(true));
      }}
    >
      <SelectField id={`owner-${board.id}`} label="New owner" value={userId} onChange={(e) => setUserId(e.target.value)} required hint="The current owners become editors.">
        <option value="">Choose a person</option>
        {staff.map((p) => (
          <option key={p.userId} value={p.userId}>
            {p.name}
          </option>
        ))}
      </SelectField>
      <Button type="submit" disabled={pending || !userId}>
        Transfer
      </Button>
    </form>
  );
}

/** Every board, for HR and Super Admin: names and people, never anything from a card. */
export function AllBoards({ boards, staff }: { boards: BoardListing[]; staff: Person[] }) {
  const { run, pending } = useRun();
  const confirm = useConfirm();
  if (boards.length === 0) return <EmptyState title="No boards" description="Nobody has made a board here." />;
  return (
    <Table stack>
      <TableHeader>
        <TableRow>
          <TableHead>Board</TableHead>
          <TableHead>Owner</TableHead>
          <TableHead>Members</TableHead>
          <TableHead>Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {boards.map((b) => (
          <TableRow key={b.id}>
            <TableCell className="font-medium">
              {b.myRole ? (
                <Link href={`/projects/${b.id}`} className="text-primary underline-offset-4 hover:underline">
                  {b.name}
                </Link>
              ) : (
                b.name
              )}
            </TableCell>
            <TableCell label="Owner">{b.owners.map((o) => o.name).join(", ") || "Nobody"}</TableCell>
            <TableCell label="Members">{b.memberCount}</TableCell>
            <TableCell label="Actions">
              <div className="flex flex-wrap gap-2">
                {b.myRole ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={async () => {
                      if (await confirm({ title: `Join ${b.name}?`, description: "You will be able to read and change its tasks. The owners are told, and it is recorded.", confirmLabel: "Join board" })) run(() => joinBoard({ boardId: b.id }));
                    }}
                  >
                    Join
                  </Button>
                )}
                {b.archived ? (
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => restoreBoard({ boardId: b.id }))}>
                    Restore
                  </Button>
                ) : (
                  <>
                    <FormDialog label="Transfer owner" title={`Transfer ${b.name}`} variant="outline" triggerSize="sm">
                      <TransferForm board={b} staff={staff} />
                    </FormDialog>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={async () => {
                        if (await confirm({ title: `Archive ${b.name}?`, description: "Nothing is deleted, and the board can be restored.", confirmLabel: "Archive board" })) run(() => archiveBoard({ boardId: b.id }));
                      }}
                    >
                      Archive
                    </Button>
                  </>
                )}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

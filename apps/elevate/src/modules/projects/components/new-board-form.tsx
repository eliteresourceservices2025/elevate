"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useFormDialog } from "@/components/form-dialog";
import { TextField } from "@/components/form-fields";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createBoard } from "../board-actions";
import { BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, BOARD_NAME_MIN } from "../rules";
import { NO_PATIENT_DATA } from "./shared";
import { useRun } from "./use-run";

export function NewBoardForm() {
  const router = useRouter();
  const dialog = useFormDialog();
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => createBoard({ name, description }),
          ({ id }) => {
            void dialog?.close(true);
            router.push(`/projects/${id}`);
          },
        );
      }}
    >
      <TextField id="board-name" label="Board name" value={name} onChange={(e) => setName(e.target.value)} minLength={BOARD_NAME_MIN} maxLength={BOARD_NAME_MAX} required hint={NO_PATIENT_DATA} />
      <div className="space-y-1.5">
        <Label htmlFor="board-description">What is this board for?</Label>
        <Textarea id="board-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={BOARD_DESCRIPTION_MAX} rows={3} />
      </div>
      <p className="text-xs text-muted-foreground">You are its owner. Only the people you add can see it.</p>
      <Button type="submit" disabled={pending}>
        Create board
      </Button>
    </form>
  );
}

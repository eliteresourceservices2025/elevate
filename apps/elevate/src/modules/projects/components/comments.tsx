"use client";

import { useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { DualZoneTime } from "@/components/dual-zone-time";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { splitMentions } from "@/modules/messages/mentions";
import type { CardComment } from "../card-queries";
import { addComment, editComment, removeComment } from "../comment-actions";
import { withMentions, withoutTokens } from "../mention-text";
import { COMMENT_MAX } from "../rules";
import { NO_PATIENT_DATA } from "./shared";
import { useRun } from "./use-run";

type Person = { userId: string; name: string };

function Body({ text }: { text: string }) {
  return (
    <p className="break-words whitespace-pre-wrap">
      {splitMentions(text).map((part, i) =>
        "text" in part ? (
          <span key={i}>{part.text}</span>
        ) : (
          <span key={i} className="font-medium text-primary">
            @{part.mention.name}
          </span>
        ),
      )}
    </p>
  );
}

function Comment({ comment, canRemove, canEdit, mentionable }: { comment: CardComment; canRemove: boolean; canEdit: boolean; mentionable: Person[] }) {
  const { run, pending } = useRun();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <li className="space-y-1 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">{comment.authorName}</span>
        <span className="text-xs text-muted-foreground">
          <DualZoneTime at={comment.createdAt} variant="compact" />
          {comment.edited ? " · edited" : ""}
        </span>
      </div>
      {comment.removed ? (
        <p className="text-muted-foreground italic">This comment was removed.</p>
      ) : draft === null ? (
        <Body text={comment.body} />
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            // Names already in the comment keep their id.
            const known = splitMentions(comment.body).flatMap((p) => ("mention" in p ? [p.mention] : []));
            run(
              () => editComment({ commentId: comment.id, body: withMentions(draft, [...known, ...mentionable]) }),
              () => setDraft(null),
            );
          }}
        >
          <Textarea aria-label="Edit comment" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={COMMENT_MAX} rows={3} required />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {!comment.removed && draft === null && (canRemove || canEdit) ? (
        <div className="flex gap-1">
          {canEdit && comment.mine ? (
            <Button size="xs" variant="ghost" onClick={() => setDraft(withoutTokens(comment.body))}>
              Edit
            </Button>
          ) : null}
          {canRemove ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={async () => {
                if (await confirm({ title: "Remove this comment?", description: "Its text is hidden from everyone. This cannot be undone.", confirmLabel: "Remove comment", destructive: true }))
                  run(() => removeComment({ commentId: comment.id }));
              }}
            >
              Remove
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** The conversation on a card. What is typed stays when the board reloads. */
export function Comments({ cardId, comments, canComment, isOwner, mentionable }: { cardId: string; comments: CardComment[]; canComment: boolean; isOwner: boolean; mentionable: Person[] }) {
  const { run, pending } = useRun();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Person[]>([]);
  return (
    <section aria-label="Comments" className="space-y-2">
      <h3 className="font-semibold">Comments</h3>
      {comments.length === 0 ? <p className="text-sm text-muted-foreground">No comments yet.</p> : null}
      <ul className="space-y-2">
        {comments.map((c) => (
          <Comment key={c.id} comment={c} canEdit={canComment} canRemove={canComment && (c.mine || isOwner)} mentionable={mentionable} />
        ))}
      </ul>
      {canComment ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => addComment({ cardId, body: withMentions(text, picked) }),
              () => {
                setText("");
                setPicked([]);
              },
            );
          }}
        >
          <Textarea aria-label="Add a comment" placeholder="Add a comment" value={text} onChange={(e) => setText(e.target.value)} maxLength={COMMENT_MAX} rows={3} required />
          <p className="text-xs text-muted-foreground">{NO_PATIENT_DATA}</p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {mentionable.length > 0 ? (
              <NativeSelect
                aria-label="Mention someone"
                value=""
                onChange={(e) => {
                  const person = mentionable.find((p) => p.userId === e.target.value);
                  if (!person) return;
                  setPicked((now) => [...now.filter((p) => p.userId !== person.userId), person]);
                  setText((now) => `${now}${now && !now.endsWith(" ") ? " " : ""}@${person.name} `);
                }}
              >
                <option value="">Mention...</option>
                {mentionable.map((p) => (
                  <option key={p.userId} value={p.userId}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={pending || !text.trim()}>
              Send comment
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

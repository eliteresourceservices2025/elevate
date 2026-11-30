import { mentionToken, splitMentions } from "@/modules/messages/mentions";

// The comment box shows "@Name"; the saved text carries the person's id (the same token Messages uses).

type Person = { userId: string; name: string };

/** Replaces each picked "@Name" with its token. Longer names first, so "Ana Cruz" is not taken for "Ana". */
export function withMentions(text: string, picked: readonly Person[]): string {
  let out = text;
  for (const p of [...picked].sort((a, b) => b.name.length - a.name.length)) {
    out = out.split(`@${p.name}`).join(mentionToken(p.name, p.userId));
  }
  return out;
}

/** The saved text as the box shows it, for editing. */
export function withoutTokens(body: string): string {
  return splitMentions(body)
    .map((part) => ("text" in part ? part.text : `@${part.mention.name}`))
    .join("");
}

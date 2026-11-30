import { describe, expect, it } from "vitest";
import { extractMentions } from "@/modules/messages/mentions";
import { withMentions, withoutTokens } from "./mention-text";

// The comment box shows "@Name"; what is saved carries the person's id.

const ANA = { userId: "11111111-1111-4111-8111-111111111111", name: "Ana Reyes" };
const ANA_LONG = { userId: "22222222-2222-4222-8222-222222222222", name: "Ana Reyes Cruz" };

describe("mentions in a comment box", () => {
  it("turns the picked names into mentions, the longer name first", () => {
    const sent = withMentions("@Ana Reyes Cruz and @Ana Reyes, please look.", [ANA, ANA_LONG]);
    expect(extractMentions(sent)).toEqual([ANA_LONG.userId, ANA.userId]);
    expect(withoutTokens(sent)).toBe("@Ana Reyes Cruz and @Ana Reyes, please look.");
  });

  it("mentions nobody whose name was typed over or never picked", () => {
    expect(extractMentions(withMentions("@Ana please", [ANA]))).toEqual([]);
    expect(extractMentions(withMentions("@Ana Reyes please", []))).toEqual([]);
  });
});

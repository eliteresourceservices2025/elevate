"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "@/components/feedback-dialog";

/**
 * Runs a board action and reloads the page's data. The screen itself shows what changed, so only a problem opens a message
 * (a success message would sit in front of the board after every drag and tick).
 */
export function useRun() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  /** `failed` undoes what the screen showed early, when the change was refused or never arrived. */
  function run<T>(work: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, after?: (data: T) => void, failed?: () => void) {
    startTransition(async () => {
      try {
        const result = await work();
        if (!result.ok) {
          failed?.();
          toast.error(result.error);
          router.refresh();
          return;
        }
        after?.(result.data);
        router.refresh();
      } catch {
        failed?.();
        toast.error("No connection. Try again.");
      }
    });
  }
  return { pending, run };
}

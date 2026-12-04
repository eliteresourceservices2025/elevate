"use client";

import { useRouter } from "next/navigation";
import { FolderSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRun } from "@/modules/recruiting/components/use-run";
import { addFromApplication } from "../actions";

/** On a careers application: copy the person into the applicant pool (or open them there if they already are) and go to their pool profile. */
export function AddToPoolButton({ applicationId }: { applicationId: string }) {
  const { run, pending } = useRun();
  const nav = useRouter();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        run(
          () => addFromApplication({ applicationId }),
          (d) => (d?.created ? "Added to the applicant pool" : "Already in the applicant pool"),
          (d) => d && nav.push(`/talent-pool/${d.id}`),
        )
      }
    >
      <FolderSearch aria-hidden />
      Add to applicant pool
    </Button>
  );
}

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { ForbiddenError, authorize } from "@/lib/authz";
import { requireUser } from "@/lib/auth";
import { allowRequest } from "@/lib/rate-limit";
import { MAX_CSV_BYTES, parseCsvRecords } from "@/modules/imports/csv";
import { parseXlsxRecords } from "@/modules/imports/xlsx";
import { parseSheet } from "@/modules/client-pipeline/import/parse";
import { stagePipelineSheet } from "@/modules/client-pipeline/import/service";

// Upload of the executives' client spreadsheet (CSV or Excel). The rows are only staged for a PREVIEW: nothing changes in the pipeline
// until someone reviews them and presses Import.

const json = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  const actor = await requireUser();
  try {
    await authorize(actor, "clientpipeline.import");
  } catch (error) {
    if (error instanceof ForbiddenError) return json({ ok: false, error: "You do not have access to do that." }, 403);
    throw error;
  }
  if (Number(request.headers.get("content-length") ?? 0) > MAX_CSV_BYTES + 100_000) return json({ ok: false, error: "The file is larger than 2 MB." }, 413);
  if (!(await allowRequest("upload", actor.id))) return json({ ok: false, error: "Too many uploads. Wait a few minutes and try again." }, 429);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, error: "We could not read the form. Please try again." }, 400);
  }
  const upload = form.get("file");
  if (!(upload instanceof File) || upload.size === 0) return json({ ok: false, error: "Attach the CSV or Excel file." }, 400);
  if (upload.size > MAX_CSV_BYTES) return json({ ok: false, error: "The file is larger than 2 MB." }, 413);
  const isXlsx = /\.xlsx$/i.test(upload.name);
  if (!isXlsx && !/\.csv$/i.test(upload.name)) return json({ ok: false, error: "Upload the sheet as a .csv or .xlsx file." }, 400);

  const bytes = new Uint8Array(await upload.arrayBuffer());
  const read = isXlsx ? await parseXlsxRecords(bytes) : parseCsvRecords(new TextDecoder().decode(bytes));
  if ("error" in read) return json({ ok: false, error: read.error }, 400);
  const parsed = parseSheet(read.records);
  if ("error" in parsed) return json({ ok: false, error: parsed.error }, 400);

  try {
    const batchId = await stagePipelineSheet(actor, { fileName: upload.name.replace(/^.*[\/]/, ""), sha256: createHash("sha256").update(bytes).digest("hex"), rows: parsed.rows });
    revalidatePath("/client-pipeline/import");
    return json({ ok: true, batchId });
  } catch (error) {
    console.error("client pipeline import stage failed:", error instanceof Error ? error.name : "unknown error");
    return json({ ok: false, error: "Something went wrong. Please try again." }, 500);
  }
}

// Copies the OPEN items of the old inboxes (Contact support, technical issue reports) into Support desk tickets. Run once per
// environment after deploying the Support desk (docs/DEPLOY.md). The old tables are not changed; running it again copies nothing twice.
//
//   pnpm support:carry-over              preview: counts only, writes nothing
//   pnpm support:carry-over -- --apply   does it
import { config } from "dotenv";

config({ path: ".env.local" });

// Imported after the environment is loaded, because the database and encryption keys are read from it.
const { carryOverOldInboxes } = await import("@/modules/support/carry-over");

const apply = process.argv.includes("--apply");
const result = await carryOverOldInboxes({ apply });
console.log(`${apply ? "Copied" : "Would copy"}: ${result.support} support requests, ${result.techIssues} technical issue reports, ${result.messages} messages, ${result.files} screenshots. Already copied: ${result.skipped}.`);
if (!apply) console.log("Nothing was written. Run again with --apply to do it.");
process.exit(0);

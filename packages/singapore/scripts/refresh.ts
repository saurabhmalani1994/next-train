/** npm run refresh -w @train-time/singapore. See download.ts. */
import { fileURLToPath } from "node:url";
import { refresh } from "./download.ts";

try {
  console.log(await refresh({
    fetch,
    dir: fileURLToPath(new URL("../data/", import.meta.url)),
    accountKey: process.env.LTA_ACCOUNT_KEY,
    acceptChanges: process.argv.includes("--accept-changes"),
  }));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

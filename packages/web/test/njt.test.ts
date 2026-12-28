/** The NJ Transit timetable that ships, read by the real provider. No network. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { newYorkData } from "../vite.config.ts";
import { productionSources } from "../src/config.ts";
import { stations } from "./helpers.ts";

const realFetch = globalThis.fetch;
after(() => (globalThis.fetch = realFetch));

const { timetable, missing } = newYorkData();

test("NJ Transit works from the shipped timetable with no Worker", { skip: missing ?? false }, async (context) => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string) => {
    asked.push(input);
    return new Response(await readFile(join(timetable!, input.slice("./njt/".length))));
  }) as typeof fetch;
  // Tuesday morning in the second week of the shipped timetable, whenever that was built.
  const { firstDate } = JSON.parse(await readFile(join(timetable!, "index.json"), "utf8")) as { firstDate: string };
  const day = new Date(`${firstDate.replace(/(\d{4})(\d\d)/, "$1-$2-")}T13:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 7 + ((9 - day.getUTCDay()) % 7));
  context.mock.timers.enable({ apis: ["Date"], now: day.getTime() });
  const source = productionSources({}, () => undefined).njt!;
  const newark = { ...stations[0]!, id: "njt:107" as const, system: "njt" as const, name: "Newark Penn Station" };
  const { results, timetableOnly } = await source.departures([newark]);
  const [result] = results;
  assert.equal(result!.status, "ok");
  assert.ok(result!.status === "ok" && result!.departures.length > 0);
  assert.ok(result!.status === "ok" && result!.departures.every((d) => d.source === "scheduled"));
  assert.deepEqual([...timetableOnly!], ["njt:107"]);
  assert.deepEqual(asked, ["./njt/index.json", "./njt/stations/107.json"]);
});

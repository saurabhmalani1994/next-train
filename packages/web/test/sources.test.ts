import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { Provider, Station } from "@train-time/shared";
import { productionSources } from "../src/config.ts";
import { providerSource, SourceError, withTimetableFallback, workerSource, type DepartureSource } from "../src/sources.ts";
import { NOW, train } from "./helpers.ts";

// AbortSignal.timeout does not keep Node alive on its own.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

const station = (n: number): Station => ({ id: `path:${n}`, system: "path", name: `S${n}`, lat: 40, lon: -74, routes: [] });
const okResult = (id: string) => ({ stationId: id, status: "ok", feedUpdatedAt: NOW, departures: [train()] });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const idsIn = (url: string) => decodeURIComponent(new URL(url).searchParams.get("stations")!).split(",");

test("asks /v1/departures with station ids only, in chunks of six, without cache", async () => {
  const calls: [string, RequestInit | undefined][] = [];
  const source = workerSource("https://w.example/base/", {
    fetch: async (url, init) => {
      calls.push([String(url), init]);
      return json({ generatedAt: NOW, results: idsIn(String(url)).map(okResult) });
    },
  });
  const wanted = Array.from({ length: 8 }, (_, i) => station(i));
  const { results } = await source.departures(wanted);
  assert.equal(calls.length, 2);
  assert.ok(calls[0]![0].startsWith("https://w.example/base/v1/departures?stations=path%3A0,"));
  assert.deepEqual([...new URL(calls[0]![0]).searchParams.keys()], ["stations"]);
  assert.equal(calls[0]![1]!.cache, "no-store");
  assert.deepEqual(results.map((r) => r.stationId), wanted.map((s) => s.id));
});

test("a station missing from the answer becomes an error result", async () => {
  const source = workerSource("https://w.example", { fetch: async () => json({ generatedAt: NOW, results: [] }) });
  assert.deepEqual((await source.departures([station(1)])).results, [
    { stationId: "path:1", status: "error", error: "upstream_unavailable" },
  ]);
});

const rejects = (kind: string, fetch: typeof globalThis.fetch) =>
  assert.rejects(
    workerSource("https://w.example", { fetch, timeoutMs: 20 }).departures([station(1)]),
    (e: unknown) => e instanceof SourceError && e.kind === kind,
  );

test("HTTP errors, network errors and bad bodies are 'unreachable'", async () => {
  await rejects("unreachable", async () => json({}, 503));
  await rejects("unreachable", async () => Promise.reject(new TypeError("fetch failed")));
  await rejects("unreachable", async () => new Response("<html>"));
  await rejects("unreachable", async () => json({ generatedAt: "soon", results: [] }));
});

test("one station's malformed reply fails that station only", async () => {
  const source = workerSource("https://worker.test", {
    fetch: async () => json({ generatedAt: NOW, results: [{ stationId: "path:1", status: "ok" }, { stationId: "path:2", status: "ok", feedUpdatedAt: NOW, departures: [] }] }),
  });
  const { results } = await source.departures([station(1), station(2)]);
  assert.deepEqual(results.map((r) => r.status), ["error", "ok"]);
});

test("a request that hangs times out", async () => {
  await rejects("timeout", (_url, init) => new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted")))));
});

test("a browser provider gets the context, and is cut off if it hangs", async () => {
  const provider: Provider = {
    system: "path",
    departures: async (stations, ctx) => {
      assert.equal(ctx.now, NOW);
      assert.equal(ctx.stationName("path:1"), "One");
      return stations.map((s) => ({ stationId: s.id, status: "error", error: "upstream_unavailable" }));
    },
  };
  const options = { stationName: () => "One", now: () => NOW, timeoutMs: 20 };
  assert.equal((await providerSource(provider, options).departures([station(1)])).results.length, 1);
  await assert.rejects(
    providerSource({ system: "path", departures: () => new Promise(() => {}) }, options).departures([station(1)]),
    (e: unknown) => e instanceof SourceError && e.kind === "timeout",
  );
});

test("without a Worker only the timetables on the phone have sources", () => {
  assert.deepEqual(Object.keys(productionSources({}, () => undefined)), ["njt", "bart", "muni", "caltrain"]);
  assert.deepEqual(Object.keys(productionSources({ workerUrl: "https://w.example" }, () => undefined)), ["njt", "bart", "muni", "caltrain", "subway", "path", "sgbus", "sgrail"]);
});

test("when the Worker cannot answer, the phone's timetable does, and says so", async () => {
  const answer = (status: "ok" | "error"): DepartureSource => ({
    departures: async (stations) => ({
      generatedAt: NOW,
      results: stations.map((s) =>
        status === "ok"
          ? { stationId: s.id, status, feedUpdatedAt: NOW, departures: [] }
          : { stationId: s.id, status, error: "upstream_unavailable" as const },
      ),
    }),
  });
  const down: DepartureSource = { departures: async () => Promise.reject(new SourceError("timeout")) };
  for (const worker of [down, answer("error")]) {
    const response = await withTimetableFallback(worker, answer("ok")).departures([station(1)]);
    assert.equal(response.results[0]!.status, "ok");
    assert.deepEqual([...response.timetableOnly!], ["path:1"]);
  }
  const fine = await withTimetableFallback(answer("ok"), down).departures([station(1)]);
  assert.equal(fine.timetableOnly, undefined);
  await assert.rejects(withTimetableFallback(down, answer("error")).departures([station(1)]), SourceError);
});

test("the wider look for rerouted trains reuses the feeds already loaded", async () => {
  const asked: string[] = [];
  const source = providerSource(
    {
      system: "subway",
      async departures(stations, context) {
        for (const feed of context.allFeeds ? ["a", "b"] : ["a"]) await (await context.fetch(`https://feeds.test/${feed}`)).text();
        return stations.map((s) => ({ stationId: s.id, status: "ok" as const, feedUpdatedAt: 1, departures: [] }));
      },
    },
    { stationName: () => undefined, reroutes: true, fetch: async (input) => (asked.push(String(input)), new Response("x")) },
  );
  const first = await source.departures([]);
  await first.more!();
  assert.deepEqual(asked, ["https://feeds.test/a", "https://feeds.test/b"]);
});

test("a 429 from the Worker is an ordinary failure, asked only once", async () => {
  let calls = 0;
  const source = workerSource("https://worker.test", { fetch: async () => (calls++, new Response("slow down", { status: 429 })) });
  await assert.rejects(source.departures([station(1)]), (e) => e instanceof SourceError && e.kind === "unreachable");
  assert.equal(calls, 1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { groupPlaces, nearbyPlaces } from "../src/places.ts";
import { info, NOW, ok, ORCHARD, setup, sgStations, stations, TIMES_SQ, train } from "./helpers.ts";

const atOrchard = { position: ORCHARD };

test("the region comes from the location and only its stations are loaded", async () => {
  const sg = setup(atOrchard);
  await sg.app.start();
  assert.deepEqual(sg.loadedRegions, ["singapore"]);
  assert.match(sg.title(), /Orchard/);
  assert.match(sg.text(), /Bus stop \d+, \d+ m/, "metric distances");
  const ny = setup({ position: TIMES_SQ });
  await ny.app.start();
  assert.deepEqual(ny.loadedRegions, ["nynj"]);
});

test("bus stops of one name stay separate and do not crowd out the MRT", () => {
  const places = groupPlaces(sgStations);
  assert.equal(places.length, sgStations.length);
  const near = nearbyPlaces(ORCHARD.lat, ORCHARD.lon, places);
  assert.equal(near.filter((n) => n.place.system === "sgbus").length, 3);
  assert.ok(near.some((n) => n.place.system === "sgrail"));
});

test("at a bus stop the MRT station is the first alternative", async () => {
  const t = setup(atOrchard);
  await t.app.start();
  assert.match(t.find(".near")!.textContent!, /MRT\/LRT/);
  assert.match(t.find(".near")!.textContent!, /No train times published/);
});

test("a bus stop lists each service once, with the next one after, and how full it is", async () => {
  const t = setup({
    ...atOrchard,
    answers: {
      sgrail: info(),
      sgbus: ok((s, now) =>
        ["7", "14", "16", "36", "502"].flatMap((route, i) => [
          train({ route, destination: "Clementi", direction: undefined, departsAt: now + 125 + i * 60, load: "limited" }),
          train({ route, destination: "Clementi", direction: undefined, departsAt: now + 725 + i * 60 }),
        ]),
      ),
    },
  });
  await t.app.start();
  assert.equal(t.root.querySelectorAll(".current .row").length, 5);
  assert.equal(t.find(".current .row .vh")!.textContent, "Bus 7 to");
  assert.match(t.find(".current .then")!.textContent!, /Limited standing.*then 12 min/);
  assert.equal(t.find(".current h2.dir"), null);
});

test("line information is never shown as departures", async () => {
  const t = setup({ ...atOrchard, answers: { sgbus: ok(), sgrail: info({ alert: "Delay towards Jurong East", crowding: "high" }) } });
  await t.app.start();
  await t.click('[data-action="select"][data-id="sgrail:NS22"]');
  assert.equal(t.root.querySelectorAll(".current .row:not(.info)").length, 0);
  assert.match(t.text(), /No train times for MRT and LRT/);
  assert.match(t.text(), /Delay towards Jurong East/);
  assert.match(t.text(), /High crowding/);
  assert.doesNotMatch(t.text(), /No trains listed/);
  assert.equal(t.find(".current .when"), null);
  t.world.now += 700;
  t.app.tick();
  assert.match(t.text(), /Earlier alert/);
  assert.match(t.text(), /Old information, from/);
});

test("a bus due now is arriving, even a little past its time", async () => {
  const t = setup({ ...atOrchard, answers: { sgrail: info(), sgbus: ok((s, now) => [train({ departsAt: now - 45 })]) } });
  await t.app.start();
  assert.equal(t.find(".current .when .now")!.textContent, "Now");
});

test("an empty bus result does not say service has ended, nor does a stop with unknown routes", async () => {
  const unknown = sgStations.map((s) => (s.system === "sgbus" ? { ...s, routes: [] } : s));
  const t = setup({ ...atOrchard, answers: { sgrail: info(), sgbus: ok(() => []) } }, { loadStations: async () => unknown });
  await t.app.start();
  assert.match(t.text(), /No buses listed/);
  assert.doesNotMatch(t.text(), /no service|ended|no more|Bus stop · ·/i);
});

test("missing disruption data never reads as normal service", async () => {
  const t = setup({
    ...atOrchard,
    answers: { sgbus: ok(), sgrail: (s, now) => ({ stationId: s.id, status: "info", updatedAt: now, lines: [{ route: "NSL" }], alertsUnavailable: true }) },
  });
  await t.app.start();
  assert.match(t.find(".near")!.textContent!, /Disruption status not known/);
  await t.click('[data-action="select"][data-id="sgrail:NS22"]');
  assert.match(t.text(), /Disruption status not known/);
  assert.doesNotMatch(t.text(), /No disruption/);
});

test("Singapore screens carry the licence notice with its link; New York ones do not", async () => {
  const t = setup(atOrchard);
  await t.app.start();
  assert.match(t.text(), /Singapore Open Data Licence version 1\.0/);
  assert.match(t.find(".credit a")!.getAttribute("href")!, /^https:\/\/datamall\.lta\.gov\.sg\//);
  const ny = setup();
  await ny.app.start();
  assert.equal(ny.find(".credit"), null);
});

test("a busy stop has a bus number field that narrows the list", async () => {
  const services = ["7", "14", "14e", "16", "36", "65", "77", "106", "111", "123", "124", "143", "162"];
  const t = setup({
    ...atOrchard,
    answers: { sgrail: info(), sgbus: ok((s, now) => services.map((route, i) => train({ route, destination: "Int", direction: undefined, departsAt: now + 900 - i * 30 }))) },
  });
  await t.app.start();
  const shown = () => [...t.root.querySelectorAll(".current .row .b")].map((b) => b.textContent);
  assert.deepEqual(shown(), services, "number order, all of them");
  const input = t.find("#bus-number") as HTMLInputElement;
  input.value = "14";
  input.dispatchEvent(new (globalThis as any).window.Event("input", { bubbles: true }));
  await t.settle();
  assert.deepEqual(shown(), ["14", "14e", "143"]);
  await t.click('[data-action="all-buses"]');
  assert.equal(shown().length, services.length);
});

test("a long alert has a Read all button that opens it", async () => {
  const alert = "Due to a track fault, expect delays. ".repeat(12);
  const t = setup({ ...atOrchard, answers: { sgbus: ok(), sgrail: info({ alert }) } });
  await t.app.start();
  await t.click('[data-action="select"][data-id="sgrail:NS22"]');
  assert.ok(t.find(".current .alert .long"));
  await t.click('.current [data-action="more"][data-id="alert:NS"]');
  assert.equal(t.find('.current [data-id="alert:NS"]'), null);
  assert.ok(t.text().includes(alert.trim()));
});

test("clock times use the region's time zone", async () => {
  const t = setup({ ...atOrchard, answers: { sgrail: info(), sgbus: ok((s, now) => [train({ departsAt: now + 7200 })]) } });
  await t.app.start();
  const expected = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Singapore" }).format((NOW + 7200) * 1000);
  assert.equal(t.find(".current .row .when")!.textContent, "120 min", "live stays in minutes");
  t.world.now += 200;
  t.app.tick();
  assert.match(t.find(".current .when.old")!.textContent!, new RegExp(expected.split(/\s/)[0]!));
});

test("without location the region can be switched, and the choice is remembered", async () => {
  const t = setup({ permission: "denied", position: "denied" });
  await t.app.start();
  assert.equal(t.find('[data-action="region"][aria-pressed="true"]')!.dataset.id, "nynj");
  await t.click('[data-action="region"][data-id="singapore"]');
  await t.type("orchard");
  await t.click('[data-action="pick"][data-id="sgrail:NS22"]');
  assert.equal(t.title(), "Orchard");
  const again = setup({ permission: "denied", position: "denied" }, { saved: Object.fromEntries(t.store.data) });
  await again.app.start();
  assert.deepEqual(again.loadedRegions, ["singapore"]);
  assert.equal(again.title(), "Orchard");
});

test("switching region from outside the area does not claim location failed", async () => {
  const t = setup({ position: { lat: 37.77, lon: -122.42 } });
  await t.app.start();
  await t.click('[data-action="region"][data-id="singapore"]');
  assert.match(t.text(), /Pick a station/);
});

test("a region whose station list will not load can be switched away from", async () => {
  const t = setup(atOrchard, { loadStations: async (r) => (r === "singapore" ? Promise.reject(new Error("404")) : stations) });
  await t.app.start();
  assert.match(t.text(), /Could not load the stations/);
  await t.click('[data-action="region"][data-id="nynj"]');
  assert.ok(t.find("#station-search"));
});

test("a message that only says service is back is not shown as a disruption", async () => {
  const t = setup({ ...atOrchard, answers: { sgbus: ok(), sgrail: info({ alert: "Service has resumed on the line.", alertStatus: "recovered" }) } });
  await t.app.start();
  await t.click('[data-action="select"][data-id="sgrail:NS22"]');
  assert.match(t.text(), /No disruption reported/);
  assert.match(t.text(), /Service has resumed/);
  assert.equal(t.find(".current .alert"), null);
  assert.doesNotMatch(t.text(), /Service alert/);
});

test("several notices are all kept, and the button says how many", async () => {
  const alert = "Delays between two stations.\nFree buses are running.";
  const t = setup({ ...atOrchard, answers: { sgbus: ok(), sgrail: info({ alert }) } });
  await t.app.start();
  await t.click('[data-action="select"][data-id="sgrail:NS22"]');
  assert.equal(t.find(".current .alert b")!.textContent, alert);
  assert.match(t.find('.current [data-action="more"]')!.textContent!, /Read all 2 notices/);
});

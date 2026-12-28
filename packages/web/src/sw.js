/*
 * Offline shell. Only the app shell listed at build time and the station lists of regions this
 * phone has used are ever cached or answered; departures go straight to the network.
 */
const VERSION = "__VERSION__";
const FILES = __FILES__;
/* The timetable folders this build publishes, as served. */
const FOLDERS = __FOLDERS__;
// Named for the folder served from, so two copies on one origin leave each other alone.
const PREFIX = `train-time:${self.registration.scope}:`;
const CACHE = PREFIX + VERSION;
const urls = new Set(FILES.map((f) => new URL(f, self.location.href).href));
const INDEX = new URL("./index.html", self.location.href).href;
/* Station lists survive app updates, and refresh themselves whenever they are used. */
const STATIONS = PREFIX + "stations";
const stationLists = new Set(
  ["./stations.json", "./stations-sg.json", "./bayarea/bart/stations.json", "./bayarea/caltrain/stations.json", "./bayarea/muni/stations.json"].map(
    (f) => new URL(f, self.location.href).href,
  ),
);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // "reload" skips the HTTP cache, so a new version never mixes in old files.
      await cache.addAll(FILES.map((f) => new Request(f, { cache: "reload" })));
      await self.skipWaiting();
      // A request of the page can wake the old worker just as it is stopped to make way, and Chromium then keeps
      // this one waiting for 300 s, with reloads hanging behind it. So it asks again by itself, which also covers
      // a reload made at once, when the page has not yet asked.
      for (const after of [200, 500, 1000, 2000]) setTimeout(() => self.registration.waiting && void self.skipWaiting(), after);
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(PREFIX) && key !== CACHE && key !== STATIONS) await caches.delete(key);
      }
      // An agency's files that this build no longer publishes are not kept either, as when its license ends.
      // Only a build that installed completely gets here.
      const kept = await caches.open(STATIONS);
      const published = FOLDERS.map((f) => new URL(f, self.location.href).href);
      for (const { url } of await kept.keys()) {
        if (TIMETABLES.some((folder) => url.startsWith(folder)) && !published.some((folder) => url.startsWith(folder))) await kept.delete(url);
      }
      await self.clients.claim();
    })(),
  );
});

/* Only a reply shaped like the file it replaces is saved: {"message":"busy"} is not a station list. */
const isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const isStationList = (b) => isObject(b) && b.version === 1 && Array.isArray(b.stations) && b.stations.length > 0;
const isDay = (x) => typeof x === "string" && /^\d{8}$/.test(x);
const isWords = (x) => Array.isArray(x) && x.every((w) => typeof w === "string");
/* As strict as the code that reads it, so that no index is kept that the app would then refuse. */
const isTimetableIndex = (b) =>
  isObject(b) && b.version === 1 && typeof b.build === "string" && isDay(b.firstDate) && isDay(b.lastDate) &&
  Number.isFinite(Date.parse(String(b.generatedAt))) && isWords(b.destinations) &&
  isObject(b.dates) && Object.values(b.dates).every(Array.isArray) && Array.isArray(b.routes) &&
  // NJ Transit names a route by shortName and counts seconds; the Bay Area's files name it and count minutes.
  (b.system === undefined
    ? b.maxTime >= 0 && b.maxTime <= 7 * 86_400 && b.routes.every((r) => isObject(r) && typeof r.shortName === "string")
    : Number.isInteger(b.maxMinutes) && b.maxMinutes >= 0 && b.routes.every((r) => isObject(r) && typeof r.name === "string") &&
      isWords(b.directions) && isWords(b.origins) && isWords(b.terminals) && isObject(b.ends) && isObject(b.names));
const isTimetableStation = (b) => isObject(b) && b.version === 1 && typeof b.build === "string" && typeof b.stationId === "string" && isObject(b.services);

async function readJson(response, shape) {
  if (!response.ok) return undefined;
  try {
    const body = await response.clone().json();
    return shape(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

async function refreshStations(href) {
  const response = await fetch(href, { cache: "no-cache" });
  if (await readJson(response, isStationList)) {
    // A phone too full to keep it still gets to use it.
    try {
      await (await caches.open(STATIONS)).put(href, response.clone());
    } catch {
      /* not kept */
    }
  }
  return response;
}

/* What the page fetched before this worker was in charge, so that one visit is enough to have it offline. */
async function keepFetched(urls) {
  // Without search or hash, as the files are asked for offline, and each once.
  const plain = urls.map((url) => {
    const address = new URL(url, self.location.href);
    address.search = address.hash = "";
    return address.href;
  });
  const hrefs = [...new Set(plain)].filter((href) => timetableOf(href));
  // The index first: a station's file is kept only beside the index of its build.
  hrefs.sort((a, b) => Number(b.endsWith("/index.json")) - Number(a.endsWith("/index.json")));
  const cache = await caches.open(STATIONS);
  for (const href of hrefs) {
    if (await cache.match(href)) continue;
    await keepTimetable(href, await fetch(href)).catch(() => {});
  }
}

self.addEventListener("message", (event) => {
  // The page found this worker still waiting.
  if (event.data === "skip") return void self.skipWaiting();
  if (Array.isArray(event.data?.fetched)) return void event.waitUntil(keepFetched(event.data.fetched));
  const href = event.data && event.data.keep && new URL(event.data.keep, self.location.href).href;
  if (!stationLists.has(href)) return;
  event.waitUntil(
    caches.match(href, { cacheName: STATIONS }).then((hit) => hit || refreshStations(href)).catch(() => {}),
  );
});

/* Timetable files: newest first, since files from two builds must not mix; saved copy when offline. */
const TIMETABLES = ["./njt/", "./bayarea/bart/", "./bayarea/caltrain/", "./bayarea/muni/"].map((f) => new URL(f, self.location.href).href);
/** The folder of the timetable a file belongs to. Its station list is kept like the other regions' lists. */
const timetableOf = (href) => (stationLists.has(href) ? undefined : TIMETABLES.find((folder) => href.startsWith(folder)));

const TIMETABLE_WAIT_MS = 2000;

/* Offline files must all come from one build, and a whole set is replaced only by a whole set. */
async function keepTimetable(href, response) {
  const folder = timetableOf(href);
  const index = folder + "index.json";
  const body = await readJson(response, href === index ? isTimetableIndex : isTimetableStation);
  if (!body) return;
  const cache = await caches.open(STATIONS);
  const saved = await cache.match(index);
  const build = saved && (await saved.clone().json()).build;
  if (href !== index) {
    if (build === body.build) await cache.put(href, response.clone());
    return;
  }
  if (build !== undefined && build !== body.build) {
    // A newer build: fetch every saved station file again first. Any failure leaves the old set as it was.
    const held = (await cache.keys()).map((key) => key.url).filter((url) => timetableOf(url) === folder && url !== index);
    const gone = [];
    const fresh = await Promise.all(
      held.map(async (url) => {
        const reply = await fetch(url, { cache: "no-cache" });
        // A station the new build no longer has, such as one with trains only in some seasons.
        if (reply.status === 404 || reply.status === 410) return void gone.push(url);
        const file = await readJson(reply, isTimetableStation);
        if (!file || file.build !== body.build) throw new Error("incomplete");
        return [url, reply];
      }),
    );
    // Every one gone at once is a site half published, not stations that have closed.
    if (gone.length > 1 && gone.length === held.length) throw new Error("incomplete");
    for (const entry of fresh) if (entry) await cache.put(...entry);
    for (const url of gone) await cache.delete(url);
  }
  await cache.put(href, response.clone());
}

/*
 * A page that got two builds, such as the older saved index with the newer file of a station that is not saved, asks
 * again with "fresh". That is answered with what the server has now.
 */
/** An index whose last day is over, with a day to spare for the trains after midnight and the time zones. */
const ended = (index) => typeof index.lastDate === "string" && index.lastDate < new Date(Date.now() - 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");

async function timetable(event, href) {
  const { request } = event;
  const fresh = new URL(request.url).searchParams.has("fresh");
  const saved = () => savedCopy(href, STATIONS);
  const network = fetch(request).then(async (response) => {
    const index = href === timetableOf(href) + "index.json";
    const keep = keepTimetable(href, response.clone()).catch(() => {});
    event.waitUntil(keep);
    await keep;
    // While the newer set cannot be had whole, this visit goes on with the older one.
    const held = !fresh && (await saved());
    const older = held && (await readJson(held.clone(), index ? isTimetableIndex : isTimetableStation));
    if (!older) return response;
    const newer = await readJson(response.clone(), index ? isTimetableIndex : isTimetableStation);
    // An error page or a damaged file: the saved copy is better.
    if (!newer) return held;
    // Never a timetable that has ended while there is a newer one.
    return newer.build !== older.build && !ended(older) ? held : response;
  });
  try {
    const first = await (fresh ? network : Promise.race([network, new Promise((resolve) => setTimeout(resolve, TIMETABLE_WAIT_MS))]));
    if (first && first.ok) return first;
    // Slow, or an error page: the saved copy, if there is one.
    return (await saved()) || first || (await network);
  } catch (error) {
    const hit = await saved();
    if (hit) return hit;
    throw error;
  }
}

/* A saved copy, or nothing: saved files that cannot be read must not keep the network's from being used. */
const savedCopy = (href, cacheName) => caches.match(href, { cacheName }).catch(() => undefined);

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  url.search = "";
  url.hash = "";
  if (request.mode === "navigate") {
    const home = url.href === new URL("./", self.location.href).href || url.href === INDEX;
    if (home) event.respondWith(page(request));
  } else if (timetableOf(url.href)) {
    event.respondWith(timetable(event, url.href));
  } else if (stationLists.has(url.href)) {
    // Saved copy at once, newer one for next time.
    const update = refreshStations(url.href);
    event.waitUntil(update.catch(() => {}));
    event.respondWith(savedCopy(url.href, STATIONS).then((hit) => hit || update.then((r) => r.clone())));
  } else if (urls.has(url.href)) {
    event.respondWith(savedCopy(url.href, CACHE).then((hit) => hit || fetch(request)));
  }
});

/*
 * The page comes from the same saved version as its files, so a half-reachable new version cannot
 * leave it stuck at "Starting…". A new deploy installs beside it and is there on the next open.
 */
async function page(request) {
  return (await savedCopy(INDEX, CACHE)) || fetch(request);
}

# Train Time Worker

Fetches feeds that browsers cannot or may not call directly: the subway's, which it passes on as they are, and PATH, Singapore, the San Francisco Bay Area and later live NJ Transit in the shape of
`packages/shared/src/contract.ts`. PATH needs no key and has an off switch, `PATH_LIVE`. Singapore needs LTA's free key; without it, its stations answer
`not_configured`.

- `GET /v1/departures?stations=path:NWK,path:HOB`: up to 6 IDs, one result each, in order. Bad IDs give `unknown_station`.
  Bad requests give HTTP 400 with `missing_stations` or `too_many_stations`.
  Ask for each system by itself: of the systems that use shared objects (NJ Transit, BART, Muni, Caltrain), a request answers only the first, and the others
  with `upstream_unavailable`.
- `GET /v1/subway-feeds?feeds=ace,g`: the MTA's subway feeds, passed on unread for the phone to decode. Names are `ace`, `bdfm`, `g`, `jz`, `l`, `main`,
  `nqrw` and `si`, sorted and without repeats, or it answers HTTP 400 `bad_feeds`. The reply is one line of JSON and then the feeds
  (`packages/providers/src/relay.ts` has both ends). A feed that failed is marked `error` and does not hold back the others. `after=<milliseconds>` asks for a
  copy newer than the one received then.
- `GET /health`: shows that the Worker is running. It does not test the upstream feeds.

A website that is not in `ALLOWED_ORIGINS` gets 403. Clients that send no `Origin`, such as an Android widget, are let in. Images,
frames and links on other websites send none either, but browsers mark them (`Sec-Fetch-Mode`), so they get 403 too.
A client that asks too often gets 429.

## One station, ready made: `/v1/board`
For the Android app's widget and "Follow this station", which run without the web page.

`GET /v1/board?stations=subway:127,subway:725`: all station IDs of **one** place, 1 to 6, as the app has them when the rider switches the widget or the
following on. Save them with the place's name and region. The name is not in the answer: the app makes it from its station lists, and the Worker has no names for
NJ Transit and Muni. `&direction=Uptown` leaves only the rows with that `direction`; take the name from an earlier answer.

```json
{ "v": 1, "at": 1798458100, "status": "partly", "dataAt": 1798458075, "oldAt": 1798458195, "until": 1798459100, "missing": ["7"], "more": true,
  "rows": [
    { "system": "subway", "line": "A", "color": "0062CF", "textColor": "FFFFFF", "to": "Inwood-207 St", "direction": "Uptown", "from": "Port Authority",
      "times": [{ "at": 1798458160, "live": true }, { "at": 1798458700, "live": false }, { "at": 1798459100, "live": true, "state": "cancelled" }] }] }
```

| Field | Meaning |
|---|---|
| `v` | 1. New fields may be added, so ignore unknown ones. A change that would break a reader gets `/v2/board`, and 1 goes on for old apps |
| `at` | The server's time in Unix seconds, as are all times, read when the answer is made. `at` minus the phone's clock is the phone's error: count minutes with it |
| `status` | `ok`; `partly`: some trains may be missing, see `missing`, or a station of the place no longer exists or is not set up; `old`: live times are old; `unavailable`: no answer from the operator; `unsupported`: no times exist here (MRT) or the system is not set up, so do not offer a retry; `unknown`: the station is no longer listed |
| `dataAt` | "As of": the age of the oldest live data. Left out if all times are from a timetable: then say "timetable" |
| `oldAt` | From then on, call live times old if no newer answer came. Left out together with `dataAt` |
| `missing` | Lines without times, or a system's name if it did not answer at all. Can be left out with `partly`: then it is not known which trains are missing |
| `otherLines` | `true` if the feed of a line that does not usually stop here could not be read, so a train that is rerouted here could be missing. The app does not tell riders |
| `coveredUntil` | The timetable ends here, and nothing is known after it |
| `until` | The last running time of the row that runs out first. After it a line can be without times although it runs, so **never say "No trains listed" then**, but that the times have passed. Left out if no row has a running time ahead, as when the only train is late: then nothing is promised |
| `more` | There are more rows than these |
| `rows` | One per line, destination and direction, at most 12, the soonest first, and at equal times always in the same order. The first running train of every direction is among them. **Empty with `ok`: "No trains listed"** |
| `color`, `textColor` | For the badge, as in the app. Left out for buses, whose badge follows the theme |
| `direction` | Only if known |
| `from` | The part of a large station where the row leaves, which the app shows as "at Port Authority". Only if it differs from the place's name. Not known for Muni |
| `old` | On a row, if its live times are old. In a place with several systems the others may not be |
| `times` | The trains of the next hour, but at least 3 if known, and at most 12, in order. `live: false` is a timetable time: say "scheduled" |
| `track`, `load` | In a time, only if known, and for that train alone: show them only beside it. `load` is `seats`, `standing` or `limited` |
| `state` | `cancelled`: never count it as the next train. `delayed`: due more than a minute ago and not gone; show "Delayed" and no minutes |

**What the phone does itself:** leave out times that have passed (30 seconds after them, 60 for the subway and buses; a `delayed` one stays until the next answer).
A time more than 6 hours ahead that is on another day needs its weekday, as in the app: "Mon 5:12 AM", in the place's time zone.
An answer has at most 8 KB, and texts at most 60 characters. After any other answer than 200, or none, keep the last times and say so. Every 503 and 429 has a
`Retry-After`: 503 is `try_again`, or `switched_off` while `BOARDS` is not `on`; 400 is `missing_stations`, `too_many_stations`, `not_one_place` or `bad_direction`. Wait 10 seconds for an answer.
**Send no `Origin`**: such requests have always been let in, within the limits, so nothing was opened for this.

| System | Where the times come from |
|---|---|
| Subway | All eight feeds, read by the app's own code, so rerouted trains are found as in the app |
| PATH, Singapore buses | The same providers as `/v1/departures` |
| NJ Transit, BART, Muni, Caltrain | Their shared objects: live, continued with the timetable that these read from the site. **Without a login or key they give the timetable**, so the phone never has to read its saved file. The app itself still gets `not_configured` from `/v1/departures` and uses its own |
| MRT and LRT | `unsupported`: there are no public train times |

Rows and colors come from the app's own `model.ts` and `badges.ts`. Differences that remain: the app keeps a rerouted train for a while when a feed fails, and asks at other moments.

**Where it runs.** Each region has a shared object that makes these answers, because reading the feeds takes far more than the 10 ms of CPU time that a request to the Worker has. The Worker
only checks the request and passes it on. Measured in Cloudflare's runtime on this project's test machine, for the whole process: Times Sq in the rush hour 185 ms for an object's first answer and
about 27 ms later, BART 27 and 9 ms.
Cloudflare's documentation gives an object 30 seconds of CPU time for each request, but does not say outright that this holds on the free plan. If it does not, the phone gets `try_again`
and keeps its times. See step 11 under Deploy.

**Memory.** An object has 128 MB. The subway's feeds are read once for each 20 seconds and shared by all answers of that time (`held-feeds.ts`), so with 100 requests for Times Sq at once only about
7 MB stay in use. At most 50 answers are in work at a time; more get `try_again`.

**What it costs.** Measured with pretended operators, and with the objects asleep before each request, as with few riders:

| | Requests | Calls to objects | Calls to the operator | Rows written |
|---|---|---|---|---|
| Following for 30 minutes: subway | 60 | 60 | 480, eight small feeds each time, as with the app open | 0 |
| PATH | 60 | 60 | 60 | 0 |
| NJ Transit | 60 | 120 | 31 | 100 |
| BART | 60 | 120 | 60 | 121 |
| Muni | 60 | 120 | 15 | 61 |
| Caltrain | 60 | 120 | 10 | 41 |
| A widget for a day: subway | 48 | 48 | 384 | 0 |
| PATH | 48 | 48 | 48 | 0 |
| NJ Transit | 48 | 96 | 50 | 247 |
| BART | 48 | 96 | 48 | 97 |
| Muni or Caltrain | 48 | 96 | 48 | 193 |

Riders who ask within the same 20 seconds share the calls. The rows are within the daily sums further down, because those follow from the limits on calls and on what the providers save.

**Widgets cannot starve the app.** Each region answers 10,000 boards a day, about 200 widgets, and 1,000 for one client; the object counts them in memory, which only sleeps when hardly anybody asks.
One client gets 30 a minute from an instance. Of NJ Transit's calls, widgets can use the first two thirds of the key's day, and one client's half of its share; after that they get boards
that are already held, or the timetable, and leave the next call to the app. A person's app and widget count as one client.

The answers of a full day in all three regions make at most 70,000 of the 100,000 object calls: 20,000 for New York, 10,000 for Singapore and 40,000 for the Bay Area, if every place had all its systems. Refusals
come on top, but each instance of the Worker remembers one until its `Retry-After`, an hour: so one object call an hour for each instance and region, and one for each client that used up its 1,000.

What this does not prevent: **ten addresses can use up a region's 10,000 boards**, and then its widgets keep their old times until the day is over. The Worker's own 100,000 requests cannot be protected
either, because a refused request counts too.

**The rider's privacy.** Here the server gets the IDs of the station, for the subway too, where the app itself only asks for groups of lines. This happens only after a rider switches on a widget or
the following. Nothing about it is stored or logged, and the object gets a hash of the address, not the address.

**The MTA's terms.** They could not be opened from here. As quoted by a web search on 28 December 2026, they say: "You will not modify or delete any of the data. You may, however, create an app that uses some but not all of
the data", and that the data must come from a server that is not the MTA's. This answer picks trains and passes their times on unchanged, which seems to fit. **Read them at the source before release**:
mta.info/developers/terms-and-conditions.

## Limits, and what they do not guarantee
Cloudflare can run several instances of the Worker, in several places, and restart them at any time.

| Limit | Value | Counted per |
|---|---|---|
| Reuse of a PATH reply | 20 s | instance |
| Refreshes of one URL at a time | 1 | instance |
| Wait before repeating a failed call | 10 s, or `Retry-After` up to 3 minutes for PATH | instance |
| Pause of a whole system after a 429 | 60 s, or `Retry-After` up to the same limit | instance |
| PATH calls | 10 a minute | instance |
| Reuse of a subway feed | 20 s, or 2 s for a phone that already has that copy | instance |
| Subway feed calls | 120 a minute, 60 for one client | instance |
| Reuse of a Singapore reply | buses 20 s, train alerts 60 s, crowding 5 minutes | instance |
| Singapore calls | buses 600 a minute (120 for one client), trains 100 | instance |
| Pause of all systems with the same key, after 401 or 403 | 5 minutes | instance |
| BART, Muni and Caltrain calls | one every 30 s, 120 s and 180 s, for all riders | shared object, so everywhere |
| Subway requests from one client | 40 a minute, about ten riders, since a reply that is not read stays in memory | instance |
| Requests from one client | 120 a minute | instance |
| Upstream calls one client may cause, per system | `maxCallsPerClient` a minute; an IPv6 /48 is one client if the system has a key | instance |
| The same for a key that all riders share | `maxDailyCallsPerClient` | shared object, so everywhere |
| Requests from one client, by Cloudflare's rate limiter | about 120 a minute | Cloudflare location |

**The free plan stops at 100,000 requests a day** for all systems together, until midnight UTC. One script sending just over one a second
uses that up, which is within the limit for one client, and the origin list does not stop scripts. Requests refused here have still run the Worker, so assume that they
count too (Cloudflare's documentation could not be checked while writing this). The client limit protects the upstream feeds and
keeps refusals cheap, about 0.02 ms of CPU, but **it cannot protect the daily total**. Only something in front of the Worker
could, such as a Cloudflare firewall rule, which needs your own domain instead of `workers.dev`. When the limit is reached, live times
stop for every system, the subway too. Only the timetables in the web app still work.

**Shared objects have two daily limits of their own on the free plan**, according to Cloudflare's documentation, until midnight UTC for all objects together:
- 100,000 requests. A request from the app makes at most one call to an object, so the Worker's own limit is reached first. Only `/v1/board` makes more, up to four, and it has limits of its own.
- 13,000 GB-s of active time, about 28 hours at 128 MB. An object is active while a request, a fetch or a timer of its own is under
  way. Quiet seconds do not count: "Durable Objects that are idle and eligible for hibernation are not billed for duration, even before the runtime has hibernated
  them." So leave no timer running after an answer; `AbortSignal.timeout` cannot be cancelled. **Look at the duration in Cloudflare's dashboard in the first days**, above all after a long outage, when slow calls keep objects active.

Beyond either, live times of NJ Transit, BART, Muni and Caltrain stop and riders get the timetable. The subway, PATH and Singapore do not use objects and go on. Widgets stop everywhere and keep their last times.

- So the total sent upstream can be a multiple of these numbers. **There is no global or daily limit.** A system whose key has a
  strict quota must count it in a shared object (below).
- Per-minute counts restart each minute, so a burst across the boundary can reach twice the number.
- While upstream is failing or being refreshed, a reply up to 2 minutes old is reused. `feedUpdatedAt` still gives its true age.
- `ALLOWED_ORIGINS` stops other websites, not scripts, which can send any `Origin` or none.
- The free plan allows 10 ms of CPU per request. Measured in Node, on a busy machine: PATH took about 4.5 ms for an instance's first request, six bus stops
  with 30 services each about 7 ms, or about 2.5 ms once cached, and six train stations about 5.5 ms. Cloudflare itself has not been measured: check
  the CPU time in its dashboard after deploying.
- **Subway feeds.** All eight are 376 KB, or 76 KB as Cloudflare should send them, because its documentation lists `application/x-protobuf` as compressed. Check
  that after deploying: the reply should have a `Content-Encoding`. Look for "exceeded memory" in the dashboard's errors too: an instance has 128 MB for all its
  requests, and many slow readers of the full reply at once could use it up. The next step would then be to send all riders the one
  cached copy of each feed, instead of a copy each. Cloudflare opens only about six connections at a time for each request, so with
  an empty cache two of the eight feeds wait for others. CPU in Node: 1.8 ms for one feed and 5.7 ms for all eight on an instance's first
  request, later 1.1 and 2.9 ms with a refresh, or 0.6 and 1.5 ms without.
- **Riders a day.** While open, the app asks every 30 seconds, once for each system at the place shown. A visit of 15 minutes is then about 30 requests for one
  system and 90 for three (such as subway, PATH and NJ Transit). So 100,000 requests are about 3,300 such visits a day with one system, or 1,100 with three. A
  rider with the app open for two hours makes 240 to 720 requests, so 140 to 420 of those use up the day.
- The client limits allow 20 riders behind one address at a place with three systems, but only about ten for the subway. Phones on one mobile network can share an address.
- Failures are logged as a system and a status only, each kind at most once a minute. 401 or 403 suggests a bad key; 5xx, `timeout` or `network_error`, an outage.

## Run it locally
Run `npm ci` in the repository root, which installs the pinned Wrangler. It needs Node 22.19 or later. Then, in `packages/worker`:

    npx wrangler dev
    curl "http://localhost:8787/v1/departures?stations=path:NWK"

## Deploy (owner only)
1. Run `npm ci` in the repository root, then `cd packages/worker`.
2. In `wrangler.jsonc`, set `ALLOWED_ORIGINS` to the web app's address and the Android app's, separated by a comma:
   `https://your-name.github.io,https://localhost`. No path and no trailing slash.
   Check your account's `workers.dev` name too: it becomes part of the public address.
3. Run `npx wrangler login`, then `npx wrangler deploy`. It prints the address, such as `https://train-time.<account>.workers.dev`.
4. Check it: open `<address>/health`, then `<address>/v1/subway-feeds?feeds=si`, which downloads a small file.
   If that is empty after its first line, run `npx wrangler tail` and repeat it to see the status.
   Then check PATH: `<address>/v1/departures?stations=path:NWK`.
   PATH's live times come from the feed that its own website uses; no published terms were found. To turn them off, set `PATH_LIVE`
   to `off` in `wrangler.jsonc` and deploy again. PATH stations then answer `not_configured`, and nothing more is sent to PATH.
5. Put the address in the web app's settings.
6. For Singapore, get a free account key from LTA DataMall, then run `npx wrangler secret put LTA_ACCOUNT_KEY` and paste the key when it asks.
   It takes effect at once. Check `<address>/v1/departures?stations=sgbus:83139,sgrail:NS24`: the first should be `ok` and the second `info`.
   `not_configured` means that the key is not set. In `npx wrangler tail`, status 401 or `malformed_key` means that it is wrong.
   While the key is refused, nothing more is sent to LTA for five minutes. A new key works at once, because it starts new instances.
7. On the first day with Singapore, check how long requests for six train stations take. They can need 12 calls, and Cloudflare runs only about 6 at
   once for each request, so the others may have to wait in line.

8. For live NJ Transit, once its developer registration is approved: add `"TIMETABLE_URL": "<web app's address>/<folder that holds the NJ Transit index.json>"`
   to `vars` in `wrangler.jsonc` and deploy. Then run `npx wrangler secret put NJT_USERNAME` and `npx wrangler secret put NJT_PASSWORD`.
   Check `<address>/v1/departures?stations=njt:105`: trains should have the source `live`. If they are all `scheduled`, `npx wrangler tail` shows a word such as
   `login_failed`.

9. For the San Francisco Bay Area: add `"BAYAREA_TIMETABLE_URL": "<web app's address>/<folder that holds the folders bart, caltrain and muni>"` to `vars` in
   `wrangler.jsonc` and deploy. BART then works without a key. Check `<address>/v1/departures?stations=bart:EMBR`: trains should have the source `live`.
10. For live Muni and Caltrain, get a free token from 511.org, then run `npx wrangler secret put API_511_KEY`. **No real reply from 511.org has been seen
   yet**, so compare the first ones with the signs: `<address>/v1/departures?stations=caltrain:palo_alto`, and a Muni station from the published
   `muni/stations.json`. In `npx wrangler tail`, `too_large` means that Muni's feed is over 6 MiB, `network_error` that it did not come within 6 seconds,
   `unreadable` or `unusable` that its format is not as expected, and 401 that the key is wrong.
   **Watch the CPU time.** Reading Muni's feed is the largest piece of work here: in Node about 20 ms for 1 MB and 100 ms for 6 MB. It is not certain that the free
   plan allows this in an object. If not, `npx wrangler tail`, or the Worker's errors in Cloudflare's dashboard, show
   something like `exceeded CPU` every two minutes, and Caltrain can suffer too, as it shares
   the object. Then set `MUNI_LIVE` to `off` in `wrangler.jsonc` and deploy: Muni uses the timetable, and Caltrain stays live.
   To turn both off, run `npx wrangler secret delete API_511_KEY`. The app then uses its own timetable.
11. Widgets and followed stations are off until `BOARDS` is `on` in `wrangler.jsonc`. **Read the MTA's terms first** (see "The MTA's terms" above). Then set it, deploy, and open
   `<address>/v1/board?stations=subway:127,subway:725,subway:902,subway:R16,subway:A27` (Times Sq), a few times and again after a minute.
   It should give `"status":"ok"` with rows. **In the first days, watch the errors of the objects (`SharedSystem`) in Cloudflare's dashboard for `exceededCpu`.** If it appears, the
   free plan does not give objects the documented 30 seconds. Widgets then keep old times, and the app itself is not affected for the subway, PATH and Singapore.
   To switch them off, for this or if the MTA objects, set `BOARDS` to `off` and deploy: phones then get a refusal that costs no object call, and keep their last times.

If Cloudflare refuses the `ratelimits` setting on your plan, delete that line from `wrangler.jsonc`. The Worker's own limit still applies.
`npx wrangler rollback` returns to the previous version.

## Add another system
Write a `Provider` and add an entry to `createSystems` in `src/systems.ts`, where each setting is explained. Everything the provider
sends through `ctx.fetch` is held to the entry's budget, time limit and a 1 MiB reply size.
- GETs are cached by URL, so send the same headers every time. Other methods are not cached.
- `cacheSeconds` can be a function of the URL, for example `(url) => (url.includes("/v3/BusArrival") ? 20 : 60)`.
- Cached replies keep upstream's `Date` and `Age` headers. If the feed has no time of its own, take `feedUpdatedAt` from it.
- For a system with a key, set `keyName`. Systems with the same key are then paused together when it is refused or over its limit.
- `station(id)` must return undefined for stops that do not exist: it is what keeps made-up codes from reaching upstream.
- Store a key with `npx wrangler secret put NAME`, never in `wrangler.jsonc`, and add it to `Env` as optional. While it is missing,
  leave `provider` out: the system's stations answer `not_configured` and the others still work.
- Replies over 1 MiB fail as `too_large`. `maxReplyBytes` changes that: up to 4 MiB here, as replies are cached, and up to 8 MiB in `SHARED`. The error's `reason` is `too_large`.
- Send the key in a header or a POST body, not in the URL. Redirects are then not followed.

### When all riders share one limited key
NJ Transit allows few logins and a fixed number of calls a day. Worker instances cannot count together, so such a provider runs in a
Durable Object (`src/shared.ts`), one per system. Add its constructor to `SHARED`, which runs once, and in `createSystems` use the
object only when all its settings are there. NJ Transit's entry shows how. It stays off until
`NJT_USERNAME`, `NJT_PASSWORD` and `TIMETABLE_URL` are all set.

BART, Muni and Caltrain run in objects too, as one call there serves all riders. Muni and Caltrain use the same 511.org key, so they have the same
`keyName` and **share one object**. Each keeps its own counts and stored values, and only `store.keyPause` is common: when 511.org says to one that there were too
many requests, the other stops as well, also after a restart. 511.org allows 60 requests an hour. Theirs together are at most 52 in any 60 minutes.
Their `maxDailyCallsPerClient` is `"all"`, as one call serves everybody: clients are not counted.

**Their writes.** One for each call to count it. BART saves each reply, one more. Muni and Caltrain save three: before the call, for the hour, and the result. On
a day of 25 hours that is at most 3,000 x 2 = 6,000 for BART, 750 x 4 = 3,000 for Muni and 500 x 4 = 2,000 for Caltrain: **11,000 together**. An object sleeps
after seconds without riders. The saved replies are used after that, so the times between calls hold also then.

511.org takes its key only in the address, so no address may ever be logged, and redirects are not followed.

Until then its stations answer `not_configured` and the app uses its own timetable. The Worker does not
serve the timetable itself: a first request for six stations took 11 to 13 ms of CPU, over the free plan's 10 ms.

- Calls made inside the object have a time limit, a size limit and the redirect rule, but not this Worker's cache or budgets. The entry's
  `maxCallsPerMinute` and `maxCallsPerClient` do nothing there.
- **The object counts every call itself**, in `ctx.fetch`, just before it is made: for the client that causes it and for the key. The day starts at
  midnight in `timeZone`. If a call may not be made, `ctx.fetch` rejects with an error named `CallRefused`, whose `reason` is `client_share`
  (this rider's client has used `maxDailyCallsPerClient`), `daily_limit` (the key has used `maxDailyCalls`) or `not_counted` (storage failed).
- A refusal is not a failure of the operator. The provider must not cache it, count it or pause for it. After `client_share`, riders who wait for
  the same board must try again with their own `ctx.fetch`. The refused rider still gets boards already held. A test in
  `test/shared.test.ts` shows a provider that does this.
- For a login, first `store.reserve("login", day, max)`, then `store.loginFetch`, which counts for the key but not for the rider.
- `store.plainFetch` counts nothing. It is only for downloading files that are not the operator's, such as the app's own timetable. Riders who need
  the same file at once share one download.
- Everyone behind one address shares one share, such as phones on one mobile network, and so does an IPv6 /48. It does not stop someone with
  many addresses: with a tenth of the key each, ten can use it all.
- The object gets a hash of the client's address. It saves only a number from 0 to 65,535, made from that and a secret of its own, and a count.
  The provider gets the number as `ctx.client`, to judge demand by people instead of requests. It must not log or save it.
- **Writes.** The free plan allows 100,000 rows written a day for the whole account, according to Cloudflare's documentation, and objects stop working beyond
  that until midnight UTC. All objects of the account share them. A call costs at most two, one for the client and one for the key. What the provider saves comes on
  top: up to 27,400 for NJ Transit, and part of the 11,000 for the Bay Area. There is no room for another system that saves much: measure it first. Requests that cause no call write nothing, nor do calls that are refused because the day is used up.

  | The worst day, midnight to midnight UTC | Writes |
  |---|---|
  | NJ Transit: 4 clients every 5 seconds, with the object restarting each time and every second answer failing | 81,623 |
  | BART, Muni and Caltrain, with all that they save (see above) | 11,000 |
  | Sum, which leaves 7,377 | 92,623 |

  The first row was measured by running the Worker and the provider with a pretended NJ Transit and pretended storage, its own 27,400 writes included. It is more
  than can be expected, as an object is only dropped after ten quiet seconds. At that pace, every 10 seconds, the most was 72,508, with 4 clients, good answers, and all trains
  cancelled and changing. NJ Transit's day ends at midnight in New York, so a UTC day holds parts of two.
  In ordinary use one rider who asks every 30 seconds all day costs about 4,600, and a busy day without restarts under 40,000.
- **Past 100,000 writes** nothing can be counted, so no call is made. Riders get the timetable, the log says `store_failed`, and live times come back by themselves
  after midnight UTC.
- **Restarts.** An object is dropped after ten seconds without a request, which was confirmed in Cloudflare's own runtime, and forgets what is not saved. The app asks every 30 seconds, so with few riders every
  request meets a new object: save what matters, and test a provider with a restart before every request. Every call is saved before it is made, and some are
  saved ahead: as many as the object has made since it started, and at most ten. So a restart can never allow more calls than the limit, and at most
  half of what is counted was not used. One exception: when the key has made over 10,000 calls in a day, the first call of a client with none saved is only counted for the
  key, not for the client.
- `store.callsToday()` gives the key's count for a provider that spreads its calls over the day. After a restart it can be up to twice too high, never too low.
- `store.reserve(kind, period, max)` counts a use of an allowance and says whether it was within it. The period is a day
  ("20261227") or an hour ("2026122717"). It is safe with simultaneous requests and restarts, and
  rejects a limit that is not a whole number and a period more than a day ahead. If upstream counts a rolling hour instead of
  clock hours, use half the allowance, as two full ones could fall next to each other. Call it just before each login, and do not go ahead if it returns false or rejects.
- Give the entry a `deadlineMs` a little longer than the provider's own.
- The object exists only once a system uses it, so the Worker deploys and works without any login.
- PATH has no quota and Singapore's LTA allows 10 million calls a day, more than 100,000 free requests can cause (at most about 12
  each), so neither needs a shared count on the free plan.

### What a provider with a key must prove
Each point needs a test before the system is switched on.

Every system with a key:
- The key is only in a header or a POST body, and never in a log, an error or an answer.
- Without the key, only that system is off.

NJ Transit:
- No single client can use up the calls or the logins.
- It calls `reserve()` before every login, and makes none if that refuses or rejects.
- `CallRefused` is not cached, counted as a failure or passed on to other riders.
- It writes to storage less than 28,000 times on its worst day. See the table of writes above.
- A login that failed or hangs is forgotten, so the next request can try again.
- Every request to NJ Transit goes through `ctx.fetch`: only those are counted. Logins go through `store.loginFetch`.
- Its total time, storage included, fits the entry's `deadlineMs`.
- An expired token, a refused login, an error sent with status 200 and a used-up quota never look like "no trains".

Singapore:
- `station()` checks the full list of stops, not just the format.
- `maxCallsPerMinute` and `maxCallsPerClient` fit the key's limit.
- `isUsable` rejects errors sent with status 200.

**Singapore on a paid plan.** LTA's terms allow 10 million calls a day. The free plan's 100,000 requests cannot reach that, but a paid plan has no such stop,
so LTA's calls need a shared daily count first.

Before moving to a paid plan, add a shared daily cap for every system with a key. The places for it exist: all calls pass through `call()`
in `src/upstream.ts`, and `reserve()` in one `SharedSystem` object can count per system and day. `call()` would ask it
for permission before each upstream call, and take a failure to answer as a refusal. That costs one object request per upstream call.

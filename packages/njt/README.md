# @train-time/njt

NJ Transit rail departures: the published timetable now, and live data once the owner has a developer key.

```ts
import { createNjtTimetableProvider, httpTimetable, njtLine, STATION_CODES } from "@train-time/njt";
const njt = createNjtTimetableProvider({ load: httpTimetable("/train-time/njt") }); // folder holding index.json
```

- Every departure from this provider is `scheduled`. Delays and cancellations are not known, and the app must say so.
- `Departure.route` is a rider badge such as `NJCL`. `njtLine()` gives the full name and colours, and also accepts the
  timetable codes in `stations.json` (`NJCLL`) and the live feed's codes (`NC`).
- `feedUpdatedAt` is when the timetable was built, not when it was fetched.

## What a result holds

- Every train in the next two hours, and at least the next three of each line and destination, if they run within 24 hours.
  The three are counted from now. **After two hours the list has gaps**, so do not present it as every train. The longest today is 61 trains; at 100 it is cut, and `coveredUntil` is the last one's time.
- `coveredUntil` is also set when the timetable ends within 24 hours. If it has passed, the timetable has ended: the
  result is `ok` with only the last night's remaining trains, or none.
- An empty list means that the published timetable has no trains for 24 hours, as at several stations at weekends. That is
  not proof that none run: event and other extra trains are not in it. With `coveredUntil` it means less still.
- Meadowlands always has `incomplete: true`, because it is served by event trains, which the timetable leaves out.
- A mismatched, damaged or not yet started timetable, or a date in it without service, is `upstream_unavailable`.
- Files are kept for an hour. If the index and a station file come from different builds, the index is loaded again past any
  cache, then the station file if that did not help. For a build that has just appeared this may repeat every 15 seconds,
  so publishing a new timetable is felt for seconds at most; after five minutes, every five minutes. A station already
  loaded keeps its whole old timetable meanwhile. Files from two builds are never combined.
- When the timetable has ended or the index is damaged, only the index is loaded again, at most every five minutes.
- Requests made at the same time share one reload. So keep one provider for as long as a browser tab or Durable Object lives,
  but in a plain Worker make one per request: there, a request may not wait for another's download.
- A train the timetable lists under two numbers is shown once.
- Only stations in `STATION_CODES` are known, by the part of the ID after `njt:`. Others are `unknown_station` and cause
  no download, so a new station needs a line there. A test fails until it has one.

## Where to run it

In the browser: NJ Transit then works before anything is deployed to Cloudflare. In the Worker, use the published web
app's address and a shorter timeout, `httpTimetable("https://<app>/njt", 2500)`.

| At 17:30 on a weekday | Trains | JSON | Processor time |
|---|---|---|---|
| New York Penn | 42 | 5.5 KB | 0.15 ms |
| Newark Penn | 47 | 6.3 KB | 0.2 ms |
| Secaucus Upper | 59 | 7.9 KB | 0.25 ms |
| Six busy stations together | 285 | 37 KB | 1.1 ms (1.5 ms when the files are new) |

Measured in Node on a fast machine after warm-up, with files already read from disk.

## Live mode

```ts
import { createNjtLiveProvider } from "@train-time/njt/live"; // Worker only
const live = createNjtLiveProvider({ username, password, load, store, onProblem });
```

Create it once inside one Durable Object, not per request. All riders share one key, whose limits are counted per account.
Without a username, a password and a store with `reserve`, `callsToday` and `loginFetch`, it answers from the timetable.

### The store

`store` is `{ get, put, reserve, callsToday, loginFetch }`; the Worker's `SharedStore` fits.

- **The Worker counts the calls**, for each rider and for the key, inside the `ctx.fetch` it passes. This package only spreads them
  over the day. It asks for the count once, with `callsToday()`, when it starts, and goes on from there. If that fails, no call is made.
- A call may be refused before it is sent, with an error named `CallRefused`. That is not a failure of the feed: nothing is paused
  or remembered. If only that rider's share is used up, others who wait for the same board fetch it themselves.
- `reserve("login", day, max)` counts a login, atomically and before it is made. A store that cannot count atomically, such as KV
  or the Cache API, would break the login limit, and this package cannot detect it. Logins use `loginFetch`, so
  that they do not count for a rider.
- **The timetable must not be loaded with a counting `ctx.fetch`**: its downloads would count as calls to NJ Transit, and a
  rider over their share would lose the timetable too. Use `httpTimetable(url, 15_000, plainFetch)`.
- `usage` holds the token, pauses, stations that worked lately, and how many of the day's calls were let go. Keep it private. It never holds the password. A damaged record, or one from
  another version, is replaced; the counts are separate and still hold.
- `gone` holds the cancelled trains, at most 100 KB. If it cannot be saved it stays in memory, and `store_failed` is reported.
- If the store fails or takes over 2 s, no login or call is made and the timetable is used. Cancellations saved earlier are
  then unknown, so a cancelled train can appear as scheduled until the store works again.
- **A Durable Object is dropped after ten quiet seconds**, and the app asks every 30. So with few riders, every request meets a new object that knows
  only what was saved. What is lost then:
  - After the day's first 10,000 calls, the boards. Until then each station's last one is saved (`board:NY`, about 4 KB) and counts like one in memory: shared for 55
    seconds, and shown for up to two minutes if the next call fails. Beyond that the object is mostly awake.
    Of the 3,000 calls a day that one address may cause, one station every 30 seconds takes 1,440 in a whole day, and six stations use them up in about
    eight hours. After that the address gets the timetable until midnight. That is accepted, as the app stops asking after 15 minutes untouched.
  - Which stations are wanted most (`createDemand`): the pace still holds, but the busiest stations then only come first among those asked for together.
  - Nothing else that matters: the count of calls, those let go, the token, failures, pauses and cancelled trains are saved. Reports about these trains that only
    repeat what is known are saved every five minutes for each station, as they count for ten.
- `reserve` may refuse a day earlier than the last one it counted. If the Worker's clock were ever far ahead, its saved
  counts would have to be deleted by hand.
- **Writes.** Cloudflare's free plan allows 100,000 stored rows a day for the whole account. `gone` is saved at most once a minute
  and `usage` every ten, before a call when more calls were let go than is saved (a tenth of an hour's share is saved ahead, so about ten times an hour), at
  once when a login or a pause changes, when a station has worked and that is not saved from the last half hour, and at most every ten seconds for
  other failures and recoveries. Cloudflare's day starts
  at 19:00 or 20:00 in New York, so it spans two quota days: about 32,000 calls at the pace below. With all of those made and nothing
  failing, a test counts under 200 writes of `usage`; with one failure in ten calls and trains cancelled all the time, another
  gives under 10,000 in all, and with every second answer a refused token it is about 8,500. The boards, at most 10,000 in each quota day, and the Worker's own counting come on top. The price: cancellations from up to a minute before
  the object went to sleep can be forgotten.
- Whoever is asking (`ctx.client`) is kept in memory only, for five minutes, and never stored or reported.

### Limits

One call per station, `getTrainSchedule19Rec` (the next 19 trains, no stop lists).

| Limit | Published | Used here |
|---|---|---|
| Data requests a day | 40,000 (official) | 30,000 |
| Logins a day | 10 (official), 5 (client library) | 4, the last kept for when a token expires |
| Token life | 24 hours (official) | renewed after 23 |

**Requests.** The day's 30,000 (`maxDailyCalls` in the Worker's `src/shared.ts`, and the same default here for the pace) are released hour by hour, most in the two peaks (`src/budget.ts`), and spending can never
get ahead of that. So they last until midnight whatever is asked for, and the evening peak keeps its share.
- Of the calls left over from quiet hours, only one normal hour's worth is kept. So no hour gets more than about twice its share.
- A board is shared by all riders for 55 s, so a station costs about 60 calls an hour, however many riders ask every 30 s. When more stations are watched, refreshes slow down, to at most 2 minutes.
  Nothing older is called live.
- That is about 43 stations at midday, 75 in the peaks, and few at night. If more are asked for, the ten busiest of the
  timetable come first (`BUSIEST`), then the ones that most clients want. The rest get the timetable.
- A client counts once per station in five minutes, and for at most 12 stations besides the ten busiest. Mobile carriers put many
  phones behind one address, so more stations are not refused: they come last, are refreshed only when their board is two
  minutes old, and only from calls that would otherwise be left over in that hour. So one client takes nothing from the
  others, and riders who share its address usually still get live times, unless it asks for nearly
  all stations. Requests without `ctx.client` count as one client.
- One request refreshes at most three boards that could wait.

**Failures.** They count as requests. A failing station is tried again after 25 seconds, so in the app's next round, and then left alone for 1 minute, doubling up to 1 hour, or as long as its
`Retry-After` says (a day at most); for at least 15 minutes after a 429 or limit message, and an hour after a 403.

All stations pause after three failures in a row (1 minute, doubling), or when two stations are refused with a 429, a limit message
(15 minutes, doubling) or a 403 (1 hour). One such refusal pauses them for a minute, as it may be that station's own trouble.
No shared pause is longer than an hour. Nobody can keep live data off by asking for stations that do not work:
- Only stations that worked within an hour of the newest success anywhere count for the others: two failures in a row at most, and
  one if it is a refusal or there is a pause already.
- During a pause, stations whose last answer was good are still tried, one a minute. A failure ends that for the station. One good
  answer ends the pause for all.
- A failure during a pause does not make the pause longer. Only one after its end does, so that after an outage live times are
  usually back in less time than it lasted. Only after refusals (429 or a limit message) the wait is at least 15 minutes once two
  stations had one.
- In a real outage or with a spent key this costs one call for each station watched, a minute apart.

**Logins.** One refused token proves little. A new login needs refusals from two stations, or repeated ones from a single
station while nothing else works, and each station can cause only one login a day until it works again. After a failed
login the waits are 30 minutes, 2 hours and 6 hours, but 30 seconds if storage failed before the login was sent.

**Answers.**
- When a refresh fails, the last board is used until it is 2 minutes old, with its true time. Then that station falls back
  to the timetable, labelled `scheduled`. An empty live board also falls back.
- Every train on the board is listed. One past its predicted time has `overdue: true` and that time, for as long as the
  board lists it. A board on which every train is long gone counts as failed.
- "in 7 Min" on the board wins over the delay field when they differ by more than two minutes.
- After the last train on a board, the timetable carries on, labelled `scheduled`. A scheduled train that the board should
  list but does not is left out. In the board's last minute that holds only if it lists a train of the same line and destination.
- Cancelled trains carry `cancelled: true`, at their scheduled time. They are remembered, so a later fallback still marks them,
  by train number, or at the station that reported it by time, line and destination, since the feed and the timetable can use
  different numbers after midnight. A train can be cancelled for only part of its route, so each station's own last report
  holds there. But a report that it runs holds for ten minutes only: after that, a cancellation reported elsewhere counts,
  also for stations that have not reported. Once a station that reported it takes it back, it counts only
  while another one has said within the last ten minutes that the train is cancelled, or if one still said so
  more than ten minutes after that.
- If the timetable cannot be loaded, the board is returned with `incomplete: true`.
- Amtrak and SEPTA trains are left out.
- Every answer comes within 7 s (`deadlineMs`): storage and live data get 60% of it, then the timetable is used. A slow refresh
  carries on in the background for the next rider. Replies over 256 KB are not read further.
- The password and token travel only in POST bodies. They are never in a URL, error or problem report, and redirects
  are not followed.

### Known gaps

- After a fallback, delays are unknown: a late train whose scheduled time has passed is not listed.
- A station that reported a cancellation and then failed does not hear that the train was reinstated elsewhere.
- A train cancelled for only part of its route can be marked wrongly at a station without a report of its own from the last ten
  minutes. That is the safer mistake: otherwise a cancelled train would look normal there for hours.
- A cancelled row without a train number cannot be matched to the timetable.
- The timetable does not separate the Main and Bergen County lines (`M/B`); the live feed appears to.

## No NJ Transit data in this package

The tests use a made-up timetable (`test/made-up.ts`) and made-up live answers. Two tests also check a timetable built by
`packages/data`, and are skipped without one. The exception is `src/station-codes.ts`, copied from a public page until it can be
replaced: with a login, `check-live` matches the API's official list by name and prints the new lines.
Never state or imply that this data is accurate, complete or up to date.

## Sources (read 2026-12-27)

| What | Source | Standing |
|---|---|---|
| Endpoints, form fields, answer fields | https://raildata.njtransit.com/swagger/index.html | Official, read directly. All values are strings; formats are not described. |
| 40,000 requests, 10 logins, reset "after midnight" | [RailData API V2.1 PDF](https://developer.njtransit.com/registration/files/NJTRANSIT_RailData_API_V2_1.pdf) | Official, but **seen only as search excerpts**: that host was blocked for the builder. |
| Token valid for 24 hours | [Developer portal reference](https://developer.njtransit.com/registration/appdoc?app=RailData) | As above. |
| Station codes | `dvStations` list inside https://www.njtransit.com/dv-to | Official page, read directly. All 165 stations matched by name, nine by hand. |
| Date format, "Invalid token.", line codes, 5 logins, track translations | https://github.com/jtarrio/raildata (Apache-2.0) | Third party. Facts only, no code copied. |

The nine matched by hand: 30th St. Phl., Broadway, Egg Harbor, Middletown NY, Newark Airport, Point Pleasant, Ramsey,
and both Secaucus levels.

### Unverified until there is a key

- Every live test uses made-up answers in the official shape. No real answer has been seen.
- That the page's station codes are the API's `STATION_2CHAR` values. A board for another code is rejected.
- The words in `STATUS`. Anything containing "cancel" or "annul" counts as cancelled. These were seen on NJ Transit's
  public boards: blank, "in N Min", "BOARDING", "All Aboard", "ALL ABOARD", "Delayed", "CANCELLED". The API may differ.
- That `SEC_LATE` is seconds after `SCHED_DEP_DATE`, and that times are New York time.
- That the quota day ends at New York midnight, and how a spent quota is reported.
- Track values. Those that the third-party library translates (Secaucus Lower 1-4, Newark Airport 0, Metropark 2,
  MSU B) are left out rather than risk a wrong platform.
- Crowding (`CAPACITY`) is ignored: its scale is not documented.

For the first day with a key:
- `check-live` prints how long NJ Transit takes for a board. If that is often over 3 s, raise the default of `timeoutMs` in
  `src/rail-data.ts` from 4,000 to 5,500, or no board might ever arrive. The first rider then gets the timetable and the next round the
  board. For more than that, `CALL_TIMEOUT_MS` (6 s) in `packages/worker/src/shared.ts` has to go up first, and stay above it.
- A rider with six stations open costs about 360 calls an hour of the day's 30,000 and of the 3,000 that one address may cause.

With a key, `npm run check-live -w @train-time/njt -- --contact-real-api NY` prints what is needed to settle most of this. It asks for the
username and password and stores nothing. Without the flag it refuses to run. Never give it a made-up login. It uses one login and four requests, and may end the token the live service is
using.

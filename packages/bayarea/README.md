# San Francisco Bay Area: BART, Muni and Caltrain

Stations, timetables and providers for BART, Caltrain, and Muni's light rail, F line and cable cars. No Muni buses yet.
BART was checked against its live service on 27 December 2026.

| | Timetable (browser) | Live (Worker) |
|---|---|---|
| BART | yes, in `data/bart` | yes, no key |
| Caltrain | yes, in `data/caltrain` | needs a 511.org key. **Never run against a real reply** |
| Muni | yes, but its files are built when the site is published and never committed | needs a 511.org key. **Never run against a real reply** |

```ts
import { createTimetableProvider, httpTimetable } from "@train-time/bayarea";                 // browser
import { createBartProvider, createCaltrainProvider, createMuniProvider } from "@train-time/bayarea/live"; // Worker
```

A live provider falls back to the timetable by itself, with `source: "scheduled"` and `feedUpdatedAt` set to when the timetable was built.
Without the Worker, the browser's timetable provider gives the same rows.

## Wiring
Each system has a folder with `stations.json`, `index.json`, `stations/<id>.json`, `NOTICE.md` and `stats.json` (for the build only). Publish the
folders side by side, notices included, and give the address of the folder that holds them to `httpTimetable`. **If Muni's folder is missing, leave
Muni out**: no stations, no provider.

All live providers belong in the Worker's shared objects. They keep one copy of the feed for all riders, and riders wait for one request
together, which an ordinary Worker instance may not do.

The entries are in `packages/worker/src/shared.ts`.

- Calls must not be limited per client in any of the three. The providers already limit calls in time, and one call serves everybody. Otherwise a
  client that has used up its share would take the turn of the next call without making it. Muni needs room for 750 calls on the longest day,
  Caltrain 500 and BART 3,000.
- Muni's stations are not in the repository, so the Worker can only check the form of an ID (`muni:` and up to 5 digits). The provider answers
  `unknown_station` for one that is not in the index, and downloads nothing for it.
- BART's feed is fetched at most every 30 s. With a `store`, its last reply is kept while the object sleeps. Log `onProblem`: "unreadable" or "unusable" means that a format changed or a feed froze.
- A live provider answers within about 6 seconds: that is the limit for all timetable files together, and live times take no longer.
- "not_counted" and "daily_limit" mean that the Worker refused a call and nothing was sent. BART's next rider then tries again at once; Muni and Caltrain
  wait for their interval, as each try costs writes.
- If a system's `index.json` is missing and no copy is held, it is not looked for again for a minute, and no agency is asked for live times.
- `station(id)`: look the ID up in the system's `stations.json`.
- Without a key or a store, Caltrain and Muni answer from the timetable and send nothing.

**The 511.org key** allows 60 requests an hour, for all riders together.
- Muni is asked at most every 2 minutes and Caltrain every 3, also after a restart. That is at most 31 and 21 in any 60 minutes, 52 together.
- The time of a request is stored before it is sent. Each is also counted with `store.reserve("muni", <UTC hour>, 30)`, or 20 for Caltrain. If
  either fails, there is no request.
- Only the system clock tells how much time has passed; on Cloudflare `performance.now()` follows it too. If the clock goes back, a whole interval
  passes first. Each time it jumps ahead, one request can come early. Muni and Caltrain both see each jump, so
  the 52 leave room for 4 in an hour.
- If the store or `keyPause` does not answer within 2 seconds, there is no request, and `store_failed` is reported.
- 511.org's "too many requests" pauses that system for as long as it says, up to an hour. Muni and Caltrain share the key, so pass both the same
  `keyPause` (two functions, to read and to write a time). Without it, the other one learns of the limit with its own next request.
- 511.org takes the key **only in the address**, as far as its documentation says. Redirects are not followed, and no message or state holds the address.
- **The Worker refuses replies over 1 MiB.** Muni's whole feed is about that size at busy times, so it needs a higher limit. This package reads up to 6 MiB
  for it (`MUNI_MAX_BYTES`), and 1 MiB for BART and Caltrain. A feed with more than 300 stops in a trip, 5,000 trips or 100,000 stops is refused.

The app must show `BAY_AREA_ATTRIBUTION` for each system it uses, and `live511` with live Caltrain or Muni times. 511.org wants its notice close to the times.

**Age of live data.** Muni is asked every 2 minutes and Caltrain every 3. The design calls data old after 2 minutes. These two need about 5, or good
data will often be marked old. Live data older than 6 minutes (Muni), 8 (Caltrain) or 3 (BART) is not used at all.

## What riders see
- **BART**: the line is its colour, as on BART's map, and `OAK` for the train to Oakland Airport. `direction` is "Platform 1", from the live platform
  if there is one, and left out if the number is not known. `track` is not used.
- Destinations are where trains really end. BART's own headsigns are wrong for trips that end early: some to Daly City say "Antioch".
- **Antioch**: riders change trains at Pittsburg/Bay Point. Trains there are still labelled Antioch, like the signs. On the branch, live trips
  have other IDs than the timetable, so they are matched by platform and time.
  A trip that is cancelled there, or skips the stop, cancels the scheduled train nearest to it that no other live train has taken. If the feed gives
  no time at all for such a trip, its train cannot be found, and may still be shown as scheduled or be missing.
- **Caltrain**: the route is Local, Limited, Express or South County.
- **Muni**: Inbound or Outbound, and Northbound or Southbound for the T, from SFMTA's file.
- A train that has not set off, with nothing known beyond the timetable, is "scheduled". One that the
  feed expects to start more than 2.5 minutes off the timetable is "live".
- A train past its time is `overdue` only if the feed still had it there when it was already late, up to 15 minutes.
- A train whose last stops are skipped is shown to the last stop it serves, and as cancelled from there on. BART's feed leaves out the stop where a
  trip ends, so if only the last one it lists is skipped, the train keeps its destination and is cancelled at that stop only. If a train really
  ends just before it, the feed looks the same, and riders see the usual destination.
- Muni's feed is matched by time, so a car that ends early is shown as cancelled at the stop where it ends, but still as scheduled beyond it.
  If it is late and the car after it is missing from the feed, that next car can be shown as cancelled instead.
- **Check with 511.org's first Caltrain reply after midnight** which date its trips carry. Both the service date and the calendar's are accepted.
- If BART's or Caltrain's feed leaves out a scheduled train, it stays listed as "scheduled": the feeds leave out trains further ahead. So a train
  that was dropped without a cancellation is still shown, but never as live. There are two exceptions, where a left-out train is taken to be gone:
  - on BART's Antioch branch, if it was due before a live train at the same platform;
  - on Muni, if it was due before, or up to 5 minutes after, the last live car of its line at the platform.
- An unknown trip takes the place of a scheduled train with the same platform and destination within 10 minutes. If it is further off, both are
  listed: the feed does not say that they are one train, and hiding a real one would be worse.
- If the destination of a live train cannot be told, the result is marked `incomplete`. Caltrain and Muni then show the direction as destination
  ("Southbound"). A BART train is not shown, and the scheduled one stays. The destination of a nearby scheduled train is never used as a guess.
- All trains of the next 2 hours, then at least 3 for each line, destination and direction, within 24 hours. At most 400, which only a broken feed
  reaches; the result is then `incomplete`.
- On New Year's Eve from noon until 4:00, Caltrain's results are `incomplete`: its extra trains after the fireworks are not in its file.
- Muni's headsign "Balboa Park via S.F. State" is passed on whole. The app splits it at " via ".

**Complexes** (`complex` in the stations file) are only the six where an agency says so: Embarcadero, Montgomery, Powell, Civic Center and Balboa
Park (BART and Muni), and Millbrae (BART and Caltrain). The sources are in `scripts/validate.ts`. Union Square on the T is
connected to Powell, but no source gives it as one station, so it is separate.

**Muni stops** have no stations in the feed. Stops with the same street names within 150 m are joined, underground and street level apart. Balboa Park's
platforms and San Jose Ave & Geneva Ave are one station, and so are Bayshore Blvd & Blanken Ave and the kerb across it, "Areta Ave". The two stops
called 19th Ave & Randolph St are 195 m apart; the one with a single direction is called "(Outbound)".
The N at King St & 4th St and the T at 4th St & King St are two stops. Stations of one complex have one name, such as "Powell".

## Data
```
npm run build -w @train-time/bayarea                                   # data/bart, data/caltrain, and dist-data/muni, which git ignores
npm run build -w @train-time/bayarea -- --only=muni --out=<site>/bayarea   # when the site is built: writes <site>/bayarea/muni
```
It needs no key. Each system is built by itself: if one fails, it keeps its old files, the others are replaced, and the command ends with an error.
**When publishing, a failed Muni build must not stop the site.** Behind a proxy, set `NODE_USE_ENV_PROXY=1`.

| | Stations | `stations.json` | `index.json` | Largest station file | All files |
|---|---|---|---|---|---|
| BART | 50 | 6 KB (1.5 gzipped) | 9 KB (2) | 21 KB (1.3) | 0.5 MB |
| Caltrain | 30 | 4 KB (1) | 3 KB (0.9) | 2 KB (0.4) | 40 KB |
| Muni | 234 | 28 KB (5) | 15 KB (4) | 5 KB (0.7) | 0.3 MB |

A rider needs one index and one station file per station. All files of a system carry a build number, and files of different builds are never mixed.

**The timetables end**, and the build must run again before: **Muni 15 January 2027, Caltrain 31 January 2027**, BART 8 August 2027. The app gets
`coveredUntil` for the last 24 hours. After the end a station is `upstream_unavailable`, never "no trains". The build warns 21 days ahead.
A scheduled weekly run is needed.

The build stops, and keeps the old files, if a feed is damaged, a station count is out of range, a date has too few departures, or a line has
too few trips in one direction on weekdays, Saturdays or Sundays. This is checked for every date of each of
BART's files. Holidays on weekdays have minimums of their own; the list is `isHoliday` in `scripts/pack.ts`. If another special day stops the build, add it there. It also stops if much is missing compared
with the last `stats.json`. After checking that a loss is real, pass the `--accept=...` that it prints. Muni's minimums are in
`scripts/validate.ts`, because there is usually no earlier build to compare with. For the same reason, a Muni file that ends within 3 days is
refused (`muni.short`), and so is one that has ended. **For the website, build with `--accept-ending`:** then Muni is built all the same, with a loud warning, and
after its last day the app says "This timetable has ended", as for the other two. Everything else is still checked. Do not use it for the Android app, which
would carry the old timetable with it.

The build only warns, and does not stop, when a weekday that is no known holiday has a weekend's timetable, or a holiday a usual weekday's. Riders
then see what the agency publishes. It warns too when on a weekday only some lines have a weekend's timetable, and when on a
holiday some lines have trains of a usual weekday and others have none.
**Somebody must read the warnings of the weekly build** and compare with the agency's holiday page.
- **BART's file has Memorial Day 2027 a week early**: Sunday service on 24 May, and usual service on the holiday, 31 May. It also has usual service on
  Monday 5 July 2027, when Independence Day is observed; that may be right.
- **BART's file of August 2026 leaves the line to Oakland Airport out of its holidays**: on New Year's Day 2027 it has a usual weekday's trains from 5 am.
  BART's holiday page says "Sunday Service (8am-midnight)", for all of BART. So on a known holiday on which all other lines run as on a Saturday or
  Sunday nearby, the build gives this line the same (`scripts/part-holidays.ts`). It does nothing where the file is right, as January's is, and never on
  other days. This line has no live times.
- **BART** has one file per timetable. The build joins those on BART's page with the permanent link, which already had January's.
- **Caltrain's file has Martin Luther King Jr. Day on 27 January 2027**. It is 18 January, when Caltrain's holiday page says a modified schedule
  runs. The build corrects it, and stops if the file changes in an unexpected way.
- Any changes to Caltrain on Presidents' Day are not in its file.
- Buses that replace Muni rail late at night are left out, so a rail line can look closed when a bus runs. SFMTA's file does have
  them, as bus routes FBUS, KBUS, NBUS, TBUS, LOWL and NOWL with their own stops and times, so a notice for each line and hour is possible.

## Live feeds
| | Address | Notes |
|---|---|---|
| BART | `api.bart.gov/gtfsrt/tripupdate.aspx` | 32 KB. Its time is always "now", so frozen trips are recognised by their own times. Leaves out the stop where a trip ends. No trains to Oakland Airport |
| Caltrain | `api.511.org/transit/tripupdates?agency=CT` | Caltrain's own site has a feed too, but its terms forbid automated access, so it is not used |
| Muni | `api.511.org/transit/tripupdates?agency=SF` | About 1 MB at busy times, by a third party's count |

**Muni's cost.** A made-up feed of 981 trips and 27,500 stops (730 KB) took 3.6 ms to read in Node, and 10 to 15 ms the first time in a new process.
Buses are skipped unread; reading everything took 13 ms. The free plan allows 10 ms for each Worker request. Muni is read only in its Durable Object, once every
2 minutes, and other requests there take about 1 ms. Cloudflare gives objects 30 s by default, but its pages do not say clearly
whether that holds on the free plan, so measure this after the first deploy. A BART answer took 1 ms, and 21 ms in a new process including loading the code.

## Checked, and not checked
- BART: compared with BART's own departure API at all 50 stations, five times on one Sunday, the last at 19:00. About 490 to 515 departures matched
  each time. The differences, 8 to 24 a time, were:
  - BART's API says "SFO/Millbrae" where this says "SFO Airport", the train's last stop in the timetable;
  - trains leaving in that minute;
  - one train whose destination the feed did not tell, and one arrival at Antioch.
  The API lists three trains for each destination, so later ones cannot be compared.
- The timetables of all three were compared with the raw files by other code: more than 950,000 departures, no differences.
- **Not checked**: anything live for Muni or Caltrain; weekday rush hours (all samples are from one Sunday afternoon); cancelled trains, of which none
  appeared; the days the clocks change, other than in tests; running in Cloudflare.
- Caltrain's live trips are matched by train number, with or without "CT:" in front. If 511.org uses other IDs, they are matched by platform, type
  and time, and shown with "Northbound" or "Southbound" as destination. After getting a key, compare a real reply with `src/caltrain.ts`.
- 511.org's trip IDs may not match SFMTA's, so Muni cars are matched by line, platform and time. A cancelled Muni trip is therefore still shown as
  scheduled. After getting a key, compare a real reply with `src/muni.ts` first.
- Service alerts have no place in the contract, so they are not read. BART's feed had one about 30-minute gaps in the evening.

Real samples in `test/fixtures` are cut from BART's and Caltrain's files. Muni's timetable in the tests is made up. Feeds written in the tests are marked "made up".

## Before release (owner)
1. Get a key at [511.org](https://511.org/open-data/token) for live Muni and Caltrain. Its agreement asks for documentation to be sent to MTC within 30 days of launch.
2. Read SFMTA's licence before switching Muni on. It allows no sublicensing, can be withdrawn, and makes the publisher indemnify the City. That is
   why nothing made from its file is in this repository.

# @train-time/data

Turns official feeds into the small static files the app reads.

```
npm run build -w @train-time/data        # subway and PATH -> dist-data/   (committed)
npm run build:njt -w @train-time/data    # NJ Transit      -> dist-built/  (never committed)
```

Behind an HTTP proxy, set `NODE_USE_ENV_PROXY=1`.

## Which data is committed, which is built, and why

| Folder | In git | Holds | Made from |
|---|---|---|---|
| `dist-data/` | yes | `stations.json` (subway and PATH), `stats.json` | MTA subway GTFS, the data.ny.gov station list, `path-stations.json`, checked against PATH's `stops.txt` |
| `dist-built/` | no | `stations.json` (all three systems), `njt/index.json`, `njt/stations/<stop_id>.json`, `njt-stats.json` | NJ Transit's `rail_data.zip`, and `dist-data/stations.json` |

Nothing made from NJ Transit's file is kept in the repository: its permission to use
the data can be withdrawn, and a public git history cannot be taken back. So NJ Transit is downloaded and built
when the site is published. Without `dist-built/` the other systems work and NJ Transit is simply absent. If the
permission is withdrawn, stop running `build:njt` and publish again.

**Publishing** runs `build:njt` first, then publishes `dist-built/stations.json` and `dist-built/njt/` as
`stations.json` and `njt/`. With no `dist-built/`, a local or test build takes `dist-data/stations.json`, no `njt/`, and
warns. A build for publishing sets `REQUIRE_NJT=1` and fails instead.
`njt-stats.json` is not published.

**Keeping it current.** A new timetable file is reported to have to be in the app within 3 business days, so run
`build:njt` and publish daily. `build` in `njt/index.json` is a hash of the timetable: it changes only when the
timetable does.

**Licence.** Any licence of this repository covers our own code only. It does not cover the transit agencies'
data (committed or built), their names, their route names or their symbols, which stay under each agency's terms.

Test samples in `test/fixtures/` are made up, in the form of the feeds. `test/committed.test.ts` searches the whole repository for NJ Transit timetable
files and, where `dist-built/` exists, for its exact coordinates. The one exception, until the developer login
arrives, is `packages/njt/src/station-codes.ts`. Where NJ Transit is not built (CI), only the file search runs.

## What makes a build fail

Each build downloads its feeds, checks the result, and only then replaces its folder. It exits with an error on:

- a failed download, a damaged zip (sizes, CRC-32, entry count or names), or a missing file or column;
- a station count outside the expected range, a duplicate ID, or a station outside the region;
- subway: more than five stations missing from the MTA station list, or a direction label that contradicts the
  schedule (see below);
- NJ Transit: fewer than 50 departures from New York Penn in the next 24 hours, a date with no service inside the
  timetable's range, a rail trip with no stop times, over 1% of trips with no service dates (fewer is a warning),
  fewer routes or departures than about two thirds of a normal timetable, a route code with under
  5 trains a weekday or none at all in the next 7 days (with none on those weekdays it warns; the Meadowlands line,
  which runs for events, only warns), or PATH Newark or Hoboken over 400 m
  from the NJ Transit stop;
- a large fall from the previous build: over 2% of any system's stations, 5% of subway stop times or station-route
  pairs, 10% of subway trips per day of each kind or NJ Transit departures per weekday or weekend day, a route that
  is gone, or has under half its trips on weekdays, Saturdays or Sundays, or an earlier NJ Transit last date;
- `build` only: no usable `dist-data/stats.json` to compare with.

The NJ Transit figures are compared with `dist-built/njt-stats.json`. A fresh machine has none, so `build:njt`
then warns and relies on the checks above; keep that file between runs to compare.

If a fall is real (a closure or a service cut), the error gives the command that accepts exactly what it listed,
such as `npm run build -w @train-time/data -- --accept=<key>=<new figure>,...`. Each key is accepted only down to
that figure, so a later, larger fall still fails. **Never put `--accept` in a scheduled job**: it exists for a
person who has checked the feed. The job should fail and alert.

The one exception is the Meadowlands line (`MRL`), which runs for events only: losing its trips is a warning in the
log, not a failure.

Only one build writes a folder at a time (`dist-data.lock`, `dist-built.lock`). If a build was killed while writing,
delete that directory.

## Shared with other packages

Other region packages reuse the readers: `csvRecords` from `@train-time/data/csv`, `unzip` from
`@train-time/data/zip`, and the test zip builder `zip` from `@train-time/data/test-zips`.

## Sources

| System | Source | Station ID |
|---|---|---|
| Subway and Staten Island Railway | `https://rrgtfsfeeds.s3.amazonaws.com/gtfs_subway.zip` | `subway:<parent stop_id>` |
| NJ Transit commuter rail | `https://www.njtransit.com/rail_data.zip` | `njt:<stop_id>` |
| Subway complexes and direction labels | `https://data.ny.gov/resource/39hk-dx4f.json` | joined on `gtfs_stop_id` |
| PATH | `path-stations.json`, checked against `stops.txt` of PATH's GTFS file | `path:<code>` |

`dist-data/stations.json` holds subway and PATH; `dist-built/stations.json` adds NJ Transit.

### NJ Transit stops in one building

The feed has no `parent_station` or `transfers.txt`, so Secaucus Junction's two levels (`njt:38174`, `njt:38187`)
are given `complex: "njt:secaucus"` by hand in `src/njt.ts`. No other NJ Transit stops share a point.

### Which routes a station lists

`routes` means "normally serving", so rare calls are left out:

- Subway: at least 4 scheduled trips there on some service day. A rarer route is still listed if it is the only one
  at that station from its MTA realtime feed, because the departures provider fetches feeds by `routes`.
- NJ Transit: calls on at least 10% of the timetable's dates. A station where no route does (Meadowlands, which has
  event trains only) keeps its most frequent one.

The timetable itself keeps every trip.

### Complexes and direction labels (subway only)

- `complex` is `mta:<complex_id>`, set only where two or more stations share one (for example Times Sq).
- `directions` holds MTA's labels as written, keyed by the `N` and `S` platform suffix.
- The dead-end side of a terminal is labelled "Last Stop" in the data. It is left out, since no train departs that way.
- `routeDirections` gives a route its own labels where it runs the other way round from the station's (the M in
  Williamsburg and at Delancey-Essex), or where a station's borough is not where it goes (C and G at
  Hoyt-Schermerhorn, N Q R at Lexington Av/63 St). A listed route uses only these. The table is in
  `src/directions.ts`; every value is copied from an MTA label.
- The build fails if, for any route, platform and next stop, the label names a borough that no trip going that way
  reaches, or two routes sharing a track in opposite platform directions show the same label. A label such as
  "Westbound" names no borough, so only the second test applies to it.
- At 34 St-Hudson Yards the data marks "Last Stop" on the only platform the schedule departs from. The build then
  moves the other side's label ("Queens") to that platform.

Light rail (Hudson-Bergen, Newark, River Line) is in the NJ Transit feed but left out: only `route_type` 2 is kept.

The NJ Transit feed has no two-character NJT station codes (`stop_code` is a five-digit number), so there is no
code map file.

### PATH coordinates are hand-kept

`path-stations.json` is maintained by hand, and each entry records its source. Its codes are the ones PATH's live
feed uses. No build asks that live feed: the build reads the station names in `stops.txt` of PATH's published GTFS
file, and fails if a name in the table is gone, a station is missing from it, or a point has moved over 300 m. If that file cannot be fetched, the build warns and goes on.

All 13 come from `stops.txt` of PATH's GTFS file,
`https://data.trilliumtransit.com/gtfs/path-nj-us/path-nj-us.zip`, published for PATH by Trillium, copied by hand on
2026-12-28 from the file of 2025-05-22 (its calendar ended on 2026-06-01). The file names no licence. Each point is an
entrance (`location_type` 2): the one with the smallest total distance to all of the station's entrances, ties going
to the one nearest the station's own point. The build fails if Newark or Hoboken drifts over 400 m from the NJ
Transit stop.

PATH route names (`NWK-WTC`, `HOB-WTC`, `JSQ-33`, `HOB-33`) are this project's labels, not feed values.

## NJ Transit timetable

To answer "next departures at station X now", load two files of `dist-built/`: `njt/index.json` and `njt/stations/<stop_id>.json`.
`src/njt-lookup.ts` (exported as `@train-time/data/njt`) does the lookup with web-standard APIs only:

```ts
import { nextDepartures } from "@train-time/data/njt";
const { departures, complete, coveredUntil } =
  nextDepartures(index, stationFile, nowUnixSeconds, { limit: 10 }); // Departure[], all "scheduled"
```

- `complete: false` means the timetable ends (or has not begun) inside the time asked about, so departures may be
  missing. Say so to the rider; an empty list then does not mean "no trains".
- `coveredUntil` is the end of `lastDate`. That date's after-midnight trips are still returned after it.
- It throws before `firstDate`, once the last trip of `lastDate` is over, and if a date inside the range is missing.
- Departures with the same route, destination and time are listed once.

`index.json`

| Field | Meaning |
|---|---|
| `version` | 1 |
| `build` | Hash of the timetable. Station files carry the same value; do not mix builds (the lookup throws). |
| `firstDate`, `lastDate` | `YYYYMMDD` covered. |
| `maxTime` | Largest departure time in seconds; says how many earlier days to search. |
| `routes` | `{ shortName, name, color?, textColor? }`. `textColor` is black or white, chosen for contrast. |
| `destinations` | Destination names. |
| `dates` | `{ "YYYYMMDD": [service numbers running that day] }`, from `calendar_dates.txt` (and `calendar.txt` if present). |

`stations/<stop_id>.json`: `{ version, build, stationId, services: { "<service number>": [row] } }`, where a row is
`[time, route number, destination number, train number]` and rows are sorted by time.

`time` is the GTFS value in seconds and may exceed 86400 for trips after midnight. The departure instant is
`serviceDayStart(date) + time`, where the start is **local noon minus 12 hours** in America/New_York. This is midnight
except on daylight saving change days. Trains that terminate at the station, and calls with no pickup, are left out.

## Sizes (builds of 2026-12-28)

| File | Bytes | Gzipped |
|---|---|---|
| `dist-data/stations.json` | 82,027 | 11,499 |
| `dist-built/stations.json` | 99,916 | 15,248 |
| `njt/index.json` | 7,172 | 1,394 |
| median station timetable | 1,714 | 565 |
| largest station timetable | 9,624 | 2,684 |
| all station timetables | 330,992 | - |

One lookup therefore reads at most about 17 KB (under 5 KB gzipped).

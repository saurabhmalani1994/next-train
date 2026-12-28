# Train Time web app

Vite and TypeScript, no UI framework, no third-party runtime dependencies.

```sh
npm run dev   -w @train-time/web   # VITE_SAMPLE_DATA=1 for sample data, marked on screen
npm run build -w @train-time/web   # output in packages/web/dist, any sub-path
npm run browser-check -w @train-time/web -- <screenshot folder>   # preinstalled Chromium
```

## Wiring (`src/config.ts`)
- **Subway**: the MTA feeds, passed on unread by the Worker and decoded on the phone by `@train-time/providers`.
  The built app holds no address of the MTA's servers.
- **NJ Transit**: the timetable built by `@train-time/data` is shipped under `njt/` and read on the phone.
- **Bay Area**: BART and Caltrain timetables ship with the app. Muni is in a build only if
  `packages/bayarea/dist-data/muni` exists (the bayarea package's build makes it). Each agency's notice is
  published beside its data as `bayarea/<system>/LICENSE`. With a Worker, live times are asked first.
- **Without NJ Transit**: `NJ_TRANSIT=off npm run build` leaves out its timetable, stations and credit.
- **Worker** (the subway feeds, PATH, live NJ Transit, Singapore): set `VITE_WORKER_URL` at build time. Without
  it, the subway, PATH and Singapore say they are not connected yet, and NJ Transit uses the timetable.
- **Stations**: New York and New Jersey from `@train-time/data`, Singapore from `packages/singapore/data`.
  Paths are in `STATION_FILES` in `vite.config.ts`. Each list is kept offline once it has been used.

## Design
Built to `docs/design/DESIGN.md`. `src/styles.css` is the mockup stylesheet with app additions below it.
Fonts in `src/fonts/` are Overused Grotesk under the SIL Open Font License (`public/fonts/LICENSE`).

## For the Android wrapper
Location goes through `LocationSource` (`src/location.ts`) and storage through `KeyValueStore`
(`src/storage.ts`). Both are chosen in `src/main.ts`. The location error may carry `reason` "OFF" or
"STOPPED", and a `traintime:prompt` event pauses the time limit while the permission prompt is open.

The widget and "Follow this station" are the Android app's own code (`packages/android`). This package has their row and
page, in `src/phone.ts`, `src/ui/phone.ts` and `src/phone.css`, and talks to them through the Capacitor plugin `Phone`.
Nothing of it is shown in a browser, or in an app built without `WORKER_URL`. The window event `traintime:phone` makes
the page ask the plugin for its state again.

## Rules the code keeps
- Location is read on open (including a return after 60 s or more away) and on Refresh.
- Coordinates are never stored or sent. Saved: last station id, region, last results, a "has asked" flag.
- Live data becomes old after a limit per system (`STALE_SECONDS` in `src/model.ts`), after a failed refresh,
  or when read from storage. Old times are clock times marked "old time", never countdowns.
- A timetable read on the phone is not old; it says delays and cancellations are not known.
- The phone's clock is corrected only when two of these agree: the app's own site, the Worker, an MTA feed
  (`src/clock.ts`). One alone changes no time; the screen says times may be off and shows clock times too.
- An operator the server has no key for says "not connected yet" (NJ Transit uses the timetable) and is
  not an outage.
- Station codes are sent sorted, and production pages carry a content security policy (`vite.config.ts`).
- Nothing under `src/dev/` can be built: the `no-fixtures` plugin fails the build.

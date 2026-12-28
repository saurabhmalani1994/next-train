# Browser tests

```sh
npm run e2e -- --project=harness   # tests of the test tools; needs no other package
npm run e2e -- --project=app       # the built web app
npx playwright install --only-shell chromium   # once, on a computer without this browser
```

`@playwright/test` is pinned to 1.63.0, so that every run uses the same browser. An installed Google
Chrome will not do: it sends requests of its own, which the tests take for the app's.

- `support/builds.ts` builds the app three times, before the `app` tests, with `scripts/build-web.sh`, exactly as CI and Pages do.
- `support/gateway.ts` is one real HTTPS server for every host name, for each browser. The browser's own CORS checks,
  preflights, cache, offline mode and service worker are at work, and nothing can reach a real server. It needs
  `openssl` for a throwaway certificate.
- `support/upstreams.ts` holds the stand-ins behind it, shared by the browser and the Worker code running in the test.
- `support/site.ts` serves a build under `/Train-time-app/` with GitHub Pages' caching. `deploy()` publishes another version.
- `support/worker.ts` runs the real Worker code on saved feeds. `support/app.ts` is the only file that knows the screen's markup.
- `support/test.ts` provides `openPhone({ dir, place, location, time })`. `time` sets the page's clock, so saved feeds stay usable.
- `saved/` holds the station lists and timetable of 27 December 2026, so a data refresh cannot break the tests. One
  journey uses the committed data instead.
- `E2E_PUBLISHED=<folder>` also visits that finished build. The publishing workflow sets it.

Every test also fails on an error in any tab or the service worker, a logged error, a request without a stand-in, a missing
file, or a location in anything sent, to our own site too. Coordinates cut to one decimal (about 10 km) are not noticed.

# Providers

`Provider` implementations for the subway (runs in the browser) and PATH (runs in the Worker). NJ Transit and Singapore have
their own packages.

## Subway
- **Through the Worker, not from the MTA.** The MTA's terms let apps read its feeds only through the developer's own server. Give the provider
  `relayFetch(workerUrl)` from `@train-time/providers/relay` as its `fetch`. It turns all feeds asked for at one moment into one request with their names,
  and gives each its own `Response`, whose `Date` is when the Worker received the feed. An `Age` over 5 seconds means that something on the way kept the
  reply. Do not correct a clock with it then, nor with the feeds' times. `onTime` is not called for it.
- The MTA asks apps to tell riders when its data reached the server more than a minute late. The delay is that `Date` minus the feed's own time,
  and `now - feedUpdatedAt` is never less.
- A station's feeds are chosen from `Station.routes`. Every train in those feeds that stops there is listed, whatever its route.
- `missingRoutes` names the usual routes whose data is missing: the feed failed, or held only old trips for that route. The station
  is `upstream_unavailable` if all its feeds failed, or if every route is missing and no train is left to show.
- A station that `ctx.stationName` does not know is `unknown_station`, and nothing is fetched for it.
- `source` is "scheduled" for a trip that has no train yet: its times are the timetable. On a Sunday afternoon that was over
  half of all departures.
- `direction` uses `routeDirections` if it lists the route, then `directions` for the station's usual routes. A rerouted train gets
  "Northbound" or "Southbound", because the usual borough label could be wrong for it.
- `track` is never set: the feed has internal codes such as "A3", not platform signs.

**Frozen feeds and wrong clocks.** Measured feeds were at most 15 s old. Browsers cannot read the MTA's `Date` header across
origins (checked in Chromium), so feeds are compared with each other: one 3 minutes behind counts as failed. If a station's
only feed looks 3 minutes old, one more small feed (about 1 to 4 KB compressed) is fetched to compare. If they agree, the phone's clock is assumed wrong,
up to 10 minutes, and trains are compared with the feed's time instead. The catch: if the MTA freezes everything at once, times up to 10 minutes old are still returned, and only
`feedUpdatedAt` shows it. A feed dated well ahead counts as failed too. Countdowns are the
app's own, so it should still correct its clock.

**Old copies.** About every 15 s the numbered feed publishes a copy with a current time but only trips from hours ago for some routes
(the 3 and 4 when measured), replaced about 2 s later. It was in 7 of 65 requests. If a requested station needs such a route, the feed is
fetched again after 2.5 s, because asking at once returned the same copy each time. All 7 recovered.
The second request adds `?again=1`, so that a `fetch` which reuses replies does not return the first copy.
A route counts as old only with at least two old trips, because a single one is often just left over at the end of service. So if an old copy
holds exactly one trip for a route, that route is not noticed: a station with only that route is then "ok" with no trains.

**Late trains.** The numbered feed and the L list a stop until the train has left, so a train past its time there is kept for up to 15 minutes
with `overdue`, if it was already more than 30 s late at the feed's own time. Any other train there is kept without `overdue` for 60 s after its time and is
then taken to have left. So trains that have left do not look late when a feed is old. The cost: with an old feed, one that is held can be missing until the next copy.
The other feeds often keep a stop until the next one is reached, so there a train is dropped once its time has passed.

A trip there that still has no train 15 minutes after its start is dropped. Elsewhere it stays as "scheduled".

**Rerouted trains.** By default a train is found only if its feed is one the station normally uses. With `ctx.allFeeds` all eight are read.
`feedUpdatedAt` still describes the station's own lines, so trains from a feed over a minute older are left out.
The routes of a feed that is left out or failed are then in `uncheckedRoutes`, unless they are the station's own, which are in `missingRoutes`.
A train listed in two feeds is shown once, from a copy that can be shown, so `allFeeds` only ever adds trains,
unless another feed cancels one. A cancellation wins over a copy in another feed that is up to a minute newer.
Measured on Sunday 2026-12-27:
- All eight feeds are 93 KB compressed. A one-feed station would fetch 62 to 92 KB more.
- Three snapshots had no train that only `allFeeds` would find, but the MTA's timetable for that day had R trains at Roosevelt Island
  and 21 St-Queensbridge, which list only the F and M.
- The alerts feed is 82 KB compressed as JSON, and named the replacement line only in its English text, so it is not used.

## PATH
- Times are `lastUpdated` plus `secondsToArrival`. Messages were up to 141 s old when measured; over 5 minutes counts as frozen.
- The feed names no line, only colours, which map to the route names in `stations.json`. A two-colour train is JSQ-33 (via
  Hoboken), and its destination says so until it has passed Hoboken; no such train was running to check this against. An unknown colour gives the route "PATH" instead of hiding the train.
- Any unreadable message makes its station `upstream_unavailable`, not a shorter list.

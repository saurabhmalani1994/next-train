# Singapore: bus and rail

Stop and station data, plus two providers for the Worker. Checked against LTA's documents on 27 December 2026.

```ts
import { createSgBusProvider, createSgRailProvider, stationName } from "@train-time/singapore";
// In ProviderContext, pass stationName from this package.
const options = { accountKey: env.LTA_ACCOUNT_KEY, onFailure: (failure, endpoint, status) => console.warn(failure, endpoint, status) };
const providers = [createSgBusProvider(options), createSgRailProvider(options)];
```

`onFailure` tells a missing, malformed or rejected key from an outage or an unreadable reply (`bad_payload`) and from a bus notice with unknown words (`unknown_bus_notice`, see Trains). It never receives the key, and errors it throws are ignored.

## Not tested live
The Worker has had a key since 28 December 2026. One alert text from a live reply has been checked. The rest follows LTA's documentation, and no complete live reply has been looked at here:
- every successful API response (bus arrivals, train alerts, crowding);
- the services at each bus stop (`BusRoutes`) in the refresh script, so `routes` is empty for bus stops;
- whether crowding for Bayfront and Marina Bay uses the old or new Circle Line codes (both are accepted).

Seen live without a valid key: a rejected key gives HTTP 401 with an empty body, and a missing key gives 404.

## Station data
`npm run refresh -w @train-time/singapore` rebuilds `data/stations-sg.json` for the phone, `data/stop-names.ts` for the Worker and the licence notice in `data/NOTICE.md`. It needs no key. With `LTA_ACCOUNT_KEY` set, it also fills in bus services. It exits with code 1 and leaves the current files alone if a download fails, or if the result:
- is empty, has duplicates, unexpected names or places outside Singapore;
- has services at fewer than 90% of bus stops, fewer than 500 different services or 22,000 route rows, once any are filled in (LTA has about 580 and 26,000);
- loses more than 5% of stations, stops with services, different services, or services counted over all stops, or moves a station more than 300 m.

The route list must end with an empty page, so a list cut short by a short page is refused too. A first fill has nothing to compare with, so only the minimums above protect it.

The files are replaced together. If the process is killed in between, a test reports that they disagree, and running it again repairs them. After checking that a reported change is real, add `-- --accept-changes` to skip the comparison with the current file.

| Source | Used for |
|---|---|
| [LTA Bus Stop](https://data.gov.sg/datasets/d_3f172c6feb3f4f92a2f47d93eed2908a/view) (data.gov.sg) | bus stop codes and coordinates |
| [Bus Stop Location](https://datamall.lta.gov.sg/content/datamall/en/static-data.html) (DataMall static) | bus stop names, which the file above lacks |
| [LTA MRT Station Exit](https://data.gov.sg/datasets/d_b39d3a0871985372d7e1637193335da5/view) (data.gov.sg) | station position: the average of its exits |
| [Train Station Codes](https://datamall.lta.gov.sg/content/datamall/en/static-data.html) (DataMall static, January 2025) | names and codes, copied into `src/rail-network.ts` |

- 5,205 bus stops and 187 stations: 560 KB raw, 82 KB gzipped. With bus services it should be around 700 KB raw and 145 KB gzipped (simulated with random services).
- **Empty `routes` on a bus stop means "not known yet", never "no service".** Do not hide such stops or say that no buses run. The bus provider ignores `routes`.
- An interchange is one station. Its ID is the first code in `src/rail-network.ts`, for example `sgrail:NS24` for Dhoby Ghaut. An MRT and LRT station with the same name are one station.
- Six stations opened after LTA's code list. Their names and codes come from published reports, because lta.gov.sg was not reachable from the build machine: Keppel, Cantonment and Prince Edward Road ([12 July 2026](https://www.lta.gov.sg/content/ltagov/en/newsroom/2026/5/news-releases/circle-line-stage-6-to-open-for-public-preview-on-4-july-2026.html)), and Bedok South, Sungei Bedok and Xilin ([26 December 2026](https://www.asiaone.com/singapore/thomson-east-coast-line-stage-five-opening)). The renumbering of Marina Bay and Bayfront to CC33 and CC34 comes from [Land Transport Guru](https://landtransportguru.net/train/ccl/), which is unofficial.
- LTA lists exits for Marina South, which is not open. It is left out by name in `scripts/build.ts`. Any other unknown station stops the refresh.
- LTA's list includes a few cross-border stops in Johor Bahru. They are kept because buses show them as destinations.
- LTA leaves the name of stop 66019 blank. It is filled in as "Bef Braddell Rd": the stop across the road is "Aft Braddell Rd", and an [unofficial route list](https://landtransportguru.net/?p=577) agrees. LTA's own name wins once it has one.
- Line colours are those of LTA's System Map PDF, version 25 November 2026, as it shows on a screen. White letters on the EWL's green have a contrast of 3.92:1, below the usual 4.5:1.
- Tanah Merah has the code "CG" on that map, besides EW4. It is not in LTA's code list, so no feed is asked for it.

## API
From the [LTA DataMall API User Guide](https://datamall.lta.gov.sg/content/dam/datamall/datasets/LTA_DataMall_API_User_Guide.pdf), version 6.11, 30 October 2026. Base address `https://datamall2.mytransport.sg/ltaodataservice/`, key in the `AccountKey` header.

| Endpoint | Section | Updates | Used for |
|---|---|---|---|
| `v3/BusArrival?BusStopCode=` | 2.1 | 20 seconds | next three buses of each service |
| `TrainServiceAlerts` | 2.11, Annex C | when something happens | disruption messages |
| `PCDRealTime?TrainLine=` | 2.24 | 10 minutes | crowding, one call per line |
| `BusRoutes?$skip=` | 2.3 | when something changes | services at each stop, 500 rows a call |

**Limits.** The [API terms](https://datamall.lta.gov.sg/content/datamall/en/api-terms-of-service.html) allow 10 million calls a day. Neither document gives a per-second limit. One app request makes at most 6 bus calls (one per stop) or 12 rail calls (alerts plus 11 lines). Cloudflare's free tier is the tighter limit. Cache bus replies for 20 seconds, alerts for about 60 seconds and crowding for up to 10 minutes.

**Terms.** `data/NOTICE.md` is the notice for the files in this repo. Keep the key secret (API terms, clause 10b). The [Singapore Open Data Licence](https://datamall.lta.gov.sg/content/datamall/en/SingaporeOpenDataLicence.html) allows copying and commercial use. The app must show a conspicuous notice with a link to the licence: use `attribution()` and `LICENCE_URL`. It must not suggest LTA endorses the app.

**CPU.** For six stops with 30 services each, on a cold start in Node with the platform's own classes already loaded, the bus provider took about 4 ms with name lookups. Six interchanges took about 3.5 ms on a normal day and 5 ms with the busiest alert example in the guide. The Worker should cache results so that this is rarely repeated. Use `stationName` from this package in the Worker: it searches a compact table and parses nothing. Parsing the full stations file took about 4 ms, so keep it out of the Worker. This has not been measured in Workers itself.

## Behaviour
**Buses**
- `Monitored: 1` is `live`; anything else is `scheduled`. A scheduled bus has no `load`: it is not tracked, although LTA's samples still say `SEA`.
- A bus up to 60 seconds past its estimate is kept with its real time, so `departsAt` can be slightly in the past. The guide suggests showing "Arr" under one minute.
- Trips that end at the stop are left out, including a loop bus back at its terminus (`VisitNumber` 2). Loop services get the direction "Loop".
- A service that passes a stop twice gets "1st visit to this stop" or "2nd visit to this stop" in `direction`. LTA gives nothing better: the 1st is on the way out, the 2nd on the way back. If only 1st visits are listed, they are not marked.
- A reply that cannot be read is an error, never "no buses". An unreadable bus never hides a readable one: the readable ones are listed, and the service is also named in `missingRoutes`. So a service there can have departures too, and means "some times for this service are missing".
- An entry without a service number is left out and logged, and the result says `incomplete: true`. So does a result with no bus left to show after something was skipped.
- A second or third bus that is absent, `null`, `{}` or has a blank arrival time means there is no such bus. A reply without a `Services` list is an error unless it holds only `BusStopCode` and `odata.metadata`. Codes sent as numbers and unknown extra fields are accepted.
- No services listed gives an empty `ok` result. LTA's guide says the same reply can mean maintenance, so say "no buses listed", not "no more buses".

**Trains**
- Alerts follow the guide's Annex C (`src/rail-alerts.ts`). The wording of a message never hides anything, because a missed disruption is worse than an extra notice:
  - `alert` has a sentence for every segment that lists stations, then LTA's own messages word for word, newest first, separated by line breaks.
  - LTA also sends notices about public buses as train alerts, in a form the guide does not have: "28/12/2026 09:08-Bus services 170 and 170X have been diverted ...". They are left out, but only if they start exactly like that and every word after it is on a short list for buses and roads, or part of the name of a road or direction. One unknown word, or a place without "Road", "Avenue" and so on, and the notice is shown on every line. A new kind of bus notice is therefore shown until its words are added to `BUS_WORDS` in `src/rail-alerts.ts`; `onFailure` gets `unknown_bus_notice` with their number, never the text. With Status 2 the general notice stays, because LTA then says that trains are disrupted.
  - It is not known whether LTA uses that date form for trains too. Such a message goes to every line, and is not taken as an all-clear.
  - A message in LTA's documented form ("0905hrs : NEL - ...", with a code we know) goes to every line it names, even as an alternative. Any other message goes to every line, because it may describe the affected line in words the code does not know.
  - `alertStatus` is "recovered" only when Status is 1, no segment is active on that line, and LTA's exact all-clear is newer than every other message about the line. When LTA lists the line without stations (its sign that trains are back but free buses still run) but has not sent the all-clear, as in scenario 1, step 5 of the guide, the line stays "disrupted". A message that is not in the documented form, or that may be about only a branch or a loop, keeps the line "disrupted".
  - By design there are extra notices: a line named only as an alternative also shows the message as a disruption, and in scenario 2, step 6 of LTA's guide the EWL and NSL stay "disrupted" until Status is 1, even if the text already says that service resumes.
  - Status 2 without a segment that can be placed shows a notice on every line and is logged. A line that is listed without stations while another line is down gets that notice too.
  - Any status other than 1 or 2, or an unreadable Status 1 reply, sets `alertsUnavailable`.
  - LTA does not say how long it keeps messages. In the guide's examples they stay for the whole incident and go when it is over, so a long day can add up. The app should fold long alerts. The only limits are far above the guide's examples: 100 messages, 5,000 characters each, 20,000 together, and 50 segments. If they cut anything, a line on every line's alert says so; messages naming a line with an active segment, by code or in words, are kept first, then the newest, and undated or future-dated ones last.
- If only the alert feed fails, the result has `alertsUnavailable: true` with the lines and any crowding: the app must not imply normal service. If only crowding fails, it is left out. It gets 2.5 seconds, so it cannot hold up the alerts for long. If everything fails, it is an error.
- `frequency` is never set. The only figures found were network-wide and from 2024, and the page could not be opened to check.

## Train times: what changed
There is still no regular live feed. In [January 2026](https://www.mot.gov.sg/news-resources/newsroom/proposal-to-publish-real-time-train-arrival-data-on-lta-datamall/) the Ministry of Transport said LTA does not publish real-time train arrivals. In August 2026 (guide version 6.9) LTA added three GTFS feeds that need the key:
- `GTFSScheduleTrain` (2.31): the planned timetable. It could give first and last trains, frequency, or departures labelled "scheduled".
- `GTFSRealtimeTrainTripUpdates` (2.33): predictions, delays and cancellations "during train service disruptions".
- `GTFSRealTimeTrainServiceAlerts` (2.32): the same kind of alerts as above, as a binary file.

None is used yet. Their contents cannot be seen without a key, since the samples show only a download link.

### Adding scheduled train departures, once there is a key
1. Get the link. It expires after 15 minutes. Do not commit or log it, because it carries a token.
   `curl -s -H "AccountKey: $LTA_ACCOUNT_KEY" https://datamall2.mytransport.sg/ltaodataservice/GTFSScheduleTrain`
   In LTA's sample the link is at `value[0].link`, although the guide calls the field `Link`.
2. Download that link without the key header, and unzip it. The guide names `agency`, `routes`, `trips`, `stops`, `stop_times`, `calendar` and `calendar_dates`; look for `frequencies.txt` too.
3. Check these before writing code:
   - Do `stops.txt` codes match `src/rail-network.ts` (platforms, parent stations, CC33 and CC34, the 2026 stations)?
   - Are `stop_times` real train times, or a pattern repeated by `frequencies.txt` with `exact_times=0`? If a pattern, fill in `LineInfo.frequency` and do not produce departure times.
   - Do the dates in `calendar` cover today and public holidays, and how do times after 24:00 appear?
   - Does `routes.txt` have line colours? If so, compare them with `LINES`.
4. If the times are real, extend `scripts/refresh.ts` to build a small table per station, as `packages/data` does. The Worker must not read GTFS itself: it has 10 ms of CPU.
5. In `src/sgrail.ts`, return `status: "ok"` with every departure marked `source: "scheduled"`. An `ok` result has no place for alerts and crowding, so extend the shared types in `packages/shared` first.
6. During a disruption the timetable is wrong. Do not show scheduled times for a line in `AffectedSegments`, or when alerts are unavailable, unless trip updates correct them.

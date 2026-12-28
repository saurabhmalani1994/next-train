# Train Time

Open the app and see the next departures at the nearest station. New York City Subway, PATH, NJ Transit rail,
BART, Caltrain and Muni in the San Francisco Bay Area, and Singapore buses, MRT and LRT.

- **Your location stays on your phone.** The app picks the nearest stations itself and asks only for their times.
  The app never sends or stores your coordinates. To fetch times it sends the codes of the stations it shows, or for the
  subway only groups of lines, to the Worker on Cloudflare. Timetable files come from GitHub Pages, and their names name
  stations. Both see the phone's internet address, as every website does.
- **Live times are marked live.** Timetable times say "scheduled", and old times say they are old.
- No account, no tracking, no advertising.

Singapore publishes no live train arrivals, so MRT and LRT stations show their lines, disruptions and crowding instead.

## How it works
| Part | What it does |
|---|---|
| `packages/web` | the installable web app, published on GitHub Pages |
| `packages/worker` | a small Cloudflare Worker for feeds a browser cannot read directly |
| `packages/providers`, `packages/njt`, `packages/singapore`, `packages/bayarea` | one reader for each transport system |
| `packages/data` | station lists and the NJ Transit timetable, refreshed from official feeds |
| `packages/bayarea` | also the timetables of BART and Caltrain, refreshed daily, and the build of Muni's |
| `packages/android` | the same app as an Android package |
| `e2e` | browser tests of whole journeys, on saved feeds |

## Run it
Node 22.18 or later.

```sh
npm ci
npm run dev -w @train-time/web
npm run typecheck && npm test
```

Each package has its own README, with its data sources and their terms.

## If NJ Transit or Muni withdraws its permission
Their timetables are not in the repository, but they are in the published app and in files that Actions keeps for up to 90
days. Anyone signed in to GitHub can download those from a public repository. So:

1. Set the repository variable `NJ_TRANSIT` or `MUNI` to `off`, and run **Publish web app**. The new version replaces the old one.
2. Delete the kept files called `timetable` and `github-pages`, and the Android packages, at the bottom of each run under
   **Actions**. Or all kept files at once, with the GitHub command line in a clone of this repository:

```sh
gh api --paginate 'repos/{owner}/{repo}/actions/artifacts?per_page=100' --jq '.artifacts[].id' > kept.txt
while read -r id; do gh api -X DELETE "repos/{owner}/{repo}/actions/artifacts/$id"; done < kept.txt
```

An Android app that is already installed keeps the timetables it came with until it is updated or removed.

Not affiliated with or endorsed by any transport operator. Times can be wrong: check the signs at the station.

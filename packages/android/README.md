# Train Time for Android

The web app from `packages/web`, packed into an APK with Capacitor. The same build runs in both places. In the APK it must also pad itself with `env(safe-area-inset-*)`, because the page reaches under the status and navigation bars.

## Installing the app (no experience needed)
You need a phone with Android 8 or newer. The app is a single file ending in `.apk`.

1. Get the file from the person who made it and open it on your phone, for example from a chat or **Files > Downloads**. Only install it if you trust who sent it.
2. The first time, Android says the source is not allowed. Tap **Settings**, turn on **Allow from this source**, and go back.
3. Tap **Install**. If Play Protect says it does not know the app, tap **More details**, then **Install anyway**. That is normal for apps from outside the Play Store.
4. Open **Train Time**, tap **Use my location**, and choose **While using the app** with **Precise** on.
5. You can turn **Allow from this source** off again.

To update, open the newer file and tap **Update**.

If Android says **App not installed**, look at the version of the app you have now, under **Settings > Apps > Train Time**:
- It ends in `-test`: test versions cannot be updated. Uninstall it, then install the new file. You only lose your last station.
- Anything else: **stop and ask the person who sent it**. The new file was not made with the same key, so it may not be from them.

Samsung phones may block step 2: turn off **Settings > Security and privacy > Auto Blocker** while installing.

### Google's developer verification
Google is starting to block apps whose developer has not registered with them. As read on 2026-12-27 in [its overview](https://developer.android.com/developer-verification) and [FAQ](https://developer.android.com/developer-verification/guides/faq):
- Since September 2026 it covers only certain app stores in Brazil, Indonesia, Singapore and Thailand. It is to cover all apps on certified Android phones worldwide during 2027. No date for the United States is given.
- From then on, an unregistered app can only be installed **or updated** after a one-time setup on each phone, the "advanced flow": developer options, a restart and a one-day wait. Installing from a computer with ADB keeps working.
- The way around that for a small circle is Google's free [limited distribution account](https://developer.android.com/developer-verification/guides/limited-distribution): up to 50 devices, each added with a link or QR code, and no government ID. It needs a Google account and a payments profile with your legal name and address. We found no statement on whether friends can see the name. A full account costs $25 and verifies your identity.

To register, you need the app's ID and your signing key, so set up the key below first. Check those pages again before 2027.

## Making the APK
On GitHub: **Actions > Android APK > Run workflow**. The button appears once the workflow file is on the main branch. The finished run has the `.apk` under **Artifacts** for 30 days (`unsigned` is an in-between file). Only people with a GitHub account can download it there, and once the repo is public that is anyone with an account, `-test` builds included. For friends, send the file itself.

First set four repository variables under **Settings > Secrets and variables > Actions > Variables**:

| Name | Value |
|---|---|
| `NJ_TRANSIT` | `off` until NJ Transit has approved the app, then `on`. The build stops if this is not set. With `off`, none of NJ Transit's data is in the APK (its name and credits stay in the program). |
| `MUNI` | `on` or `off`, the same for Muni in San Francisco. |
| `WORKER_URL` | The Worker's `https://` address. Also add **`https://localhost`** to the Worker's `ALLOWED_ORIGINS`: that is the address the app's page has inside the APK. Without a Worker the APK has only timetables: no subway, PATH or Singapore times, nothing live, no widget and no followed station. |
| `SITE_URL` | The address of the published web app, such as `https://name.github.io/train-time`, without a final slash. An address without a folder works too, but then the page may read data from the whole host. Installed apps get newer timetables from there. **It must be final:** it is fixed inside every app that is built. If the site moves later, installed apps find nothing there and need a new version. Without it the app only has the timetables inside it, and the run says so. |

**Publish the web app first.** With `NJ_TRANSIT` on, the APK build compares the new timetable with the one published last, and stops if a version was published but its timetable is no longer kept.

With `SITE_URL` set, the build first asks the site for a timetable, as the app will, and stops if it does not get one or if the site does not let the app read it.

**Switching NJ Transit or Muni to `off` changes nothing on phones that already have the app:** they keep the timetable they have until the app is updated or removed.

### Newer timetables
With `SITE_URL`, an installed app replaces the timetables of NJ Transit, BART, Caltrain and Muni by itself, together with their station lists. So publishing the web app is enough when one runs out. Without `SITE_URL`, make a new APK before that (`lastDate` in its `index.json`).

- About once a day, while the app is open and two seconds after the times are on the screen, it reads one small file per system (`newest.json`, about 1 KB on the way). Only if the site has other trains does it fetch the timetable, whole, in one file (`whole.json`, 4 to 80 KB on the way). It asks for every system wherever you are, so the site cannot tell which you use. It sends no location, station or identifier. GitHub sees the phone's internet address, the time and the kind of phone and browser, as with every page.
- Without an answer it tries once more after an hour, then once a day. Leaving the app in the middle costs an hour, not the day. In the night on which a new timetable begins, it waits until 4 AM, so that the last trains of the old one stay.
- **The site is always right:** if it has other trains than the app, the app takes them, even if they were built earlier. So publishing a good timetable again repairs a mistake, and publishing an old one brings the old one back. A new version of the app starts with its own timetable if that was built later, and then follows the site. A timetable must be whole, of one build, in a format this version knows, not much larger than today's timetables, and running today. It may end earlier than the one in use if it covers another week, or lasts as long as the one inside the app. Nearly all known stations must be in it, where they were, and the app's own reader must accept every one. Otherwise the app goes on with the one it has. When a timetable has ended and nothing newer comes, the page says so.
- **Whoever can publish the site can change what installed apps show for these four systems:** the times, the names and positions of stations (known ones by at most 2 km), and the names and colors of lines. Nothing else: programs, pages and styles come only from the APK.
- The station lists of the subway, PATH and Singapore are not replaced. They change rarely, have no timetable to match, and need a new version of the app. A new NJ Transit station needs one too, because the app's list of station codes is part of the program.
- On a full phone a newer timetable serves until the app is closed, and is then fetched again, at most once an hour.
- If the app is closed or stops while it reads a saved timetable, it deletes that file at the next start and fetches it again.
- The size limits are in the program (`MOST`). A timetable that outgrows them needs a new version of the app.

The program for this is `packages/web/src/updates.ts`.

On a computer with Android Studio's SDK, Java 21 and Gradle 9.8.2, from the repo root:

This is a build with NJ Transit and without Muni. Without NJ Transit, delete the folder `packages/data/dist-built` first, and leave out the `build:njt` step and `REQUIRE_NJT=1`. With Muni, run `npm run build -w @train-time/bayarea -- --only=muni` before the web build; without it, delete `packages/bayarea/dist-data/muni`.

```sh
npm ci && npm run build:njt -w @train-time/data && REQUIRE_NJT=1 npm run build -w @train-time/web && npm run sync -w @train-time/android
cd packages/android && gradle :app:testDebugUnitTest :app:assembleRelease   # unsigned; scripts/sign.sh signs it
```

`npm run sync` uses a placeholder page while `packages/web` does not exist, and fails if it exists but is not built.

**A new file type in the web app stops the APK build** (before signing) until it is added to `ALLOWED_FILES` in `scripts/check-apk.mjs`. Allowed now: html, js, css, woff2, png, svg, webmanifest, and a file named `LICENSE`. JSON files are allowed only as `stations.json`, `stations-sg.json` and in the timetable folders.

## Signing
Android only updates an app when the new file is signed with the same key as the old one.

**Without a key (now).** Every run makes a throwaway key and marks the version `-test`. No test build can update another, or be updated by a real one: people must uninstall first. So set up your key before sending the app to friends.

**Adding your key, once.** Do this after the repo is public: on GitHub's free plan, private repos have no protected environments.
1. On your own computer, with Java installed, run this and choose a long password. It asks for no personal details:
   ```sh
   keytool -genkeypair -storetype PKCS12 -keystore traintime.p12 -alias traintime -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Train Time"
   ```
2. Store `traintime.p12` and the password in a password manager, with a second copy elsewhere. **If you lose either, nobody can update the app again**; they would have to uninstall and reinstall. Never put them in the repo or a chat.
3. Turn the file into text: `base64 -w0 traintime.p12 > key.txt` (Mac: `base64 -i traintime.p12 -o key.txt`).
4. In the repo, open **Settings > Environments > New environment** and name it `android-signing`. Under **Deployment branches and tags** choose **Selected branches and tags** and add `main` only. Do this before adding the secrets: it is what keeps other branches away from the key.
5. In that environment, add three **environment secrets** (not repository secrets, which every branch can read):

   | Name | Value |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64` | everything in `key.txt` |
   | `ANDROID_KEYSTORE_PASSWORD` | the password |
   | `ANDROID_KEY_ALIAS` | `traintime` |
6. Run `keytool -list -v -keystore traintime.p12` and copy the value after **SHA256:**. It is not secret. Save it under **Settings > Secrets and variables > Actions > Variables** as the repository variable `ANDROID_CERT_SHA256`.
7. Delete `key.txt` and run the workflow on `main`. The version no longer ends in `-test`. A build signed by any other key fails.

Builds from other branches stay test builds. The key is only used on a fresh machine that installs no packages. Anyone who can change `main` can still use it, so keep write access to yourself.

## Choices that are hard to undo
- **Application ID `app.traintime`.** It names the product and nobody behind it. Android treats another ID as another app, so it must not change once friends have it. It was not checked against the Play Store; do that before publishing there, where IDs are unique.
- **Version code** is the workflow's run number, which only grows. Renaming `android.yml` or recreating the repo restarts it at 1, and phones refuse a lower number; then add an offset.

## How it behaves
- **Permissions:** internet, approximate and precise location, and four for a followed station: notifications (asked for on the first tap on that row, from Android 13), a running service of the type "data sync" (two permissions), and a place at the top as a Live Update (Android 16 and up). Android asks the rider only about location and notifications. Never location "all the time". The build fails if anything in the finished manifest, the network rules or the backup rules differs from `scripts/expected-apk.txt`; change that file only on purpose.
- **Location** is read once per open or Refresh, and stops when the app leaves the screen. It uses Android's own location service, not Google's library.

  | Situation | What happens |
  |---|---|
  | Approximate only | Works, and the page warns about the accuracy. Precise is offered once, when the user taps Refresh. |
  | Refused | Opening the app does not ask again; Refresh does. |
  | Prompt closed without an answer | Not counted as a refusal. |
  | Blocked, so Android shows no prompt | Refresh offers to open settings, until "Not now" is tapped. |
  | Location switched off | Refresh offers to open settings, once per run. |
  | App left during a reading | The reading stops, and is repeated once on return. |

  When the problem is fixed, in settings or the quick settings panel, the page refreshes by itself.
- **Back button** closes the search or the credits page, otherwise leaves the app.
- **Pull to refresh** is the page's own. Android's stretch effect at the end of a page is switched off, so that the two do not mix.
- **Status and navigation bars** are black with white icons in light and dark mode, to match the sign and the bottom bar. The rest follows the phone's theme.
- **Security:** all code is inside the APK, and the page's policy blocks scripts from anywhere else and data from anywhere but the app itself, the Worker and the folder of the published site (`scripts/sync.mjs`). HTTPS only, no web debugging in release builds, no backups.
- **Offline notice:** `navigator.onLine` needs one more permission in Android's WebView, so the page may say it could not reach the times service where a browser says "You're offline".

`web/shell.js` answers the page's normal `navigator.geolocation` calls from `ShellPlugin.java`. Beyond a browser, errors carry a `reason` (`DENIED`, `OFF`, `STOPPED`, `UNAVAILABLE`, `TIMEOUT`), and the window gets a `traintime:prompt` event with `detail.open` when Android's permission prompt opens and closes. It presses the page's own buttons, found by `data-action="close-search"` and `data-action="refresh"`. `test/built-web.test.mjs` checks all this against the built web app, and prints a warning when there is none to check.

### The widget and "Follow this station"
Both are plain Android code without a library, and need `WORKER_URL`. They run without the web page, so they ask the Worker's `/v1/board` (`packages/worker/README.md`), and send it the station's codes, for the subway too. The name comes from the page, once, and is kept on the phone.

- **Widget:** one station, or the last one opened. Always clock times with their age, never minutes: Android renews a widget every half hour at most, and not while the phone sleeps. It also renews when its arrow is tapped, when it is added, and when the rider leaves the app (at most once a minute). There is no alarm of our own. Trains are taken away only when it is drawn anew, so an old widget can show a time that has passed, together with its age. Live times older than an hour are not shown. While the server asks to be left alone, a tap on the arrow says until when.
- **What fits** (`Fit`): larger text leaves out the direction and the further times, then the second train. No letters are below 12 dp, or smaller than at the normal text size. Where the train leaves and the day of a train tomorrow always stay.
- **Follow this station:** a notification for 30 minutes, renewed every 30 seconds while the screen is on and never while it is off. It ends by itself, with Stop, and by swiping it away. Android 17 shows up to three trains (two with large letters) with a countdown that Android runs itself, but only if a label of some ten letters says enough: with a scheduled time, a train from another part of the station, or a destination that cannot be told from another when cut ("Local San"), it shows the lines of text that older versions get, with clock times. After a failed fetch there are only clock times, and the title begins with "No connection". A private lock screen shows "Following a station".
- **Words from the network** are plain text of at most 60 characters. Answers are read up to 16 KB and for at most 8.5 seconds, from the one address in the manifest, over HTTPS without redirects. Nothing is logged.
- **A nearest-station widget** would be a third kind of `Store.Choice`.

| File | |
|---|---|
| `Answer`, `Trains`, `Clock`, `Saved`, `Reply` | Reading an answer, which trains are ahead, times in the station's zone, what is kept |
| `WidgetWords`, `Fit`, `WidgetPicture`, `TimesWidget` | What the widget says, what fits, drawing it, renewing it |
| `Following`, `NoticeWords`, `FollowNotice`, `FollowService` | The 30 minutes, what the notification says, drawing it, the service |
| `PhonePlugin` | The way to the page's `packages/web/src/phone.ts` |

All but the ones that draw, the service and the plugin are free of Android and have unit tests.

**To look at on a real phone**, because no test here can show it:
1. Android 17: is the followed station at the top as a Live Update, and does its countdown stop or go on at zero when the screen was off?
2. Long names and the largest text size, in the notification and in the 2 by 2 widget, on a small Pixel and on a Samsung.
3. Adding the widget from the app and from the phone's list; turning the phone; dark mode; a chosen theme.
4. A widget after a night without charging, and its arrow with Data Saver or Battery Saver on.
5. Notifications: allowed, refused twice, question swiped away, switched off in the settings and on again.
6. Swiping the notification away, Stop, 30 minutes with the screen off, following a second station, and closing the app from the list of recent apps meanwhile.
7. The lock screen with private content hidden.
8. Newer Android versions have widgets on or beside the lock screen: can this one be put there, though it asks only for the home screen? Then its station can be seen without unlocking.
9. TalkBack: is "Tue" read as "Tuesday", and is "A to Inwood-207 St, at Port Authority" understood as where the train leaves?

**Licenses:** `web/LICENSE` holds the notices of everything packed into the APK, and is shipped as `android/LICENSE`. A new library that is not named there must be added. If it leaves a `META-INF/*.version` file in the APK, the pattern for those in `scripts/check-apk.mjs` must allow it too.

**Changing a Gradle or Capacitor version:** Gradle refuses files whose SHA-256 is not in `gradle/verification-metadata.xml`. Run the workflow with **write_checksums** ticked, copy the file printed in the log, check that only the versions you meant to change did, and commit it. That run makes no APK. If the new file has an `<also-trust` line, **stop**: a file that was already known has changed, which should never happen. It is made on Linux; other systems need their own `aapt2` entry.

## Not checked by any test: try these on a real phone
Refuse location twice, then Refresh. Choose approximate. Switch location off. Switch dark mode and rotate while the app is open. Use the largest text size. Check a phone with a camera cutout, sideways too. Press back with the search open, and with it closed. Switch location on from the quick settings panel. Leave the app while it is finding your location, then return. Try the three-button navigation bar in light mode. Pull down to refresh, slowly and with a flick: one refresh each, and no stretching. Do it on a phone with a camera cutout too. Open **Stations > Data and credits >** the font license, then press Back three times: credits, stations, times. Open a link on the credits page: it must open in the browser. With times showing, switch on airplane mode, lock the phone for 30 seconds and unlock it: "Old times" must not appear. With `SITE_URL` set, publish a newer timetable, leave the app open for a minute, then close it, switch on airplane mode and open it again: the times must be those of the new timetable.

# Desk Companion

A desk dashboard for an old Android tablet, served from the PC it is plugged into.
The tablet shows the time, your next meeting, today's agenda, the PC's
notifications (Teams, Outlook, Slack, anything that pops a toast), whether the
microphone is live, a focus timer, and a row of buttons that control the PC. Everything travels over the USB cable. No Wi-Fi, no cloud, no
app to install on the tablet.

```
PC                                    USB                 Tablet
node server/server.js  ───────────── adb reverse ──────── Chrome
  http://127.0.0.1:8080                                   http://localhost:8080
  reads Outlook, CPU, mic
```

## Requirements

- Windows 10 or 11 with Node.js 18 or newer.
- `adb.exe` from Google's platform-tools, either on PATH or unzipped to
  `tools\platform-tools\` inside this folder. No installer, no admin rights.
- An Android tablet with USB debugging enabled and this PC authorized.
- Optional: the desktop Outlook app, signed in, for the calendar. Without it
  the page shows the sample events from `config.json`.

## Run it

Open two terminals in this folder.

```powershell
npm start          # 1. starts the server on http://localhost:8080
npm run watch      # 2. links the tablet and reopens the page whenever it reconnects
```

Or, for a one-shot link without the watcher:

```powershell
npm run connect
```

Open http://localhost:8080 on the PC too. It is the same page.

## The shell: making it the tablet's OS

`android/` holds a tiny launcher app, Desk Companion Shell. It is one Activity
with a full-screen WebView pointed at `http://localhost:8080/`. It registers as
a Home app, so once it is the default the tablet boots straight into the page.
Back does nothing, the system bars stay hidden, the screen stays on, and when
the PC is unplugged it shows a local waiting screen with the clock and keeps
probing until the link returns.

Build and install (JDK 17 and the Android SDK are needed on the build PC only):

```powershell
cd android
gradle assembleDebug                       # or use Android Studio's gradle
adb install -r app\build\outputs\apk\debug\app-debug.apk
adb shell cmd package set-home-activity com.deskcompanion.shell/.MainActivity
```

To get out of the shell on the tablet, **long-press the clock** for about a
second. That opens Android Settings. To put the normal launcher back:

```powershell
adb shell cmd package set-home-activity com.sec.android.app.launcher/.activities.LauncherActivity
```

or on the tablet, Settings, Apps, Default apps, Home app.

The page exposes `window.Shell` inside the app with `openSettings()`,
`reload()`, and `launch(packageName)` for starting another Android app.

Without the shell, Chrome's **Add to Home screen** gives a fullscreen landscape
PWA, which is enough for trying it out.

The tablet's developer option **Stay awake while charging** should be on. The
page also asks the browser for a screen wake lock as a second line of defence.

## Configure

`config.json`:

| Key | Meaning |
|---|---|
| `port` | Port the server listens on and the tablet connects to |
| `refresh.systemMs` | How often CPU, memory, and mic are sampled |
| `refresh.calendarMs` | How often Outlook is read |
| `calendar.source` | `sample` (this PC), or `auto` on the work PC: reads Outlook only when the Outlook app is already running, and backs off for 15 minutes after an error |
| `calendar.hoursAhead` | How far ahead to read appointments |
| `sampleEvents` | Fallback agenda, times are for today |
| `notifications.source` | `windows` reads the PC's Action Center (needs Node 22.13+); `sample` shows made-up items for layout work |
| `notifications.max` | How many to show |
| `notifications.showBody` | `false` hides message previews and keeps only sender and subject, for a desk others can see |
| `notifications.ignoreApps` | App names to drop from the feed, as the feed labels them (Teams, Outlook, Phone Link, Security...) |
| `focusMinutes` | Length of a focus block |

## Deck buttons

The row of buttons posts to `/api/action/<name>`. The allowed actions live in
`server/collectors.js` under `ACTIONS`. Each one is a short PowerShell command,
so adding "open Jira" is one line:

```js
jira: { label: 'Jira', hint: '', ps: 'Start-Process https://yourcompany.atlassian.net' },
```

## Taking a screenshot of the tablet

```powershell
npm run shot       # saves shots\tablet.png
```

## Moving it to the work PC

1. Copy this folder. Nothing is machine specific.
2. Install Node.js if it is allowed, or unzip the portable Node build next to
   the project and call it by path.
3. Unzip platform-tools into `tools\platform-tools\`.
4. Plug the tablet in once and tap **Allow** when it asks about the new PC.
5. Run `npm start` and `npm run watch`.

To have it come up at logon, create a Task Scheduler task that runs
`powershell -ExecutionPolicy Bypass -File scripts\connect.ps1 -Watch` and another
that runs `node server\server.js`, both with the project folder as the start-in
directory.

If the work PC blocks unsigned executables outside Program Files, adb will not
run and nothing here can reach the tablet. Check that first.

## Layout

```
server/server.js      HTTP server, static files, /api/status, /api/action
server/collectors.js  CPU, memory, microphone, calendar, deck actions
server/outlook.ps1    Reads the Outlook calendar through COM
public/               The page the tablet shows
scripts/connect.ps1   adb reverse + open Chrome, with -Watch for auto-heal
scripts/screenshot.ps1
config.json
```

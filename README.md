# Weekly Planner

A minimal, dark, installable weekly planner with a Pomodoro timer.
Static site on GitHub Pages; Google Sheets is the only data store, reached
through a small Google Apps Script web app protected by a secret token.

```
Phone / laptop (PWA on GitHub Pages)
        │  HTTPS + token
        ▼
Apps Script web app  ──►  Google Sheet (Tasks · ParkingLot · Sessions)
```

## What the app can and can't do

The Apps Script exposes exactly three things, and nothing else:

| Client action           | What it touches in the sheet                                  |
|-------------------------|----------------------------------------------------------------|
| Read this week's tasks  | Reads `Tasks` (this week + unfinished tasks from earlier weeks) |
| Mark a task done        | Sets `status` = `done` and `done_at` on that one row            |
| Log a Pomodoro session  | Appends one row to `Sessions`                                   |

There is no add, edit or delete from the app. "This week" is worked out on
the server, so the app can't ask for other weeks. `ParkingLot` is never read
by the API, so it never shows up in the app. You add tasks and assign weeks
yourself, in the sheet or through Claude.

## Files

```
index.html             page markup
styles.css             all styling (change --accent to recolour)
js/api.js              talks to Apps Script; caches the week; queues sessions offline
js/timer.js            Pomodoro engine (timestamp based, survives reloads)
js/widget.js           desktop pop-out timer (Picture-in-Picture)
js/app.js              UI wiring, sound, notifications, wake lock
js/native-timer.js     Android app only: hands the timer to the native side
widget.html            desk widget page (flip clock); widget.css + js/desk.js
sw.js                  service worker (offline shell + notification clicks)
manifest.webmanifest   makes it installable
apps-script/Code.gs    the backend — paste into Apps Script
android/               Android app (Capacitor) + native timer and widget
desktop/               Windows app (Electron) wrapping widget.html
scripts/build-web.js   copies the site into www/ for the Android build
```

## Setup

### 1. The sheet and Apps Script

1. Open your sheet → **Extensions → Apps Script**.
2. Replace the contents of `Code.gs` with [`apps-script/Code.gs`](apps-script/Code.gs). Save.
   Because it's opened from the sheet, leave `SPREADSHEET_ID = ''`.
   Also set the sheet's sharing to **Restricted** — the app doesn't need link sharing,
   and the script runs as you.
3. In the function dropdown pick **`setup`** and press **Run**. Approve the permissions
   (Google will warn that the app is unverified — it's your own script; choose *Advanced → Go to…*).
   This:
   - creates the `Tasks`, `ParkingLot` and `Sessions` tabs with header rows (existing tabs and data are left alone),
   - generates a random token and prints it in the **Execution log**. Copy it.
4. **Deploy → New deployment →** type **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
   Copy the **Web app URL** (ends in `/exec`).

"Anyone" is required so the static site can reach it without a Google login;
the token is what actually protects it. If the token ever leaks, run
`rotateToken()` and paste the new one into the app.

**After editing `Code.gs`** you must deploy again: *Deploy → Manage deployments →
edit → Version: New version*. Otherwise the old code keeps running.

### 2. Adding tasks (in the sheet)

`Tasks` columns: `id | task | category | week_start | assigned_day | status | done_at`

- `id` — anything unique (`t1`, `t2`, …).
- `week_start` — the **Monday** of that week, as `30/11/2026` (or `2026-11-30`).
- `assigned_day` — the day you plan to do it, Monday to Saturday of that week,
  as `DD/MM/YYYY`. Leave blank if you haven't decided.
- `status` — `pending` (or blank). The app sets `done`.
- `done_at` — leave blank; the app fills it.

`setup()` formats the two date columns as plain text so Sheets won't convert
them. Columns are found by their header name, so the order is only for you.

**How the app orders tasks**
- Pending tasks are sorted by `assigned_day`, earliest first. Every task is
  equally important: there's no ranking by category or anything else, and
  tasks on the same day keep the sheet's order.
- Blank `assigned_day` goes to the end (**No day yet**).
- **Rollover:** a pending task whose day has passed is never hidden. It moves
  into **Today**, at the top, marked *carried over from …*. The same goes for
  pending tasks from an earlier week (with no day, they count from that
  week's Monday). They stay until you tap Done or change their day.

### 3. GitHub Pages

1. Make a new GitHub repo and push the contents of this folder to it.
2. Repo **Settings → Pages →** Source: *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. Open `https://<you>.github.io/<repo>/`, tap ⚙, paste the Web app URL and token, **Save**.
   It does a test call before saving.

The URL and token are kept in that browser's `localStorage` only. They're
never in the repo, so a public repo is fine. Enter them once on each device.

When you change any app file, bump `VERSION` in `sw.js` so installed copies update.

## Using it

- **Now / Next** — the top card shows the one task to do now (the first in
  the order above) and the next one under it. Below is the whole list:
  **Today** (incl. carried over), **Later this week**, **No day yet**, and
  **Done this week**.
- **Done** — tap once, it turns into **Sure?**, tap again within 3 s. The next
  task moves up straight away and the sheet is updated in the background; if
  that fails, the task comes back with an error. (There's no undo in the app
  on purpose; to undo, edit the sheet.) If a focus session is running on that
  task, it ends and its time is logged.
- **Start focus** — pick a task, total length, work length (default 40) and
  break length (default 20). It runs work → break → work … until the total is
  used; the last block is cut short if needed. Pause pushes the end time back.
  Every switch plays a soft chime and updates the notification.
- When the session ends (or you press **Stop**), one row is written to
  `Sessions`: start `date`, `task_id`, minutes actually worked, minutes of
  break, and `completed` (`TRUE` if the full total ran, `FALSE` if stopped
  early). Sessions under a minute aren't logged. If you're offline it's kept
  and sent next time the app is online.
- **Pop out** (desktop) — a small always-on-top window with the current task,
  countdown, time left, and the next pending task. It stays until you close it.

## Honest platform notes

### Desktop
- **Chrome / Edge (116+)**: *Pop out* uses Document Picture-in-Picture — a
  real always-on-top mini window. This is the best experience.
- **Safari**: falls back to video Picture-in-Picture (the widget is drawn into
  a video). Always on top, but no buttons inside it.
- **Firefox**: no Picture-in-Picture API for web pages, so it opens a small
  normal pop-up window. It is **not** always-on-top.
- If the main tab is in the background with no pop-out open, browsers slow
  its timers, so a chime can be up to about a minute late. The countdown
  itself is always right because it's based on clock time. Keeping the
  pop-out open avoids this.

### Android — use the APK (recommended)
The Android app (see **Android app** below) fixes the limits listed next: its
timer runs natively, alerts fire on time with the app closed, the
notification counts down live, and there's a home-screen widget.

### Android — website / installed PWA only
- **Install**: in Chrome, ⋮ → *Add to Home screen / Install app*. It then
  opens full-screen like an app.
- **No floating widget.** Web apps can't draw over other apps on Android
  (that needs the native "display over other apps" permission). Chrome's
  Picture-in-Picture for web pages works only for real videos, so the
  desktop pop-out isn't available.
- **The timer notification doesn't count down.** Web notifications are
  static. The app shows one notification that stays put and says e.g.
  *"Work until 14:40 · session ends 17:00"*, and it's replaced (with sound
  and vibration) at each switch.
- **Switches only fire while the app is alive.** Android freezes web pages
  in the background after a few minutes, and there's no supported way for a
  web app to schedule a notification for later (Chrome's Notification
  Triggers experiment was dropped; there's no push server here by design).
  So if you leave the app, the next "break time" alert may not arrive until
  you open it again. The timer will then catch up correctly and log the
  right minutes. To get reliable alerts on the phone: keep the app open,
  and tick **Keep screen awake** in the focus dialog.
- Notifications must be allowed for the site/app (you're asked when you
  start the first session).

### iPhone / iPad
- Install via Safari → Share → *Add to Home Screen*. Notifications only work
  from the installed app (iOS 16.4+). The same background limits as Android
  apply, and are stricter.

## Android app (APK with home-screen widget)

The same web app wrapped with [Capacitor](https://capacitorjs.com), plus a
small amount of native Java in `android/app/src/main/java/com/weeklyplanner/app/`:

| File | What it does |
|---|---|
| `TimerEngine.java` | The Pomodoro engine (same rules as `js/timer.js`), run natively so it keeps going with the app closed. Sets an exact alarm at the end of every block. |
| `AlarmReceiver.java` | Fires at each block end: switches work/break, chimes, updates widget + notification. Re-arms after a reboot. |
| `Notifier.java` | The ongoing notification (live countdown, Pause/Resume) and the switch alerts (soft chime). |
| `WidgetProvider.java` | The home-screen widget. |
| `ActionReceiver.java` | Widget/notification buttons: Pause/Resume and Done. |
| `Api.java` | Talks to the same Apps Script (read week, mark done, log session). |
| `PlannerPlugin.java` | Bridge between the web UI and the native timer. |

It uses the same Apps Script, sheet and token. No other services, no Play Store.

### The widget (4×3, resizable)
- **No session running:** NOW (or NOW · CARRIED OVER) and "1 OF 10 DONE" on
  top, the current task in large type with its category and day, a week bar
  with one segment per task (filled = done), then **NEXT** and **Done**. Same
  order as the app. Tap the widget to open the app and start a focus session
  there (there's no Skip on the widget on purpose).
- **During a session:** FOCUS/BREAK and the time left in the session on top,
  the task, a big countdown with the % of the current block, a progress bar
  that moves every 30 seconds, the next task, and two buttons:
  - **Pause / Resume**
  - **Done**: tap once (it turns into **Sure?**), tap again within 4 s.
    Ends the session (logged to `Sessions`) and marks the task done.
- **Done on the widget** shows the next task immediately, then saves; if saving
  fails the task comes back with a short message.
- The countdowns tick on their own. The progress bar is redrawn every 30 s
  only while a block is running, without waking the phone (it catches up when
  the screen turns on). The task list refreshes every 30 minutes, whenever you
  open the app, and whenever a task is marked done.

### Building the APK
Needs Node, Java 21 and the Android SDK (`ANDROID_HOME` pointing at it).
```powershell
npm install
npm run apk
```
The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.
After changing any web file, run `npm run apk` again (it copies the site into
the app). Bump `versionCode` in `android/app/build.gradle` for each new APK you install over an old one.

### Installing it on the phone
1. Copy `app-debug.apk` to the phone (USB, Drive, or a message to yourself).
2. Open it. Android asks to allow installs from that app (Files / Drive) —
   allow it once.
3. Open **Week**, allow notifications, tap ⚙ and enter the URL and token.
4. Long-press the home screen → **Widgets** → **Week** → drag it out.

### Honest limits of the Android app
- **Battery savers:** some phones (Xiaomi, Oppo, Vivo, OnePlus, Samsung's
  "deep sleep") stop apps' alarms anyway. If alerts are late, set Week's
  battery setting to **Unrestricted** (Settings → Apps → Week → Battery).
- **Timer per device:** a session started on the phone runs on the phone; the
  website on your PC has its own separate timer.
- **Debug signing:** the APK is signed with this PC's debug key. Updates must
  be built on the same PC (or with the same key), otherwise Android refuses to
  install over the old app and you'd have to uninstall first.

## Windows widget (dynamic island)

A thin dark strip across the whole top of the screen, like a menu bar: what
you're on (left), the time left in the block (middle), time left in the
session and the week count (right), and a progress line along its bottom
edge. It is one web page (`widget.html`, `widget.css`, `js/desk.js`, plus the
shared `js/api.js` and `js/timer.js`), so the same thing runs in two places:

| Where | How |
|---|---|
| **Windows app** (`desktop/`) | Always on top, opens when you sign in, lives in the tray (no taskbar button). Windows reserves the strip's 30 px like it does for the taskbar, so maximised windows start just below it. When a full-screen app runs (video, slides, games) the island steps aside. |
| **Any browser** | `https://vidhyesh03-debug.github.io/weekly-planner/widget.html`. The same island at the top of the page. |

**Opening it.** Rest the mouse on the time in the middle of the strip. It
drops down **compact**: just the timer (what's running, flip clock, progress,
Start / Pause / Stop / Step done). The **⌄ arrow** under the timer widens it
to the full width with a block on each side:

- **Task** (left): a drop-down with this week's open tasks from the sheet
  (carried-over ones marked), plus **My own tasks**: type any other task and
  press Enter. Pick one and Start. Under it, **Focus / Break / Session** for a
  normal Pomodoro, in any time: `25`, `7m`, `1h 30m`, `1:30`, `90s`.
- **Plan** (right): split the picked task into steps (see below).

Clicks pass through the strip except on the time, and the island folds away a
moment after the mouse leaves (the pin keeps it open; Esc closes it).
Toolbar: **⤢** full-screen timer, **pin**, **⚙** settings, **–** hide to tray.

- **Full screen**: a big flip clock with the task, the step, progress and
  Pause / Stop / Step done. Esc or the corner button leaves it.
- **Done** and **Stop** need a second press (**Sure?**) within 3 s. Done ends
  the session, logs it, and marks the task done in the sheet (an own task is
  just removed).
- **Settings**: Apps Script URL and token, **Island background** (how dark;
  default 62%), **Full screen background** (default 85%), Keep windows below
  the strip, Always on top, Open when I sign in.
- Chime and a Windows notification at each Focus/Rest switch and at the end.

### Session plan (break a task into steps)
- In the **Plan** block, add steps. Each step has **its own time**, any length
  (`25`, `7m`, `1h 10m`, `1:30`, `90s`), and there is one **break between
  steps** setting (default 5 min, 0 = no breaks).
- Rename a step or change its time in place, tick it off by hand, drag the
  ⋮⋮ grip to reorder, × to remove. **Clear ticked** removes finished steps.
- The summary shows the steps left, focus time + breaks and when you'd finish;
  the strip under it shows each step as wide as its time.
- **Start plan** runs the unticked steps in order: step 1 → break → step 2 → …
  The island shows **STEP 2 OF 4**, one segment per step filling as you go,
  time left in the plan, and **THEN** the step after. **Step done** ends a step
  early (during a break: **Skip break**).
- A step is ticked when its time runs out or you press Step done. When every
  step is ticked it says **ALL STEPS DONE** and Done is highlighted; the task
  is only marked done in the sheet when you press Done.
- A plan on a sheet task is logged as one row in Sessions (same columns).

**Kept on this computer only** (the widget's own storage, not the sheet):
your own tasks, plans, the picked task and the look. Sessions on **your own
tasks are not sent to the sheet**: the Apps Script only accepts ids of tasks
in the Tasks tab (by design, so junk can't be written to it).

### Building and installing (Windows)
```powershell
cd desktop
npm install
npm run dist
```
This writes `desktop/dist/Week-Widget-Setup.exe` (installs for your user only,
no admin, adds the sign-in entry) and `desktop/dist/Week-Widget-Portable.exe`
(runs without installing, good for trying it on another PC). `npm start` runs
it from source for testing (with separate settings, never added to sign-in).
On first start, open ⚙ and enter the Apps Script URL and token.

### Honest notes (Windows)
- The .exe files are not code-signed, so Windows SmartScreen says "Windows
  protected your PC": click **More info → Run anyway**. Work laptops may block
  unsigned apps completely; use the browser version there.
- **Timer per device:** a session started on the widget runs on that PC.
  Tasks, Done and Sessions are shared through the sheet.
- It's an Electron app (about 100 MB on disk, roughly 100 to 150 MB of memory).
- The strip is a separate always-on-top window as wide as the screen; the
  part below the island is invisible and lets clicks through. Reserving the
  top 30 px uses the Windows app-bar API (via the `koffi` package); Windows
  gives the space back when the widget quits, hides or crashes. Turn it off
  with Settings → Keep windows below the strip if you'd rather it float.
- At low background settings the open island can be hard to read over busy
  windows; raise Island background in Settings.

## Privacy and security notes

- The token is a long random string checked on every request. Anyone who has
  both the URL and the token can read your current week and mark tasks done
  or add session rows — nothing more. Keep it private; rotate if needed.
- The Apps Script runs as you, so it can access the sheet. Only the fields
  `id, task, category, week_start, assigned_day, status, done_at` of the visible tasks
  are ever sent to the browser.
- No analytics, no third-party scripts, no fonts from CDNs.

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
sw.js                  service worker (offline shell + notification clicks)
manifest.webmanifest   makes it installable
apps-script/Code.gs    the backend — paste into Apps Script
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

`Tasks` columns: `id | task | category | week_start | status | done_at`

- `id` — anything unique (`t1`, `t2`, …).
- `week_start` — the **Monday** of that week, as `2026-11-30` or day-first `30/11/2026`.
  `setup()` formats this column as plain text so Sheets won't convert it.
- `status` — `pending` (or blank). The app sets `done`.
- `done_at` — leave blank; the app fills it.

Any task with a `week_start` before this Monday that's still pending shows up
under **Carried over** (muted). To move it properly, change its `week_start`.

### 3. GitHub Pages

1. Make a new GitHub repo and push the contents of this folder to it.
2. Repo **Settings → Pages →** Source: *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. Open `https://<you>.github.io/<repo>/`, tap ⚙, paste the Web app URL and token, **Save**.
   It does a test call before saving.

The URL and token are kept in that browser's `localStorage` only. They're
never in the repo, so a public repo is fine. Enter them once on each device.

When you change any app file, bump `VERSION` in `sw.js` so installed copies update.

## Using it

- **Done** — tap once, it turns into **Sure?**, tap again within 3 s. (There's
  no undo in the app on purpose; to undo, edit the sheet.)
- **Category / Day** — the sheet has no "day" column, so *Day* view shows the
  open tasks on top, then Monday–Sunday with what you finished each day.
  *Category* groups this week's tasks by category.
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

### Android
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

## Privacy and security notes

- The token is a long random string checked on every request. Anyone who has
  both the URL and the token can read your current week and mark tasks done
  or add session rows — nothing more. Keep it private; rotate if needed.
- The Apps Script runs as you, so it can access the sheet. Only the fields
  `id, task, category, week_start, status, done_at` of the visible tasks
  are ever sent to the browser.
- No analytics, no third-party scripts, no fonts from CDNs.

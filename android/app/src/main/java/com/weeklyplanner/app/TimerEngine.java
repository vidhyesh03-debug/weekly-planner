package com.weeklyplanner.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The Pomodoro engine on Android. Same rules as js/timer.js, but native, so it
 * keeps going when the app is closed: an exact alarm fires at the end of every
 * block, moves to the next one, alerts, and updates the widget + notification.
 *
 * State (stored as JSON in Store.timer):
 *   taskId, taskTitle, workMin, breakMin, totalMin, startedAt, sessionEnd,
 *   phase ("work"|"break"), blockStart, blockEnd, paused, pausedAt, workMs, breakMs
 */
final class TimerEngine {
    private static final long MIN = 60_000L;
    static final ExecutorService IO = Executors.newSingleThreadExecutor();

    /** Set by PlannerPlugin so the open app hears about changes. */
    interface Listener { void onTimerEvent(String event, JSONObject summary); }
    static volatile Listener listener;

    private TimerEngine() {}

    /* ================= Actions ================= */

    static synchronized void start(Context c, String taskId, String title, int totalMin, int workMin, int breakMin) throws Exception {
        long now = System.currentTimeMillis();
        long total = totalMin * MIN;
        JSONObject s = new JSONObject()
                .put("taskId", taskId).put("taskTitle", title)
                .put("workMin", workMin).put("breakMin", breakMin).put("totalMin", totalMin)
                .put("startedAt", now).put("sessionEnd", now + total)
                .put("phase", "work").put("blockStart", now)
                .put("blockEnd", now + Math.min(workMin * MIN, total))
                .put("paused", false).put("pausedAt", 0)
                .put("workMs", 0).put("breakMs", 0);
        Store.setTimer(c, s);
        Notifier.alert(c, "Focus started", s);
        changed(c, "switch", null);
    }

    static synchronized void pause(Context c) throws Exception {
        JSONObject s = Store.timer(c);
        if (s == null || s.getBoolean("paused")) return;
        s.put("paused", true).put("pausedAt", System.currentTimeMillis());
        Store.setTimer(c, s);
        changed(c, "change", null);
    }

    /** Resuming pushes the block end and session end later by the paused time. */
    static synchronized void resume(Context c) throws Exception {
        JSONObject s = Store.timer(c);
        if (s == null || !s.getBoolean("paused")) return;
        long d = System.currentTimeMillis() - s.getLong("pausedAt");
        s.put("blockStart", s.getLong("blockStart") + d)
         .put("blockEnd", s.getLong("blockEnd") + d)
         .put("sessionEnd", s.getLong("sessionEnd") + d)
         .put("paused", false);
        Store.setTimer(c, s);
        changed(c, "change", null);
    }

    static synchronized void togglePause(Context c) throws Exception {
        JSONObject s = Store.timer(c);
        if (s == null) return;
        if (s.getBoolean("paused")) resume(c); else pause(c);
    }

    /** Ends the current block now and starts the next one (app only). */
    static synchronized void skip(Context c) throws Exception {
        JSONObject s = Store.timer(c);
        if (s == null) return;
        if (s.getBoolean("paused")) { resume(c); s = Store.timer(c); }
        long now = System.currentTimeMillis();
        closeBlock(s, now);
        if (now >= s.getLong("sessionEnd")) { finish(c, s, true); return; }
        nextBlock(s, now);
        Store.setTimer(c, s);
        Notifier.alert(c, null, s);
        changed(c, "switch", null);
    }

    /** Stops early; the time so far is logged. */
    static synchronized void stop(Context c) throws Exception {
        JSONObject s = Store.timer(c);
        if (s == null) return;
        closeBlock(s, s.getBoolean("paused") ? s.getLong("pausedAt") : System.currentTimeMillis());
        finish(c, s, false);
    }

    /** Called by the alarm (and on app resume): moves past any finished blocks. */
    static synchronized void advance(Context c) throws Exception {
        JSONObject s = Store.timer(c);
        if (s == null) { refreshUi(c); return; }
        if (s.getBoolean("paused")) { refreshUi(c); return; }
        long now = System.currentTimeMillis();
        boolean switched = false;
        while (now >= s.getLong("blockEnd")) {
            closeBlock(s, s.getLong("blockEnd"));
            if (s.getLong("blockEnd") >= s.getLong("sessionEnd")) { finish(c, s, true); return; }
            nextBlock(s, s.getLong("blockEnd"));
            switched = true;
        }
        Store.setTimer(c, s);
        if (switched) {
            Notifier.alert(c, null, s);
            changed(c, "switch", null);
        } else {
            refreshUi(c); // alarm fired a bit early or app resumed: just re-sync
        }
    }

    /* ================= Internals ================= */

    private static void closeBlock(JSONObject s, long at) throws Exception {
        long ms = Math.max(0, at - s.getLong("blockStart"));
        String key = "work".equals(s.getString("phase")) ? "workMs" : "breakMs";
        s.put(key, s.getLong(key) + ms);
    }

    private static void nextBlock(JSONObject s, long at) throws Exception {
        String next = "work".equals(s.getString("phase")) && s.getInt("breakMin") > 0 ? "break" : "work";
        long len = ("work".equals(next) ? s.getInt("workMin") : s.getInt("breakMin")) * MIN;
        s.put("phase", next).put("blockStart", at).put("blockEnd", Math.min(at + len, s.getLong("sessionEnd")));
    }

    private static void finish(Context c, JSONObject s, boolean completed) throws Exception {
        String date = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.US).format(new Date(s.getLong("startedAt")));
        JSONObject summary = new JSONObject()
                .put("date", date)
                .put("task_id", s.getString("taskId"))
                .put("taskTitle", s.getString("taskTitle"))
                .put("work_min", Math.round(s.getLong("workMs") / (double) MIN))
                .put("break_min", Math.round(s.getLong("breakMs") / (double) MIN))
                .put("completed", completed)
                .put("loggedNatively", true);
        Store.setTimer(c, null);
        Notifier.finished(c, summary);
        if (summary.getLong("work_min") >= 1) {
            final JSONObject row = new JSONObject()
                    .put("date", date).put("task_id", summary.get("task_id"))
                    .put("work_min", summary.get("work_min")).put("break_min", summary.get("break_min"))
                    .put("completed", completed);
            IO.execute(() -> Api.logSession(c, row));
        }
        changed(c, "finish", summary);
    }

    /** After every change: alarm, notification, widget, and the open app. */
    private static void changed(Context c, String event, JSONObject summary) {
        scheduleAlarm(c);
        refreshUi(c);
        Listener l = listener;
        if (l != null) l.onTimerEvent(event, summary);
    }

    static void refreshUi(Context c) {
        Notifier.ongoing(c, Store.timer(c));
        WidgetProvider.renderAll(c);
    }

    /** One exact alarm at the end of the current block (none when idle/paused). */
    static void scheduleAlarm(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = PendingIntent.getBroadcast(c, 1,
                new Intent(c, AlarmReceiver.class).setAction(AlarmReceiver.ACTION_BLOCK_END),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        am.cancel(pi);
        JSONObject s = Store.timer(c);
        if (s == null || s.optBoolean("paused")) return;
        long at = s.optLong("blockEnd");
        boolean exactOk = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        if (exactOk) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi); // may be a little late
        scheduleTick(c);
    }

    static final long TICK_MS = 30_000L;

    /**
     * Redraws the widget's progress bar every 30 s while a block is running.
     * Non-waking (RTC): if the screen is off nobody is looking, so the phone
     * is left asleep and the bar catches up when it wakes.
     */
    static void scheduleTick(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = PendingIntent.getBroadcast(c, 2,
                new Intent(c, AlarmReceiver.class).setAction(AlarmReceiver.ACTION_TICK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        am.cancel(pi);
        JSONObject s = Store.timer(c);
        if (s == null || s.optBoolean("paused")) return;
        long at = Math.min(System.currentTimeMillis() + TICK_MS, s.optLong("blockEnd"));
        boolean exactOk = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        if (exactOk) am.setExact(AlarmManager.RTC, at, pi);
        else am.set(AlarmManager.RTC, at, pi);
    }

    /** Current state for the web app: the stored timer, or null. */
    static JSONObject state(Context c) { return Store.timer(c); }
}

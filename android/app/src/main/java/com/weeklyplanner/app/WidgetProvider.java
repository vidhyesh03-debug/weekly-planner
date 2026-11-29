package com.weeklyplanner.app;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The home-screen widget.
 *
 * Running:  WORK · task · big countdown · "2:31:10 left" · Next: … · [Pause] [Done]
 * Idle:     NOW · current task · category · day · Next: … · [Done]
 *
 * "Current" and "next" follow the same order as the app: pending tasks by
 * assigned_day, earliest first, blank last; anything from an earlier day is
 * carried over (shown first, labelled).
 *
 * The countdowns are Android Chronometers, so they tick on their own without
 * the app waking up every second. The widget is redrawn only when something
 * changes (switch, pause, done, refresh).
 */
public class WidgetProvider extends AppWidgetProvider {
    private static volatile String status; // short message, e.g. "Saving…"

    @Override
    public void onUpdate(Context context, AppWidgetManager mgr, int[] ids) {
        final Context c = context.getApplicationContext();
        renderAll(c);
        // Periodic refresh (every 30 min) and first placement: fetch the week.
        final PendingResult r = goAsync();
        TimerEngine.IO.execute(() -> {
            try {
                ActionReceiver.refreshWeek(c);
                TimerEngine.advance(c); // catch up if an alarm was missed
            } catch (Exception ignored) {
            } finally {
                r.finish();
            }
        });
    }

    static void setStatus(Context c, String msg) {
        status = msg;
        renderAll(c);
    }

    static void renderAll(Context c) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(c);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(c, WidgetProvider.class));
        if (ids.length == 0) return;
        RemoteViews v = build(c);
        for (int id : ids) mgr.updateAppWidget(id, v);
    }

    private static RemoteViews build(Context c) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget_planner);
        v.setOnClickPendingIntent(R.id.w_root, Notifier.openApp(c));
        v.setOnClickPendingIntent(R.id.w_pause, ActionReceiver.pending(c, ActionReceiver.ACTION_TOGGLE_PAUSE));
        v.setOnClickPendingIntent(R.id.w_done, ActionReceiver.pending(c, ActionReceiver.ACTION_DONE));

        boolean armed = System.currentTimeMillis() - Store.doneArmedAt(c) < 4000;
        v.setTextViewText(R.id.w_done, armed ? "Sure?" : "Done");
        v.setInt(R.id.w_done, "setBackgroundResource", armed ? R.drawable.widget_btn_accent : R.drawable.widget_btn);
        v.setTextColor(R.id.w_done, c.getColor(armed ? R.color.planner_bg : R.color.planner_text));

        JSONObject s = Store.timer(c);
        if (!Store.configured(c)) {
            idle(v, "SETUP", "Open the app and add your API in ⚙", "", "", false);
        } else if (s != null) {
            running(c, v, s);
        } else {
            JSONObject first = pendingAt(c, 0, null);
            JSONObject next = pendingAt(c, 1, null);
            int[] counts = counts(c);
            String progress = counts[1] > 0 ? counts[0] + " of " + counts[1] + " done" : "";
            if (first == null) {
                idle(v, "THIS WEEK", counts[1] > 0 ? "All done for this week" : "No tasks this week", progress, "", false);
            } else {
                String label = isCarried(c, first) ? "NOW · CARRIED OVER" : "NOW";
                idle(v, label, first.optString("task"), meta(c, first, progress),
                        next == null ? "" : "Next: " + next.optString("task") + dayPart(next), true);
            }
        }
        if (status != null) v.setTextViewText(R.id.w_hint, status);
        if (status != null) v.setViewVisibility(R.id.w_hint, View.VISIBLE);
        return v;
    }

    private static void running(Context c, RemoteViews v, JSONObject s) {
        boolean paused = s.optBoolean("paused");
        boolean isBreak = "break".equals(s.optString("phase"));
        long now = System.currentTimeMillis();
        long ref = paused ? s.optLong("pausedAt") : now;
        long blockLeft = s.optLong("blockEnd") - ref;
        long totalLeft = s.optLong("sessionEnd") - ref;
        long elapsedNow = SystemClock.elapsedRealtime();

        v.setTextViewText(R.id.w_phase, (paused ? "PAUSED · " : "") + (isBreak ? "BREAK" : "WORK"));
        v.setTextViewText(R.id.w_task, s.optString("taskTitle"));
        v.setViewVisibility(R.id.w_clock, View.VISIBLE);
        v.setViewVisibility(R.id.w_total, View.VISIBLE);
        v.setViewVisibility(R.id.w_hint, View.GONE);
        v.setChronometer(R.id.w_clock, elapsedNow + blockLeft, null, !paused);
        v.setChronometerCountDown(R.id.w_clock, true);
        v.setChronometer(R.id.w_total, elapsedNow + totalLeft, "%s left in session", !paused);
        v.setChronometerCountDown(R.id.w_total, true);
        v.setTextColor(R.id.w_clock, c.getColor(isBreak || paused ? R.color.planner_muted : R.color.planner_accent));

        JSONObject next = pendingAt(c, 0, s.optString("taskId"));
        v.setTextViewText(R.id.w_next, next == null ? "" : "Next: " + next.optString("task") + dayPart(next));
        v.setViewVisibility(R.id.w_pause, View.VISIBLE);
        v.setViewVisibility(R.id.w_done, View.VISIBLE);
        v.setTextViewText(R.id.w_pause, paused ? "Resume" : "Pause");
    }

    private static void idle(RemoteViews v, String label, String title, String hint, String next, boolean showDone) {
        v.setTextViewText(R.id.w_phase, label);
        v.setTextViewText(R.id.w_task, title);
        v.setViewVisibility(R.id.w_clock, View.GONE);
        v.setViewVisibility(R.id.w_total, View.GONE);
        v.setViewVisibility(R.id.w_hint, View.VISIBLE);
        v.setTextViewText(R.id.w_hint, hint);
        v.setTextViewText(R.id.w_next, next);
        v.setViewVisibility(R.id.w_pause, View.GONE);
        v.setViewVisibility(R.id.w_done, showDone ? View.VISIBLE : View.GONE);
    }

    private static final String NO_DAY = "9999-99-99"; // sorts after every real date

    /**
     * Sort date, same rule as js/app.js: assigned_day; for a task from an
     * earlier week with no day, that week's Monday; otherwise last.
     */
    private static String sortKey(JSONObject t, String weekStart) {
        String ad = t.optString("assigned_day", "");
        if (!ad.isEmpty()) return ad;
        String ws = t.optString("week_start", "");
        if (!ws.isEmpty() && ws.compareTo(weekStart) < 0) return ws;
        return NO_DAY;
    }

    private static String today() {
        return new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date());
    }

    /** Still pending from an earlier day or week: rolled over into today. */
    static boolean isCarried(Context c, JSONObject t) {
        JSONObject w = Store.week(c);
        String k = sortKey(t, w == null ? "" : w.optString("weekStart"));
        return !NO_DAY.equals(k) && k.compareTo(today()) < 0;
    }

    /** All pending tasks, earliest assigned_day first, blank last, ties in sheet order. */
    static java.util.List<JSONObject> sortedPending(Context c) {
        java.util.List<JSONObject> out = new java.util.ArrayList<>();
        JSONObject w = Store.week(c);
        if (w == null) return out;
        final String weekStart = w.optString("weekStart");
        for (String key : new String[]{"tasks", "carryOver"}) {
            JSONArray a = w.optJSONArray(key);
            if (a == null) continue;
            for (int i = 0; i < a.length(); i++) {
                JSONObject t = a.optJSONObject(i);
                if (t != null && !"done".equals(t.optString("status"))) out.add(t);
            }
        }
        // List.sort is stable, so equal dates keep the sheet's order.
        out.sort((x, y) -> sortKey(x, weekStart).compareTo(sortKey(y, weekStart)));
        return out;
    }

    /** The index-th task in that order, skipping excludeId. */
    static JSONObject pendingAt(Context c, int index, String excludeId) {
        int n = 0;
        for (JSONObject t : sortedPending(c)) {
            if (excludeId != null && excludeId.equals(t.optString("id"))) continue;
            if (n++ == index) return t;
        }
        return null;
    }

    /** " · Tue 1 Dec" for a task with an assigned day, else "". */
    private static String dayPart(JSONObject t) {
        String d = t.optString("assigned_day", "");
        return d.isEmpty() ? "" : " · " + dayLabel(d);
    }

    private static String dayLabel(String ymd) {
        try {
            java.util.Date d = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).parse(ymd);
            return new java.text.SimpleDateFormat("EEE d MMM", java.util.Locale.getDefault()).format(d);
        } catch (Exception e) {
            return ymd;
        }
    }

    /** "Health · carried over from Fri 27 Nov · 1 of 9 done" */
    private static String meta(Context c, JSONObject t, String progress) {
        StringBuilder b = new StringBuilder();
        String cat = t.optString("category", "");
        if (!cat.isEmpty()) b.append(cat);
        JSONObject w = Store.week(c);
        String k = sortKey(t, w == null ? "" : w.optString("weekStart"));
        String ad = t.optString("assigned_day", "");
        String day = isCarried(c, t) ? "carried over from " + dayLabel(k) : ad.isEmpty() ? "" : dayLabel(ad);
        if (!day.isEmpty()) b.append(b.length() > 0 ? " · " : "").append(day);
        if (!progress.isEmpty()) b.append(b.length() > 0 ? " · " : "").append(progress);
        return b.toString();
    }

    /** {done, total} for this week's tasks (carry-over not counted). */
    private static int[] counts(Context c) {
        JSONObject w = Store.week(c);
        JSONArray a = w == null ? null : w.optJSONArray("tasks");
        if (a == null) return new int[]{0, 0};
        int done = 0;
        for (int i = 0; i < a.length(); i++) if ("done".equals(a.optJSONObject(i).optString("status"))) done++;
        return new int[]{done, a.length()};
    }
}

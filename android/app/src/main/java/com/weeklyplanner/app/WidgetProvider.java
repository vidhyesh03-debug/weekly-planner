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
 * Running:  FOCUS/BREAK · time left in session · task · big countdown · live
 *           block progress bar · Next · [Pause] [Done]
 * Idle:     NOW · "1 OF 10 DONE" · big current task · category · day ·
 *           week bar (one segment per task) · Next · [Done]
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
        int[] counts = counts(c);
        if (!Store.configured(c)) {
            idle(c, v, "SETUP", false, "Open the app and add your API in ⚙", "", "", false, counts);
        } else if (s != null) {
            running(c, v, s);
        } else {
            JSONObject first = pendingAt(c, 0, null);
            JSONObject next = pendingAt(c, 1, null);
            if (first == null) {
                idle(c, v, "THIS WEEK", false, counts[1] > 0 ? "All done for this week" : "No tasks this week",
                        counts[1] > 0 ? "Nice work." : "Add tasks to the sheet.", "", false, counts);
            } else {
                boolean carried = isCarried(c, first);
                idle(c, v, carried ? "NOW · CARRIED OVER" : "NOW", carried, first.optString("task"), meta(c, first),
                        next == null ? "" : next.optString("task") + dayPart(next), true, counts);
            }
        }
        if (status != null) {
            v.setTextViewText(R.id.w_hint, status);
            v.setViewVisibility(R.id.w_hint, View.VISIBLE);
        }
        return v;
    }

    private static void running(Context c, RemoteViews v, JSONObject s) {
        boolean paused = s.optBoolean("paused");
        boolean isBreak = "break".equals(s.optString("phase"));
        long now = System.currentTimeMillis();
        long ref = paused ? s.optLong("pausedAt") : now;
        long blockLen = Math.max(1, s.optLong("blockEnd") - s.optLong("blockStart"));
        long blockLeft = s.optLong("blockEnd") - ref;
        long totalLeft = s.optLong("sessionEnd") - ref;
        long elapsedNow = SystemClock.elapsedRealtime();
        int pct = (int) Math.max(0, Math.min(100, 100 - blockLeft * 100 / blockLen));
        boolean quiet = isBreak || paused;

        v.setTextViewText(R.id.w_phase, (paused ? "PAUSED · " : "") + (isBreak ? "BREAK" : "FOCUS"));
        v.setTextColor(R.id.w_phase, c.getColor(quiet ? R.color.planner_muted : R.color.planner_accent));
        v.setTextViewText(R.id.w_task, s.optString("taskTitle"));
        v.setInt(R.id.w_task, "setMaxLines", 1);
        v.setTextViewTextSize(R.id.w_task, android.util.TypedValue.COMPLEX_UNIT_SP, 18);
        v.setViewVisibility(R.id.w_hint, View.GONE);

        // Header right: whole session left, ticking on its own
        v.setViewVisibility(R.id.w_corner, View.GONE);
        v.setViewVisibility(R.id.w_total, View.VISIBLE);
        v.setChronometer(R.id.w_total, elapsedNow + totalLeft, "%s LEFT", !paused);
        v.setChronometerCountDown(R.id.w_total, true);

        // Big block countdown + % of this block
        v.setViewVisibility(R.id.w_clock_row, View.VISIBLE);
        v.setChronometer(R.id.w_clock, elapsedNow + blockLeft, null, !paused);
        v.setChronometerCountDown(R.id.w_clock, true);
        v.setTextColor(R.id.w_clock, c.getColor(quiet ? R.color.planner_muted : R.color.planner_accent));
        v.setTextViewText(R.id.w_pct, pct + "%");

        // Live bar (redrawn every 30 s by TimerEngine's tick while running)
        v.setViewVisibility(R.id.w_segments, View.GONE);
        v.setViewVisibility(R.id.w_weekbar, View.GONE);
        v.setViewVisibility(R.id.w_bar, quiet ? View.GONE : View.VISIBLE);
        v.setViewVisibility(R.id.w_bar_break, quiet ? View.VISIBLE : View.GONE);
        v.setProgressBar(quiet ? R.id.w_bar_break : R.id.w_bar, 1000, (int) (1000 - blockLeft * 1000 / blockLen), false);

        JSONObject next = pendingAt(c, 0, s.optString("taskId"));
        nextRow(v, next == null ? "" : next.optString("task") + dayPart(next));
        v.setViewVisibility(R.id.w_pause, View.VISIBLE);
        v.setViewVisibility(R.id.w_done, View.VISIBLE);
        v.setTextViewText(R.id.w_pause, paused ? "Resume" : "Pause");
    }

    private static void idle(Context c, RemoteViews v, String label, boolean carried, String title, String hint,
                             String next, boolean showDone, int[] counts) {
        v.setTextViewText(R.id.w_phase, label);
        v.setTextColor(R.id.w_phase, c.getColor(carried ? R.color.planner_carried : R.color.planner_accent));
        v.setTextViewText(R.id.w_task, title);
        v.setInt(R.id.w_task, "setMaxLines", 2);
        v.setTextViewTextSize(R.id.w_task, android.util.TypedValue.COMPLEX_UNIT_SP, 22);
        v.setViewVisibility(R.id.w_hint, hint.isEmpty() ? View.GONE : View.VISIBLE);
        v.setTextViewText(R.id.w_hint, hint);

        v.setViewVisibility(R.id.w_total, View.GONE);
        v.setViewVisibility(R.id.w_clock_row, View.GONE);
        v.setViewVisibility(R.id.w_bar, View.GONE);
        v.setViewVisibility(R.id.w_bar_break, View.GONE);

        // Week progress: header text + a segment per task (or one bar if many)
        int done = counts[0], total = counts[1];
        v.setViewVisibility(R.id.w_corner, total > 0 ? View.VISIBLE : View.GONE);
        v.setTextViewText(R.id.w_corner, done + " OF " + total + " DONE");
        v.removeAllViews(R.id.w_segments);
        if (total == 0) {
            v.setViewVisibility(R.id.w_segments, View.GONE);
            v.setViewVisibility(R.id.w_weekbar, View.GONE);
        } else if (total <= MAX_SEGMENTS) {
            v.setViewVisibility(R.id.w_segments, View.VISIBLE);
            v.setViewVisibility(R.id.w_weekbar, View.GONE);
            for (int i = 0; i < total; i++) {
                int layout = i < done ? R.layout.widget_seg_done
                        : (i == done && showDone) ? R.layout.widget_seg_now : R.layout.widget_seg_todo;
                v.addView(R.id.w_segments, new RemoteViews(c.getPackageName(), layout));
            }
        } else {
            v.setViewVisibility(R.id.w_segments, View.GONE);
            v.setViewVisibility(R.id.w_weekbar, View.VISIBLE);
            v.setProgressBar(R.id.w_weekbar, total, done, false);
        }

        nextRow(v, next);
        v.setViewVisibility(R.id.w_pause, View.GONE);
        v.setViewVisibility(R.id.w_done, showDone ? View.VISIBLE : View.GONE);
    }

    /** "NEXT" + the task, or nothing at all when there is no next task. */
    private static void nextRow(RemoteViews v, String next) {
        int vis = next.isEmpty() ? View.INVISIBLE : View.VISIBLE;
        v.setViewVisibility(R.id.w_next_label, vis);
        v.setViewVisibility(R.id.w_next, vis);
        v.setTextViewText(R.id.w_next, next);
    }

    private static final int MAX_SEGMENTS = 16; // more tasks than this: one continuous bar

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

    /** "Health · carried over from Fri 27 Nov" */
    private static String meta(Context c, JSONObject t) {
        StringBuilder b = new StringBuilder();
        String cat = t.optString("category", "");
        if (!cat.isEmpty()) b.append(cat);
        JSONObject w = Store.week(c);
        String k = sortKey(t, w == null ? "" : w.optString("weekStart"));
        String ad = t.optString("assigned_day", "");
        String day = isCarried(c, t) ? "carried over from " + dayLabel(k) : ad.isEmpty() ? "" : dayLabel(ad);
        if (!day.isEmpty()) b.append(b.length() > 0 ? " · " : "").append(day);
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

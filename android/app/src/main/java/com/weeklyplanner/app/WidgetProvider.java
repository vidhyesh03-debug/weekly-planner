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
 * Idle:     THIS WEEK · first pending task · "Open the app to start focus" · Next: … · [Done]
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
            idle(v, "SETUP", "Open the app and add your API in ⚙", "", false);
        } else if (s != null) {
            running(c, v, s);
        } else {
            JSONObject first = pendingAt(c, 0, null);
            JSONObject next = pendingAt(c, 1, null);
            int[] counts = counts(c);
            String label = counts[1] > 0 ? "THIS WEEK · " + counts[0] + " OF " + counts[1] + " DONE" : "THIS WEEK";
            if (first == null) {
                idle(v, label, counts[1] > 0 ? "All done for this week" : "No tasks this week", "", false);
            } else {
                idle(v, label, first.optString("task"), next == null ? "" : "Next: " + next.optString("task"), true);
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
        v.setTextViewText(R.id.w_next, next == null ? "" : "Next: " + next.optString("task"));
        v.setViewVisibility(R.id.w_pause, View.VISIBLE);
        v.setViewVisibility(R.id.w_done, View.VISIBLE);
        v.setTextViewText(R.id.w_pause, paused ? "Resume" : "Pause");
    }

    private static void idle(RemoteViews v, String label, String title, String next, boolean showDone) {
        v.setTextViewText(R.id.w_phase, label);
        v.setTextViewText(R.id.w_task, title);
        v.setViewVisibility(R.id.w_clock, View.GONE);
        v.setViewVisibility(R.id.w_total, View.GONE);
        v.setViewVisibility(R.id.w_hint, View.VISIBLE);
        v.setTextViewText(R.id.w_hint, showDone ? "Tap to open · start focus in the app" : "");
        v.setTextViewText(R.id.w_next, next);
        v.setViewVisibility(R.id.w_pause, View.GONE);
        v.setViewVisibility(R.id.w_done, showDone ? View.VISIBLE : View.GONE);
    }

    /**
     * The index-th pending task, in the same order as the app (this week's
     * tasks, then carry-over), skipping excludeId.
     */
    static JSONObject pendingAt(Context c, int index, String excludeId) {
        JSONObject w = Store.week(c);
        if (w == null) return null;
        int n = 0;
        for (String key : new String[]{"tasks", "carryOver"}) {
            JSONArray a = w.optJSONArray(key);
            if (a == null) continue;
            for (int i = 0; i < a.length(); i++) {
                JSONObject t = a.optJSONObject(i);
                if (t == null || "done".equals(t.optString("status"))) continue;
                if (excludeId != null && excludeId.equals(t.optString("id"))) continue;
                if (n++ == index) return t;
            }
        }
        return null;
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

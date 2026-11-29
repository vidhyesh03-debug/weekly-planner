package com.weeklyplanner.app;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONObject;

/**
 * Button taps from the widget and the notification:
 *   TOGGLE_PAUSE — pause/resume the running session
 *   DONE         — tap once to arm ("Sure?"), again within 4 s to confirm.
 *                  While a session runs: ends it (logged) and marks its task done.
 *                  When idle: marks the task shown on the widget done.
 *   REFRESH      — reload this week's tasks
 */
public class ActionReceiver extends BroadcastReceiver {
    static final String ACTION_TOGGLE_PAUSE = "com.weeklyplanner.app.TOGGLE_PAUSE";
    static final String ACTION_DONE = "com.weeklyplanner.app.DONE";
    static final String ACTION_REFRESH = "com.weeklyplanner.app.REFRESH";
    private static final long CONFIRM_MS = 4000;

    static PendingIntent pending(Context c, String action) {
        Intent i = new Intent(c, ActionReceiver.class).setAction(action);
        return PendingIntent.getBroadcast(c, action.hashCode(), i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        final Context c = context.getApplicationContext();
        final String action = intent.getAction();

        if (ACTION_DONE.equals(action) && System.currentTimeMillis() - Store.doneArmedAt(c) > CONFIRM_MS) {
            // First tap: show "Sure?" and switch back after a few seconds.
            // Return right away: Android delivers taps to this receiver one at
            // a time, so holding on here would delay the confirming tap.
            Store.setDoneArmedAt(c, System.currentTimeMillis());
            WidgetProvider.renderAll(c);
            new Handler(Looper.getMainLooper()).postDelayed(() -> WidgetProvider.renderAll(c), CONFIRM_MS + 200);
            return;
        }

        final PendingResult result = goAsync();
        TimerEngine.IO.execute(() -> {
            try {
                if (ACTION_TOGGLE_PAUSE.equals(action)) {
                    TimerEngine.togglePause(c);
                } else if (ACTION_DONE.equals(action)) {
                    Store.setDoneArmedAt(c, 0);
                    String id = currentTaskId(c);
                    if (id != null) {
                        // A session on this task ends here (its time is logged).
                        JSONObject t = Store.timer(c);
                        if (t != null && id.equals(t.optString("taskId"))) TimerEngine.stop(c);
                        // Show it done right away, so the next task comes up immediately...
                        Api.setCachedStatus(c, id, "done", "");
                        WidgetProvider.setStatus(c, null);
                        // ...then save it. If that fails, bring the task back.
                        try {
                            Api.markDone(c, id);
                        } catch (Exception e) {
                            android.util.Log.w("PlannerApi", "Mark done failed", e);
                            Api.setCachedStatus(c, id, "pending", "");
                            WidgetProvider.setStatus(c, "Couldn't save: " + e.getMessage());
                        }
                    }
                    WidgetProvider.renderAll(c);
                    PlannerPlugin.notifyWeekChanged();
                } else if (ACTION_REFRESH.equals(action)) {
                    refreshWeek(c);
                }
            } catch (Exception ignored) {
            } finally {
                result.finish();
            }
        });
    }

    /** The task the widget is showing: the running one, else the first pending. */
    static String currentTaskId(Context c) {
        JSONObject t = Store.timer(c);
        if (t != null) return t.optString("taskId");
        JSONObject first = WidgetProvider.pendingAt(c, 0, null);
        return first == null ? null : first.optString("id");
    }

    static void refreshWeek(Context c) {
        if (!Store.configured(c)) return;
        try {
            WidgetProvider.setStatus(c, null);
            Api.fetchWeek(c);
            Api.flushOutbox(c);
        } catch (Exception e) {
            WidgetProvider.setStatus(c, "Offline");
        }
        WidgetProvider.renderAll(c);
    }
}

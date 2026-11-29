package com.weeklyplanner.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;

import org.json.JSONObject;

import java.text.DateFormat;
import java.util.Date;

/**
 * Two kinds of notification:
 *  - "timer": one quiet, ongoing notification with a live countdown while a
 *    session runs (Android draws the countdown itself; no updates needed).
 *  - "alerts": a short alert with the soft chime at every work/break switch.
 */
final class Notifier {
    private static final String CH_TIMER = "timer";
    private static final String CH_ALERTS = "alerts_v1";
    private static final int ID_ONGOING = 1;
    private static final int ID_ALERT = 2;

    private Notifier() {}

    static void createChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);

        NotificationChannel timer = new NotificationChannel(CH_TIMER, "Running timer", NotificationManager.IMPORTANCE_LOW);
        timer.setDescription("Countdown while a focus session runs");
        timer.setShowBadge(false);
        timer.setSound(null, null);
        nm.createNotificationChannel(timer);

        NotificationChannel alerts = new NotificationChannel(CH_ALERTS, "Work / break alerts", NotificationManager.IMPORTANCE_HIGH);
        alerts.setDescription("Soft chime when it's time to switch");
        alerts.setSound(chimeUri(c), new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        alerts.enableVibration(true);
        alerts.setVibrationPattern(new long[]{0, 120, 120, 120});
        nm.createNotificationChannel(alerts);
    }

    private static Uri chimeUri(Context c) {
        return Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + c.getPackageName() + "/" + R.raw.chime);
    }

    /** The ongoing countdown notification; cancelled when idle. */
    static void ongoing(Context c, JSONObject s) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (s == null) { nm.cancel(ID_ONGOING); return; }
        createChannels(c);
        boolean paused = s.optBoolean("paused");
        boolean isBreak = "break".equals(s.optString("phase"));
        long blockEnd = s.optLong("blockEnd");
        long sessionEnd = s.optLong("sessionEnd");

        String text;
        if (paused) {
            long left = blockEnd - s.optLong("pausedAt");
            text = "Paused · " + fmt(left) + " left in " + (isBreak ? "break" : "work");
        } else {
            text = (isBreak ? "Break" : "Work") + " until " + time(blockEnd) + " · session ends " + time(sessionEnd);
        }

        Notification.Builder b = builder(c, CH_TIMER)
                .setSmallIcon(R.drawable.ic_stat_timer)
                .setContentTitle(s.optString("taskTitle"))
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(openApp(c))
                .setCategory(Notification.CATEGORY_PROGRESS)
                .addAction(new Notification.Action.Builder(null, paused ? "Resume" : "Pause",
                        ActionReceiver.pending(c, ActionReceiver.ACTION_TOGGLE_PAUSE)).build());
        if (!paused && Build.VERSION.SDK_INT >= 24) {
            b.setWhen(blockEnd).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true);
        } else {
            b.setShowWhen(false);
        }
        notifySafe(c, ID_ONGOING, b.build());
    }

    /** Chime + heads-up at a switch. title==null picks "Break time"/"Back to work". */
    static void alert(Context c, String title, JSONObject s) {
        createChannels(c);
        boolean isBreak = "break".equals(s.optString("phase"));
        if (title == null) title = isBreak ? "Break time" : "Back to work";
        String body = s.optString("taskTitle") + "\n" + (isBreak ? "Break" : "Work") + " until "
                + time(s.optLong("blockEnd")) + " · session ends " + time(s.optLong("sessionEnd"));
        Notification.Builder b = builder(c, CH_ALERTS)
                .setSmallIcon(R.drawable.ic_stat_timer)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(openApp(c));
        if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(60_000);
        notifySafe(c, ID_ALERT, b.build());
    }

    static void finished(Context c, JSONObject summary) {
        createChannels(c);
        String body = summary.optString("taskTitle") + " · " + summary.optLong("work_min") + " min worked";
        Notification.Builder b = builder(c, CH_ALERTS)
                .setSmallIcon(R.drawable.ic_stat_timer)
                .setContentTitle(summary.optBoolean("completed") ? "Session finished" : "Session stopped")
                .setContentText(body)
                .setAutoCancel(true)
                .setContentIntent(openApp(c));
        notifySafe(c, ID_ALERT, b.build());
    }

    /* ---- helpers ---- */

    @SuppressWarnings("deprecation")
    private static Notification.Builder builder(Context c, String channel) {
        return Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, channel) : new Notification.Builder(c);
    }

    private static void notifySafe(Context c, int id, Notification n) {
        try {
            ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).notify(id, n);
        } catch (SecurityException ignored) { /* notifications not allowed */ }
    }

    static PendingIntent openApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static String time(long ms) {
        return DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(ms));
    }

    /** "mm:ss" or "h:mm:ss". */
    static String fmt(long ms) {
        long t = (long) Math.ceil(Math.max(0, ms) / 1000.0);
        long h = t / 3600, m = (t % 3600) / 60, sec = t % 60;
        return h > 0 ? String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, sec)
                     : String.format(java.util.Locale.US, "%02d:%02d", m, sec);
    }
}

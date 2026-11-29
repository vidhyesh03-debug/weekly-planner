package com.weeklyplanner.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Fires at the end of each block (exact alarm), and after a reboot or app
 * update, when alarms have to be set again.
 */
public class AlarmReceiver extends BroadcastReceiver {
    static final String ACTION_BLOCK_END = "com.weeklyplanner.app.BLOCK_END";

    @Override
    public void onReceive(Context context, Intent intent) {
        final Context c = context.getApplicationContext();
        final PendingResult done = goAsync();
        TimerEngine.IO.execute(() -> {
            try {
                // advance() handles block end; after boot it just re-syncs and
                // re-schedules (a block that ended while off is caught up here).
                TimerEngine.advance(c);
                TimerEngine.scheduleAlarm(c);
                Api.flushOutbox(c);
            } catch (Exception ignored) {
            } finally {
                done.finish();
            }
        });
    }
}

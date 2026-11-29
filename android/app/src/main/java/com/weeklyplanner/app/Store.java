package com.weeklyplanner.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Small wrapper around SharedPreferences. Everything the native side needs to
 * remember lives here: API config, the cached week, the running timer, and
 * sessions waiting to be sent.
 */
final class Store {
    private static final String PREFS = "planner";

    private Store() {}

    private static SharedPreferences p(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /* ---- API config (set from the app's Settings screen) ---- */

    static void setConfig(Context c, String url, String token, String tz) {
        p(c).edit().putString("url", url).putString("token", token).putString("tz", tz).apply();
    }
    static String url(Context c) { return p(c).getString("url", ""); }
    static String token(Context c) { return p(c).getString("token", ""); }
    static String tz(Context c) { return p(c).getString("tz", java.util.TimeZone.getDefault().getID()); }
    static boolean configured(Context c) { return !url(c).isEmpty() && !token(c).isEmpty(); }

    /* ---- Cached week: { weekStart, tasks:[...], carryOver:[...] } ---- */

    static JSONObject week(Context c) { return readObj(c, "week"); }
    static void setWeek(Context c, JSONObject w) { p(c).edit().putString("week", w == null ? null : w.toString()).apply(); }

    /* ---- Running timer (null when idle) ---- */

    static JSONObject timer(Context c) { return readObj(c, "timer"); }
    static void setTimer(Context c, JSONObject t) { p(c).edit().putString("timer", t == null ? null : t.toString()).apply(); }

    /* ---- Session outbox (sessions that failed to send) ---- */

    static JSONArray outbox(Context c) {
        try { return new JSONArray(p(c).getString("outbox", "[]")); } catch (Exception e) { return new JSONArray(); }
    }
    static void setOutbox(Context c, JSONArray a) { p(c).edit().putString("outbox", a.toString()).apply(); }

    /* ---- Widget "Done" two-tap confirm ---- */

    static long doneArmedAt(Context c) { return p(c).getLong("doneArmedAt", 0); }
    static void setDoneArmedAt(Context c, long t) { p(c).edit().putLong("doneArmedAt", t).apply(); }

    private static JSONObject readObj(Context c, String key) {
        String s = p(c).getString(key, null);
        if (s == null) return null;
        try { return new JSONObject(s); } catch (Exception e) { return null; }
    }
}

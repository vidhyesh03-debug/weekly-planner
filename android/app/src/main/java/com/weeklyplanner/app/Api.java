package com.weeklyplanner.app;

import android.content.Context;
import android.net.Uri;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Native client for the Apps Script API, used by the widget and the background
 * timer when the app isn't open. Same three actions as the web app:
 * read the week, mark a task done, log a session. Call only off the main thread.
 */
final class Api {
    private static final String TAG = "PlannerApi";
    private Api() {}

    /** GET ?action=week — also refreshes the cached week. */
    static JSONObject fetchWeek(Context c) throws Exception {
        Uri u = Uri.parse(Store.url(c)).buildUpon()
                .appendQueryParameter("action", "week")
                .appendQueryParameter("tz", Store.tz(c))
                .appendQueryParameter("token", Store.token(c))
                .build();
        JSONObject res = check(request(u.toString(), "GET", null));
        Store.setWeek(c, res);
        return res;
    }

    /** POST {action:"done"} and update the cached week. */
    static void markDone(Context c, String taskId) throws Exception {
        JSONObject body = new JSONObject()
                .put("action", "done").put("id", taskId)
                .put("tz", Store.tz(c)).put("token", Store.token(c));
        JSONObject res = check(request(Store.url(c), "POST", body.toString()));
        setCachedStatus(c, taskId, "done", res.optString("done_at", ""));
    }

    /** Queues a session row and tries to send everything queued. */
    static void logSession(Context c, JSONObject session) {
        synchronized (Api.class) {
            JSONArray box = Store.outbox(c);
            box.put(session);
            Store.setOutbox(c, box);
        }
        flushOutbox(c);
    }

    /** Sends queued sessions; stops at the first network failure. */
    static synchronized void flushOutbox(Context c) {
        if (!Store.configured(c)) return;
        JSONArray box = Store.outbox(c);
        while (box.length() > 0) {
            try {
                JSONObject body = new JSONObject(box.getJSONObject(0).toString())
                        .put("action", "session").put("token", Store.token(c));
                check(request(Store.url(c), "POST", body.toString()));
            } catch (ApiError e) {
                // Server rejected it as invalid: drop it rather than retry forever.
                Log.w(TAG, "Session rejected: " + e.getMessage());
            } catch (Exception e) {
                Log.w(TAG, "Session not sent, will retry", e);
                return; // offline etc. — keep it for next time
            }
            JSONArray rest = new JSONArray();
            for (int i = 1; i < box.length(); i++) rest.put(box.opt(i));
            box = rest;
            Store.setOutbox(c, box);
        }
    }

    /**
     * Sets a task's status in the cached week (used to show Done instantly,
     * and to undo that if saving fails). Rows are kept; done ones are skipped
     * when the widget picks the current and next task.
     */
    static synchronized void setCachedStatus(Context c, String id, String status, String doneAt) {
        JSONObject w = Store.week(c);
        if (w == null) return;
        for (String key : new String[]{"tasks", "carryOver"}) {
            JSONArray a = w.optJSONArray(key);
            if (a == null) continue;
            for (int i = 0; i < a.length(); i++) {
                JSONObject t = a.optJSONObject(i);
                if (t != null && id.equals(t.optString("id"))) {
                    try { t.put("status", status).put("done_at", doneAt); } catch (Exception ignored) {}
                }
            }
        }
        Store.setWeek(c, w);
    }

    /** An error message returned by the server ({ok:false}). */
    static final class ApiError extends Exception {
        ApiError(String m) { super(m); }
    }

    private static JSONObject check(String text) throws Exception {
        JSONObject o = new JSONObject(text);
        if (!o.optBoolean("ok")) throw new ApiError(o.optString("error", "Request failed"));
        return o;
    }

    /**
     * Apps Script answers with a 302 to googleusercontent.com, where the
     * result is fetched with GET. Redirects are followed by hand so this also
     * works for POST.
     */
    private static String request(String url, String method, String body) throws Exception {
        for (int hop = 0; hop < 5; hop++) {
            HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
            con.setInstanceFollowRedirects(false);
            con.setConnectTimeout(15000);
            con.setReadTimeout(20000);
            con.setRequestMethod(method);
            if (body != null) {
                con.setDoOutput(true);
                con.setRequestProperty("Content-Type", "text/plain;charset=utf-8");
                try (OutputStream os = con.getOutputStream()) {
                    os.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = con.getResponseCode();
            if (code >= 300 && code < 400) {
                url = con.getHeaderField("Location");
                con.disconnect();
                method = "GET";
                body = null;
                continue;
            }
            if (code != 200) throw new Exception("Server error " + code);
            try (InputStream in = con.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                return out.toString("UTF-8");
            } finally {
                con.disconnect();
            }
        }
        throw new Exception("Too many redirects");
    }
}

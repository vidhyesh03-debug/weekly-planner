package com.weeklyplanner.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * Bridge between the web app (js/native-timer.js) and the native timer/widget.
 * In the Android app the native side owns the timer, so it keeps running
 * after the app is closed; the web UI just displays it and sends commands.
 *
 * Events to JS:  "timer" {event: "switch"|"change"|"finish", summary?}
 *                "week"  {} — the widget marked a task done; reload the week
 */
@CapacitorPlugin(name = "Planner")
public class PlannerPlugin extends Plugin {
    private static PlannerPlugin instance;

    @Override
    public void load() {
        instance = this;
        TimerEngine.listener = (event, summary) -> {
            JSObject data = new JSObject();
            data.put("event", event);
            if (summary != null) data.put("summary", summary);
            notifyListeners("timer", data);
        };
    }

    static void notifyWeekChanged() {
        PlannerPlugin p = instance;
        if (p != null) p.notifyListeners("week", new JSObject());
    }

    /** Saves the API URL + token so the widget can talk to the sheet. */
    @PluginMethod
    public void setConfig(PluginCall call) {
        Store.setConfig(getContext(), call.getString("url", ""), call.getString("token", ""), call.getString("tz", ""));
        TimerEngine.IO.execute(() -> Api.flushOutbox(getContext()));
        WidgetProvider.renderAll(getContext());
        call.resolve();
    }

    /** The app passes the week it just loaded, so the widget shows the same thing. */
    @PluginMethod
    public void setWeek(PluginCall call) {
        JSObject week = call.getObject("week");
        Store.setWeek(getContext(), week);
        WidgetProvider.renderAll(getContext());
        call.resolve();
    }

    @PluginMethod
    public void getState(PluginCall call) {
        run(call, () -> TimerEngine.advance(getContext())); // also catches up missed switches
    }

    @PluginMethod
    public void start(PluginCall call) {
        String taskId = call.getString("taskId");
        String title = call.getString("taskTitle", "");
        Integer total = call.getInt("totalMin"), work = call.getInt("workMin"), brk = call.getInt("breakMin");
        if (taskId == null || total == null || work == null || brk == null) { call.reject("Missing fields"); return; }
        run(call, () -> TimerEngine.start(getContext(), taskId, title, total, work, brk));
    }

    @PluginMethod public void pause(PluginCall call) { run(call, () -> TimerEngine.pause(getContext())); }
    @PluginMethod public void resume(PluginCall call) { run(call, () -> TimerEngine.resume(getContext())); }
    @PluginMethod public void skip(PluginCall call) { run(call, () -> TimerEngine.skip(getContext())); }
    @PluginMethod public void stop(PluginCall call) { run(call, () -> TimerEngine.stop(getContext())); }

    private interface Action { void run() throws Exception; }

    /** Runs a timer action, then answers with the current state ({timer: {...}|null}). */
    private void run(PluginCall call, Action a) {
        try {
            a.run();
            JSObject res = new JSObject();
            JSONObject s = TimerEngine.state(getContext());
            res.put("timer", s == null ? JSONObject.NULL : JSObject.fromJSONObject(s));
            call.resolve(res);
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }
}

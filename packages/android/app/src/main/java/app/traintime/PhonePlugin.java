package app.traintime;

import android.Manifest;
import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * What the page needs for the home screen widget and "Follow this station": packages/web/src/phone.ts.
 * The page calls `state` again whenever it gets the window event "traintime:phone".
 */
@CapacitorPlugin(name = "Phone", permissions = @Permission(alias = PhonePlugin.NOTIFICATIONS, strings = { Manifest.permission.POST_NOTIFICATIONS }))
public class PhonePlugin extends Plugin {

    static final String NOTIFICATIONS = "notifications";
    /** The rider said no to notifications, so the row offers the settings instead. */
    private static final String REFUSED = "notificationsRefused";

    /** What a tap on a widget or the notification asked for, until the page has taken it. */
    private JSObject open;
    private long askedAt;

    @Override
    public void load() {
        FollowService.listen(this::tellPage);
    }

    @Override
    protected void handleOnDestroy() {
        FollowService.listen(null);
    }

    /** Called with the intent that started the app, and with any later one. */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        JSObject wanted = MainActivity.wanted(intent);
        if (wanted == null) return;
        open = wanted;
        tellPage();
    }

    /** Notifications may have been switched on in the phone's settings, or a widget removed. */
    @Override
    protected void handleOnResume() {
        tellPage();
    }

    @Override
    protected void handleOnStop() {
        if (isAvailable()) TimesWidget.leftApp(getContext());
    }

    private void tellPage() {
        getBridge().executeOnMainThread(() -> getBridge().getWebView().evaluateJavascript("window.dispatchEvent(new Event('traintime:phone'))", null));
    }

    private boolean isAvailable() {
        return !TimesServer.address(getContext()).isEmpty();
    }

    @PluginMethod
    public void state(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            JSObject state = new JSObject().put("available", isAvailable());
            if (isAvailable()) {
                Following following = FollowService.current();
                if (following != null) state.put("following", new JSObject().put("id", following.place.id()).put("until", following.until()));
                state.put("notifications", notifications());
                state.put("canAdd", TimesWidget.canAdd(getContext()));
                Store store = new Store(getContext());
                JSArray widgets = new JSArray();
                for (int widget : TimesWidget.all(getContext())) {
                    Store.Choice choice = store.choice(widget);
                    widgets.put(choice.place() == null ? "" : choice.place().name());
                }
                state.put("widgets", widgets);
            }
            if (open != null) state.put("open", open);
            open = null;
            call.resolve(state);
        });
    }

    /** The station on the page and the theme chosen there, for "The last station I opened" and the widgets' colors. */
    @PluginMethod
    public void shown(PluginCall call) {
        handle(call, () -> {
            Store store = new Store(getContext());
            JSObject place = call.getObject("place");
            if (place != null) store.setLast(place(place));
            String theme = PlainText.of(call.getString("theme", ""), 20);
            if (!theme.equals(store.theme())) {
                store.setTheme(theme);
                TimesWidget.drawAll(getContext());
            }
            call.resolve();
        });
    }

    /** Resolves with `started`. Only this asks for the permission to show notifications. */
    @PluginMethod
    public void follow(PluginCall call) {
        handle(call, () -> {
            Place place = place(call.getObject("place"));
            if (FollowNotice.isAllowed(getContext())) {
                start(call, place);
            } else if (notifications().equals("ask")) {
                askedAt = SystemClock.elapsedRealtime();
                requestPermissionForAlias(NOTIFICATIONS, call, "onAnswer");
            } else {
                call.resolve(new JSObject().put("started", false));
            }
        });
    }

    /** `call` is null when the page that asked is gone, because the app restarted behind the question. */
    @PermissionCallback
    private void onAnswer(PluginCall call) {
        if (FollowNotice.isAllowed(getContext())) {
            preferences().edit().remove(REFUSED).apply();
            if (call != null) handle(call, () -> start(call, place(call.getObject("place"))));
            return;
        }
        LocationRules.Refusal refusal = LocationRules.refusal(
            ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), Manifest.permission.POST_NOTIFICATIONS),
            call == null ? Long.MAX_VALUE : SystemClock.elapsedRealtime() - askedAt,
            false
        );
        // A question that was swiped away is not a no: the next tap asks again.
        if (refusal.refused()) preferences().edit().putBoolean(REFUSED, true).apply();
        if (call != null) call.resolve(new JSObject().put("started", false));
        tellPage();
    }

    private void start(PluginCall call, Place place) {
        try {
            FollowService.start(getContext(), place);
            call.resolve(new JSObject().put("started", true));
        } catch (IllegalStateException e) {
            // The app left the screen in the meantime.
            call.resolve(new JSObject().put("started", false));
        }
    }

    @PluginMethod
    public void stopFollowing(PluginCall call) {
        handle(call, () -> {
            FollowService.stop();
            call.resolve();
        });
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        handle(call, () -> {
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName()));
            } catch (ActivityNotFoundException e) {
                // Some devices have no such screen. The row still says what to do.
            }
            call.resolve();
        });
    }

    /** `place` left out: the last station opened. `widget`: changes that one; without it, Android asks where to put a new one. */
    @PluginMethod
    public void setWidget(PluginCall call) {
        handle(call, () -> {
            JSObject place = call.getObject("place");
            Store.Choice choice = place == null ? Store.Choice.LAST : new Store.Choice(place(place), PlainText.of(call.getString("direction", "")));
            int widget = call.getInt("widget", AppWidgetManager.INVALID_APPWIDGET_ID);
            boolean isDone = true;
            if (widget != AppWidgetManager.INVALID_APPWIDGET_ID) TimesWidget.choose(getContext(), widget, choice);
            else isDone = TimesWidget.add(getContext(), choice);
            call.resolve(new JSObject().put("done", isDone));
        });
    }

    private interface Task {
        void run();
    }

    private void handle(PluginCall call, Task task) {
        getBridge().executeOnMainThread(() -> {
            if (!isAvailable()) {
                call.reject("This app was built without a times server");
                return;
            }
            try {
                task.run();
            } catch (IllegalArgumentException e) {
                call.reject("Not a station");
            }
        });
    }

    private static Place place(JSObject from) {
        if (from == null) throw new IllegalArgumentException("no station");
        return Place.of(Json.object(from.toString()));
    }

    /** "on"; "ask": a tap asks for them; "off": only the phone's settings can switch them on. */
    private String notifications() {
        if (FollowNotice.isAllowed(getContext())) return "on";
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !isPermitted() && !preferences().getBoolean(REFUSED, false) ? "ask" : "off";
    }

    private boolean isPermitted() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("follow", Context.MODE_PRIVATE);
    }
}

package app.traintime;

import android.Manifest;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;

/** The native half of web/shell.js: location while the app is on screen, and the system back button. */
@CapacitorPlugin(
    name = "Shell",
    permissions = @Permission(
        alias = ShellPlugin.LOCATION,
        // Android ignores a request for fine location that leaves out coarse.
        strings = { Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION }
    )
)
public class ShellPlugin extends Plugin {

    static final String LOCATION = "location";

    /** Error codes seen by shell.js, besides those of LocationReader. */
    static final String DENIED = "DENIED";

    /** Remembered answers to the permission prompt. No location is ever stored. */
    private static final String REFUSED = "refused";
    private static final String ASKED_PRECISE = "askedPrecise";
    private static final String NO_REMINDER = "noReminder";

    private final Set<LocationReader> readers = new HashSet<>();
    private AlertDialog dialog;
    /** The phone-wide switch gets one dialog per run; it may well be on again next time. */
    private boolean offReminderShown;
    /** The last attempt ended for a reason that can pass by itself or in Android's settings. */
    private boolean retryWhenFixed;
    private long askedAt;
    /** Hears when location is switched on from the quick settings panel, which does not leave the app. */
    private final BroadcastReceiver locationSwitch = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            retryIfFixed();
        }
    };

    /** Never prompts. "denied" means opening the app will not prompt, though Refresh may. */
    @PluginMethod
    public void locationPermission(PluginCall call) {
        String state = has(Manifest.permission.ACCESS_COARSE_LOCATION) ? "granted" : flag(REFUSED) ? "denied" : "prompt";
        call.resolve(new JSObject().put("state", state));
    }

    /** One reading. Only with userAsked may it show a dialog, or a prompt that was refused before. */
    @PluginMethod
    public void locate(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            if (!onScreen()) {
                failForNow(call, "The app is not on screen", LocationReader.STOPPED);
                return;
            }
            switch (
                LocationRules.first(
                    has(Manifest.permission.ACCESS_COARSE_LOCATION),
                    has(Manifest.permission.ACCESS_FINE_LOCATION),
                    flag(REFUSED),
                    flag(ASKED_PRECISE),
                    call.getBoolean("userAsked", false)
                )
            ) {
                case READ -> read(call);
                case DENIED -> failForNow(call, "Location permission refused", DENIED);
                case ASK_PRECISE -> {
                    set(ASKED_PRECISE);
                    ask(call);
                }
                case ASK -> ask(call);
            }
        });
    }

    private void ask(PluginCall call) {
        askedAt = SystemClock.elapsedRealtime();
        // So the page does not count this time against the reading.
        toPage("trainTimePrompt(true)");
        requestPermissionForAlias(LOCATION, call, "onAnswer");
    }

    /** `call` is null when the page that asked is gone, because the app restarted behind the prompt. */
    @PermissionCallback
    private void onAnswer(PluginCall call) {
        toPage("trainTimePrompt(false)");
        if (has(Manifest.permission.ACCESS_COARSE_LOCATION)) {
            preferences().edit().remove(REFUSED).remove(NO_REMINDER).apply();
            if (call != null) read(call);
            else toPage("trainTimeRefresh()");
            return;
        }
        LocationRules.Refusal refusal = LocationRules.refusal(
            ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), Manifest.permission.ACCESS_COARSE_LOCATION),
            // After a restart the time is unknown, and a prompt was open.
            call == null ? Long.MAX_VALUE : SystemClock.elapsedRealtime() - askedAt,
            flag(REFUSED)
        );
        if (refusal.refused()) set(REFUSED);
        if (refusal.settings() && !flag(NO_REMINDER)) {
            showDialog(
                R.string.blocked_title,
                R.string.blocked_message,
                new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null)),
                () -> set(NO_REMINDER)
            );
        }
        if (call != null) failForNow(call, "Location permission refused", DENIED);
    }

    private void failForNow(PluginCall call, String message, String code) {
        retryWhenFixed = true;
        call.reject(message, code);
    }

    /** Refreshes the page once nothing stands in the way, so the user does not have to. */
    private void retryIfFixed() {
        if (!retryWhenFixed || !onScreen() || !has(Manifest.permission.ACCESS_COARSE_LOCATION)) return;
        LocationManager manager = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (manager == null || !LocationManagerCompat.isLocationEnabled(manager)) return;
        retryWhenFixed = false;
        if (dialog != null) dialog.dismiss();
        toPage("trainTimeRefresh()");
    }

    /** Calls a function of shell.js, if the page has loaded. */
    private void toPage(String call) {
        getBridge().getWebView().evaluateJavascript("window.trainTimeRefresh && window." + call, null);
    }

    private void read(PluginCall call) {
        retryWhenFixed = false;
        LocationManager manager = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) {
            call.reject("This device has no location service", LocationReader.UNAVAILABLE);
            return;
        }
        if (!LocationManagerCompat.isLocationEnabled(manager)) {
            if (call.getBoolean("userAsked", false) && !offReminderShown) {
                offReminderShown = true;
                showDialog(R.string.off_title, R.string.off_message, new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS), () -> {});
            }
            failForNow(call, "Location is switched off on this phone", LocationReader.OFF);
            return;
        }
        LocationReader[] self = new LocationReader[1];
        AndroidLocation phone = new AndroidLocation(getContext(), manager);
        self[0] = new LocationReader(phone, has(Manifest.permission.ACCESS_FINE_LOCATION), (fix, error) -> {
            readers.remove(self[0]);
            if (fix != null) call.resolve(position(fix));
            else if (LocationReader.STOPPED.equals(error) || LocationReader.OFF.equals(error)) failForNow(call, "Location stopped", error);
            else call.reject("No location: " + error, error);
        });
        readers.add(self[0]);
        self[0].start(call.getInt("maximumAge", 0), call.getInt("timeout", 12_000));
    }

    private static JSObject position(LocationReader.Fix fix) {
        return new JSObject()
            .put("latitude", fix.latitude())
            .put("longitude", fix.longitude())
            .put("accuracy", fix.accuracy())
            .put("timestamp", fix.time());
    }

    /** Whether the page has something of its own to go back from. Otherwise Android handles back as usual. */
    @PluginMethod
    public void setBack(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        getBridge().executeOnMainThread(() -> {
            if (getActivity() instanceof MainActivity activity) activity.setPageHandlesBack(enabled);
            call.resolve();
        });
    }

    @Override
    protected void handleOnStart() {
        // Only Android itself can send this, so the receiver needs no protection.
        getContext().registerReceiver(locationSwitch, new IntentFilter(LocationManager.PROVIDERS_CHANGED_ACTION));
    }

    @Override
    protected void handleOnResume() {
        retryIfFixed();
    }

    /** Location is only for while the app is open. The permission prompt pauses the app but does not stop it. */
    @Override
    protected void handleOnStop() {
        for (LocationReader reader : new ArrayList<>(readers)) reader.stop();
        try {
            getContext().unregisterReceiver(locationSwitch);
        } catch (IllegalArgumentException e) {
            // Stopped before it started.
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (dialog != null) dialog.dismiss();
    }

    private void showDialog(int title, int message, Intent settings, Runnable declined) {
        if (!onScreen() || (dialog != null && dialog.isShowing())) return;
        dialog = new AlertDialog.Builder(getActivity())
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton(R.string.open_settings, (d, which) -> {
                try {
                    getActivity().startActivity(settings);
                } catch (ActivityNotFoundException e) {
                    // Some devices have no such screen. The page still explains what to do.
                }
            })
            .setNegativeButton(R.string.not_now, (d, which) -> declined.run())
            .show();
    }

    private boolean onScreen() {
        return !getActivity().isFinishing() && getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED);
    }

    private boolean has(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("location_permission", Context.MODE_PRIVATE);
    }

    private boolean flag(String name) {
        return preferences().getBoolean(name, false);
    }

    private void set(String name) {
        preferences().edit().putBoolean(name, true).apply();
    }
}

package app.traintime;

import android.annotation.SuppressLint;
import android.content.Context;
import android.location.Location;
import android.location.LocationManager;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/** Android's own location service, for LocationReader. */
@SuppressLint("MissingPermission") // ShellPlugin checks first; SecurityException is handled per provider.
final class AndroidLocation implements LocationReader.Phone {

    private final Context context;
    private final LocationManager manager;
    private final Handler handler = new Handler(Looper.getMainLooper());

    AndroidLocation(Context context, LocationManager manager) {
        this.context = context;
        this.manager = manager;
    }

    @Override
    public boolean isOn() {
        return LocationManagerCompat.isLocationEnabled(manager);
    }

    @Override
    public List<String> providers() {
        List<String> providers = new ArrayList<>(manager.getProviders(true));
        providers.remove(LocationManager.PASSIVE_PROVIDER);
        return providers;
    }

    @Override
    public LocationReader.Fix last(String provider) {
        try {
            return fix(manager.getLastKnownLocation(provider));
        } catch (SecurityException | IllegalArgumentException e) {
            return null; // Not available with this permission.
        }
    }

    @Override
    public Runnable request(String provider, Consumer<LocationReader.Fix> answer) {
        // One each: a signal shared by several requests only cancels the last.
        CancellationSignal signal = new CancellationSignal();
        try {
            LocationManagerCompat.getCurrentLocation(manager, provider, signal, ContextCompat.getMainExecutor(context), (location) ->
                answer.accept(fix(location))
            );
            return signal::cancel;
        } catch (SecurityException | IllegalArgumentException e) {
            return null;
        }
    }

    @Override
    public Runnable after(long ms, Runnable task) {
        handler.postDelayed(task, ms);
        return () -> handler.removeCallbacks(task);
    }

    @Override
    public long nowMs() {
        return SystemClock.elapsedRealtime();
    }

    private static LocationReader.Fix fix(Location location) {
        if (location == null || !location.hasAccuracy()) return null;
        long ageMs = SystemClock.elapsedRealtime() - location.getElapsedRealtimeNanos() / 1_000_000;
        return new LocationReader.Fix(location.getLatitude(), location.getLongitude(), location.getAccuracy(), location.getTime(), ageMs);
    }
}

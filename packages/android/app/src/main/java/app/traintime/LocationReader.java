package app.traintime;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * One reading: every enabled provider is asked at once, because satellites alone are slow or silent indoors.
 * Main thread only. Without Android types, so it can be unit tested; AndroidLocation is the real phone.
 */
final class LocationReader {

    /** Location is switched off for the whole phone. */
    static final String OFF = "OFF";
    static final String TIMEOUT = "TIMEOUT";
    static final String UNAVAILABLE = "UNAVAILABLE";
    /** The app left the screen. Not a failure: the page is told to read again when it returns. */
    static final String STOPPED = "STOPPED";

    record Fix(double latitude, double longitude, float accuracy, long time, long ageMs) {}

    /** The phone's location service and clock. */
    interface Phone {
        /** Whether location is switched on for the phone. */
        boolean isOn();

        List<String> providers();

        /** The provider's last known reading, or null. */
        Fix last(String provider);

        /** Asks for one new reading, or null for none. Returns how to cancel it, or null if it cannot be asked. */
        Runnable request(String provider, Consumer<Fix> answer);

        /** Runs later on the main thread. Returns how to cancel it. */
        Runnable after(long ms, Runnable task);

        long nowMs();
    }

    interface Callback {
        /** Exactly one of the two is set. The code is one of those above. */
        void done(Fix fix, String errorCode);
    }

    private final Phone phone;
    private final boolean precise;
    private final Callback callback;
    private final long startedAt;
    /** Everything still running: one entry per provider, and the timers. */
    private final List<Runnable> cancels = new ArrayList<>();
    private Fix best;
    private int waiting;
    private boolean finished;

    LocationReader(Phone phone, boolean precise, Callback callback) {
        this.phone = phone;
        this.precise = precise;
        this.callback = callback;
        this.startedAt = phone.nowMs();
    }

    void start(long maximumAgeMs, long timeoutMs) {
        List<String> providers = phone.providers();
        for (String provider : providers) {
            Fix last = phone.last(provider);
            if (last != null && last.ageMs() <= maximumAgeMs) consider(last);
        }
        check();
        if (finished) return;

        cancels.add(phone.after(LocationRules.SETTLE_MS, this::check));
        cancels.add(phone.after(timeoutMs, () -> finish(best, TIMEOUT)));
        waiting = providers.size();
        for (String provider : providers) {
            Runnable cancel = phone.request(provider, this::answer);
            if (cancel == null) waiting--;
            else if (finished) cancel.run();
            else cancels.add(cancel);
            if (finished) return;
        }
        if (waiting == 0) finish(best, UNAVAILABLE);
    }

    /** Ends without a reading, because the app is no longer on screen. */
    void stop() {
        finish(null, STOPPED);
    }

    private void answer(Fix fix) {
        if (finished) return;
        waiting--;
        if (fix != null) consider(fix);
        if (waiting == 0) finish(best, UNAVAILABLE);
        else check();
    }

    private void consider(Fix fix) {
        if (best == null || fix.accuracy() < best.accuracy()) best = fix;
    }

    private void check() {
        if (best != null && LocationRules.settle(best.accuracy(), phone.nowMs() - startedAt, precise)) finish(best, null);
    }

    private void finish(Fix fix, String errorCode) {
        if (finished) return;
        finished = true;
        cancels.forEach(Runnable::run);
        if (fix != null) callback.done(fix, null);
        // Switched off during the reading, providers just answer nothing.
        else callback.done(null, STOPPED.equals(errorCode) || phone.isOn() ? errorCode : OFF);
    }
}

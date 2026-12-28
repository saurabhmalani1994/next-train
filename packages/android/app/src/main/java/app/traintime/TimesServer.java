package app.traintime;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;

/** Asks the app's one times server for a station's board. Sends the station's codes and nothing about the phone or its rider. */
final class TimesServer {

    /** A widget's broadcast must end within 10 seconds, or Android reports that the app hangs. */
    private static final long DEADLINE_MS = 8500;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private TimesServer() {}

    /** The address the app was built with, or "": then there is no widget and nothing to follow. */
    static String address(Context context) {
        try {
            Bundle data = context.getPackageManager().getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA).metaData;
            String address = data == null ? null : data.getString("app.traintime.TIMES_SERVER");
            return address != null && address.startsWith("https://") ? address : "";
        } catch (PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    static Saved.Moment moment(Context context) {
        int boot = Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT, -1);
        return new Saved.Moment(System.currentTimeMillis(), SystemClock.elapsedRealtime(), boot);
    }

    /** Main thread only. `done` is called there too, once, and never later than the deadline. */
    static void ask(Context context, Place place, String direction, Consumer<Reply> done) {
        new Request(Reply.address(address(context), place, direction), done).start();
    }

    private static final class Request {

        private final String address;
        private Consumer<Reply> done;
        private volatile HttpsURLConnection connection;
        private volatile boolean isOver;
        private final Runnable tooLate = () -> finish(Reply.NO_CONNECTION);

        Request(String address, Consumer<Reply> done) {
            this.address = address;
            this.done = done;
        }

        void start() {
            // Looking up the server's name has no time limit of its own, so the thread may outlive the request.
            MAIN.postDelayed(tooLate, DEADLINE_MS);
            Thread thread = new Thread(() -> {
                Reply reply = fetch();
                MAIN.post(() -> finish(reply));
            }, "times");
            thread.setDaemon(true);
            thread.start();
        }

        private void finish(Reply reply) {
            MAIN.removeCallbacks(tooLate);
            if (done == null) return;
            Consumer<Reply> once = done;
            done = null;
            isOver = true;
            HttpsURLConnection open = connection;
            // Closing a connection can use the network, which the main thread must not.
            if (open != null && reply == Reply.NO_CONNECTION) new Thread(open::disconnect).start();
            once.accept(reply);
        }

        private Reply fetch() {
            try {
                HttpsURLConnection open = (HttpsURLConnection) new URL(address).openConnection();
                connection = open;
                if (isOver) return Reply.NO_CONNECTION;
                open.setConnectTimeout(6000);
                open.setReadTimeout(8000);
                open.setInstanceFollowRedirects(false);
                open.setUseCaches(false);
                // Android's own names the phone's model.
                open.setRequestProperty("User-Agent", "TrainTime");
                int status = open.getResponseCode();
                String retryAfter = open.getHeaderField("Retry-After");
                if (status != 200) {
                    open.disconnect();
                    return Reply.of(status, null, retryAfter);
                }
                try (InputStream in = open.getInputStream()) {
                    return Reply.of(status, Reply.read(in), retryAfter);
                }
            } catch (IOException | RuntimeException e) {
                // Not logged: the address in it names the station.
                return Reply.NO_CONNECTION;
            }
        }
    }
}

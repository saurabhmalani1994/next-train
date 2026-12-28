package app.traintime;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import java.util.function.Consumer;

/** Keeps the app fetching for a followed station while another app is on the screen. Started only by the rider's tap in the app. */
public class FollowService extends Service {

    private static final String START = "app.traintime.FOLLOW";
    private static final String STOP = "app.traintime.STOP_FOLLOWING";
    private static final String REFRESH = "app.traintime.REFRESH_FOLLOWED";
    private static final String PLACE = "place";

    /** The station followed now, or null. The app's page shows it. */
    private static Following current;
    /** Hears when it begins or ends. */
    private static Runnable listener;

    private final Handler main = new Handler(Looper.getMainLooper());
    private AlarmManager.OnAlarmListener atEnd;
    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (current == null) return;
            if (Intent.ACTION_SCREEN_ON.equals(intent.getAction())) current.screenOn();
            else current.step();
        }
    };

    static Following current() {
        return current;
    }

    static void listen(Runnable newListener) {
        listener = newListener;
    }

    /** Only while the app is on the screen: Android refuses it otherwise, by an exception. */
    static void start(Context context, Place place) {
        context.startForegroundService(new Intent(context, FollowService.class).setAction(START).putExtra(PLACE, Json.write(place.toMap())));
    }

    static void stop() {
        if (current != null) current.stop();
    }

    static PendingIntent stopIntent(Context context) {
        return intent(context, STOP);
    }

    static PendingIntent refreshIntent(Context context) {
        return intent(context, REFRESH);
    }

    private static PendingIntent intent(Context context, String action) {
        return PendingIntent.getService(context, 0, new Intent(context, FollowService.class).setAction(action), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public void onCreate() {
        IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        // Only Android itself can send these, so the receiver needs no protection.
        registerReceiver(screen, filter);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? "" : String.valueOf(intent.getAction());
        switch (action) {
            case START -> follow(intent.getStringExtra(PLACE));
            case STOP -> stop();
            case REFRESH -> {
                if (current != null) current.refresh();
            }
            default -> {}
        }
        // A button of a notification that outlived the app: there is nothing to go on with.
        if (current == null) stopSelf();
        // After the phone or the app was closed, nothing starts by itself.
        return START_NOT_STICKY;
    }

    private void follow(String json) {
        Place place;
        try {
            place = Place.of(Json.object(String.valueOf(json)));
        } catch (IllegalArgumentException e) {
            return;
        }
        // Another station takes the place of the one before, in the same notification.
        if (current != null) {
            Following before = current;
            current = null;
            before.stop();
        }
        current = new Following(place, phone(place));
        current.step();
        if (current == null) return;
        // The time for `wake` stands still while the phone sleeps. This does not wake it either, but comes as soon as it is awake.
        atEnd = () -> {
            if (current != null) current.step();
        };
        getSystemService(AlarmManager.class).set(AlarmManager.ELAPSED_REALTIME, TimesServer.moment(this).elapsed() + Following.LASTS_MS + 1000, "followed", atEnd, main);
        changed();
    }

    private Following.Phone phone(Place place) {
        return new Following.Phone() {
            @Override
            public Saved.Moment moment() {
                return TimesServer.moment(FollowService.this);
            }

            @Override
            public boolean isScreenOn() {
                return getSystemService(PowerManager.class).isInteractive();
            }

            @Override
            public void fetch(Consumer<Reply> done) {
                TimesServer.ask(FollowService.this, place, "", (reply) -> {
                    Following asked = current;
                    long until = asked == null ? 0 : asked.until();
                    done.accept(reply);
                    // The app's page shows it too.
                    if (current != null && current == asked && asked.until() != until) changed();
                });
            }

            @Override
            public void wake(long ms, Runnable task) {
                main.removeCallbacksAndMessages(null);
                main.postDelayed(task, ms);
            }

            @Override
            public void sleep() {
                main.removeCallbacksAndMessages(null);
            }

            @Override
            public void show(NoticeWords words, Saved.Moment now, long serverNow) {
                post(FollowNotice.of(FollowService.this, place, words, now, serverNow));
            }

            @Override
            public void end() {
                // Another station was chosen, which goes on in the same notification.
                if (current == null) return;
                current = null;
                finish();
            }
        };
    }

    private boolean isForeground;

    private void post(Notification notification) {
        if (isForeground) {
            getSystemService(NotificationManager.class).notify(FollowNotice.ID, notification);
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(FollowNotice.ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(FollowNotice.ID, notification);
            isForeground = true;
        } catch (IllegalStateException e) {
            // Android allows such services 6 hours a day, or the app has just left the screen.
            // Not by `main`, whose messages `wake` takes away.
            new Handler(Looper.getMainLooper()).post(FollowService::stop);
        }
    }

    private void finish() {
        if (atEnd != null) getSystemService(AlarmManager.class).cancel(atEnd);
        atEnd = null;
        main.removeCallbacksAndMessages(null);
        stopForeground(STOP_FOREGROUND_REMOVE);
        isForeground = false;
        stopSelf();
        changed();
    }

    private static void changed() {
        if (listener != null) listener.run();
    }

    /** Android 15 and up: the 6 hours are used up. */
    @Override
    public void onTimeout(int startId, int type) {
        stop();
        stopSelf();
    }

    @Override
    public void onDestroy() {
        unregisterReceiver(screen);
        stop();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

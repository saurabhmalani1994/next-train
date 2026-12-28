package app.traintime;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.stream.IntStream;

/**
 * The home screen widget. It fetches when Android renews it, every half hour at most; when its arrow is tapped; when it
 * is added; and when the rider leaves the app. It sets no alarm and never wakes the phone. Main thread only.
 * SmallTimesWidget is the same one, offered in the other size.
 */
public class TimesWidget extends AppWidgetProvider {

    private static final String REFRESH = "app.traintime.REFRESH_WIDGET";
    private static final String CHOSEN = "app.traintime.WIDGET_CHOSEN";
    private static final String LEFT_APP = "app.traintime.LEFT_APP";
    private static final String CHOICE = "choice";

    /** Two sizes added or renewed together share one answer. */
    private static final long FRESH_MS = 20_000;
    /** Going back and forth between app and home screen fetches at most this often. */
    private static final long FRESH_AFTER_APP_MS = 60_000;

    /** What is being fetched, by Store.key. */
    private static final Set<String> running = new HashSet<>();

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = String.valueOf(intent.getAction());
        int widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        switch (action) {
            case REFRESH -> {
                fetch(context, new int[] { widget }, 0);
                draw(context, widget, true);
            }
            case CHOSEN -> {
                if (widget == AppWidgetManager.INVALID_APPWIDGET_ID) return;
                new Store(context).setChoice(widget, Store.Choice.of(String.valueOf(intent.getStringExtra(CHOICE))));
                fetch(context, new int[] { widget }, FRESH_MS);
            }
            case LEFT_APP -> fetch(context, all(context), FRESH_AFTER_APP_MS);
            default -> super.onReceive(context, intent);
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgets) {
        fetch(context, widgets, FRESH_MS);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int widget, Bundle options) {
        draw(context, widget);
    }

    @Override
    public void onDeleted(Context context, int[] widgets) {
        new Store(context).tidy(all(context));
    }

    static int[] all(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        // Null on a device without widgets, such as a car or some tablets for work.
        if (manager == null) return new int[0];
        return Arrays.stream(new Class<?>[] { TimesWidget.class, SmallTimesWidget.class })
            .flatMapToInt((size) -> IntStream.of(manager.getAppWidgetIds(new ComponentName(context, size))))
            .toArray();
    }

    /** The rider leaves the app, perhaps for the home screen: a widget there may show the station just looked at. */
    static void leftApp(Context context) {
        if (all(context).length > 0) context.sendBroadcast(new Intent(context, TimesWidget.class).setAction(LEFT_APP));
    }

    static void choose(Context context, int widget, Store.Choice choice) {
        context.sendBroadcast(chosen(context, choice).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget));
    }

    /** Android asks the rider where to put it. False if this home screen cannot do that. */
    static boolean add(Context context, Store.Choice choice) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null || !manager.isRequestPinAppWidgetSupported()) return false;
        // Android adds the new widget's number, so this one cannot be immutable. It names its receiver, and no other app gets it but the home screen.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        PendingIntent added = PendingIntent.getBroadcast(context, 0, chosen(context, choice), flags);
        return manager.requestPinAppWidget(new ComponentName(context, TimesWidget.class), null, added);
    }

    static boolean canAdd(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        return manager != null && manager.isRequestPinAppWidgetSupported();
    }

    private static Intent chosen(Context context, Store.Choice choice) {
        return new Intent(context, TimesWidget.class).setAction(CHOSEN).putExtra(CHOICE, choice.toJson());
    }

    static PendingIntent refresh(Context context, int widget) {
        Intent intent = new Intent(context, TimesWidget.class).setAction(REFRESH).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget).addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
        return PendingIntent.getBroadcast(context, widget, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void drawAll(Context context) {
        for (int widget : all(context)) draw(context, widget);
    }

    private static void draw(Context context, int widget) {
        draw(context, widget, false);
    }

    private static void draw(Context context, int widget, boolean tapped) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null || widget == AppWidgetManager.INVALID_APPWIDGET_ID) return;
        Store store = new Store(context);
        Store.Choice choice = store.choice(widget);
        Place place = store.place(choice);
        String key = place == null ? "" : Store.key(place, choice.direction());
        WidgetWords words = WidgetWords.of(place, store.saved(key), TimesServer.moment(context), running.contains(key), tapped);
        manager.updateAppWidget(widget, WidgetPicture.of(context, widget, manager.getAppWidgetOptions(widget), words, Look.of(store.theme(), place), place));
    }

    /** `freshMs`: an answer no older than this is not asked for again. */
    private void fetch(Context received, int[] widgets, long freshMs) {
        Context context = received.getApplicationContext();
        Store store = new Store(context);
        Saved.Moment now = TimesServer.moment(context);
        Map<String, Place> places = new LinkedHashMap<>();
        Map<String, String> directions = new LinkedHashMap<>();
        if (!TimesServer.address(context).isEmpty()) {
            for (int widget : widgets) {
                Store.Choice choice = store.choice(widget);
                Place place = store.place(choice);
                if (place == null || place.isWithoutTimes()) continue;
                String key = Store.key(place, choice.direction());
                Saved saved = store.saved(key);
                boolean isFresh = saved.problem() == Saved.Problem.NONE && saved.age(now) < freshMs;
                if (isFresh || running.contains(key) || saved.mustWait(now)) continue;
                places.put(key, place);
                directions.put(key, choice.direction());
            }
        }
        running.addAll(places.keySet());
        for (int widget : widgets) if (widget != AppWidgetManager.INVALID_APPWIDGET_ID) draw(context, widget);
        if (places.isEmpty()) return;

        PendingResult result = goAsync();
        Set<String> open = new HashSet<>(places.keySet());
        places.forEach((key, place) -> TimesServer.ask(context, place, directions.get(key), (reply) -> {
            running.remove(key);
            store.save(key, reply.after(store.saved(key), TimesServer.moment(context)));
            drawAll(context);
            open.remove(key);
            if (!open.isEmpty()) return;
            store.tidy(all(context));
            // Null if this is not called by a broadcast, as in tests.
            if (result != null) result.finish();
        }));
    }
}

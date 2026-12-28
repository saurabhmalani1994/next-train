package app.traintime;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/** What the widgets need to know while the app is closed. It never leaves the phone, and is not in backups. */
final class Store {

    /**
     * What a widget shows.
     *
     * @param place     null: the last station opened in the app. A third kind, the nearest station, can be added here
     * @param direction "" for all of them
     */
    record Choice(Place place, String direction) {
        static final Choice LAST = new Choice(null, "");

        String toJson() {
            Map<String, Object> map = new LinkedHashMap<>();
            map.put("place", place == null ? null : place.toMap());
            map.put("direction", direction);
            return Json.write(map);
        }

        static Choice of(String json) {
            try {
                Map<String, Object> map = Json.object(json);
                // The last station always shows all directions: another one has others.
                if (map.get("place") == null) return LAST;
                return new Choice(Place.of(Json.map(map.get("place"))), PlainText.of(map.get("direction")));
            } catch (IllegalArgumentException | NullPointerException e) {
                return LAST;
            }
        }
    }

    private static final String LAST = "last";
    private static final String THEME = "theme";
    private static final String WIDGET = "widget:";
    private static final String SAVED = "saved:";

    private final SharedPreferences preferences;

    Store(Context context) {
        preferences = context.getSharedPreferences("times", Context.MODE_PRIVATE);
    }

    /** The last station opened in the app, or null. */
    Place last() {
        String json = preferences.getString(LAST, null);
        try {
            return json == null ? null : Place.of(Json.object(json));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    void setLast(Place place) {
        preferences.edit().putString(LAST, Json.write(place.toMap())).apply();
    }

    /** The theme chosen in the app, or "" for "by area". */
    String theme() {
        return preferences.getString(THEME, "");
    }

    void setTheme(String theme) {
        preferences.edit().putString(THEME, theme).apply();
    }

    Choice choice(int widget) {
        return Choice.of(preferences.getString(WIDGET + widget, "{}"));
    }

    void setChoice(int widget, Choice choice) {
        preferences.edit().putString(WIDGET + widget, choice.toJson()).apply();
    }

    /** The station a widget shows now, or null if none was opened yet. */
    Place place(Choice choice) {
        return choice.place() == null ? last() : choice.place();
    }

    /** Widgets with the same one share their answers. */
    static String key(Place place, String direction) {
        return String.join(",", place.ids()) + "|" + direction;
    }

    Saved saved(String key) {
        return Saved.of(preferences.getString(SAVED + key, null));
    }

    void save(String key, Saved saved) {
        preferences.edit().putString(SAVED + key, saved.toJson()).apply();
    }

    /** Keeps only what these widgets use. */
    void tidy(int[] widgets) {
        Set<String> used = new HashSet<>();
        for (int widget : widgets) {
            used.add(WIDGET + widget);
            Choice choice = choice(widget);
            Place place = place(choice);
            if (place != null) used.add(SAVED + key(place, choice.direction()));
        }
        SharedPreferences.Editor edit = preferences.edit();
        for (String key : preferences.getAll().keySet()) {
            if ((key.startsWith(WIDGET) || key.startsWith(SAVED)) && !used.contains(key)) edit.remove(key);
        }
        edit.apply();
    }
}

package app.traintime;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * One answer of the times server, /v1/board. Its README explains every field. All times are Unix seconds.
 *
 * @param at           the server's time
 * @param dataAt       the age of the oldest live data, or 0 if all times are from a timetable
 * @param coveredUntil the end of the timetable, or 0 if not known
 * @param until        after it a line can be without times although it runs; 0 if nothing is promised
 */
record Answer(long at, Status status, long dataAt, long coveredUntil, long until, List<Row> rows) {

    enum Status { OK, PARTLY, OLD, UNAVAILABLE, UNSUPPORTED, UNKNOWN }

    /** A line to one destination. `color` and `textColor` are -1 if left out, as for buses. `from`: the part of a large station where it leaves. `old`: its live times are. */
    record Row(String system, String line, int color, int textColor, String to, String direction, String from, boolean old, List<Time> times) {}

    /** `track` and `load` are of this train alone. */
    record Time(long at, boolean live, boolean cancelled, boolean delayed, String track, String load) {}

    /** The server sends at most 12 rows and 12 times. Longer lists are not read to their end. */
    private static final int MAX_ROWS = 12;
    private static final int MAX_TIMES = 12;

    /** @throws IllegalArgumentException if it is not an answer this version can read */
    static Answer of(String json) {
        Map<String, Object> from = Json.object(json);
        if (!Double.valueOf(1).equals(from.get("v"))) throw new IllegalArgumentException("another version");
        List<Row> rows = new ArrayList<>();
        for (Object row : Json.list(from.get("rows"))) if (rows.size() < MAX_ROWS) rows.add(row(Json.map(row)));
        return new Answer(time(from.get("at")), status(from.get("status")), optionalTime(from.get("dataAt")), optionalTime(from.get("coveredUntil")), optionalTime(from.get("until")), List.copyOf(rows));
    }

    /** What a later version of the server may add tells this one only that there is nothing to show. */
    private static Status status(Object name) {
        for (Status status : Status.values()) if (status.name().equalsIgnoreCase(String.valueOf(name))) return status;
        return Status.UNAVAILABLE;
    }

    private static Row row(Map<String, Object> from) {
        String system = PlainText.of(from.get("system"), 10);
        // A rerouted train's line can be "6 via 5"; the badge has the line alone.
        String line = before(PlainText.of(from.get("line")), " via ");
        String to = PlainText.of(from.get("to"));
        // Muni writes the apostrophe with a backtick, and the way after the destination.
        if (system.equals("muni")) to = before(to, " via ").replace('`', '\u2019');
        if (line.isEmpty() || to.isEmpty()) throw new IllegalArgumentException("a row without a name");
        List<Time> times = new ArrayList<>();
        for (Object value : Json.list(from.get("times"))) {
            if (times.size() == MAX_TIMES) break;
            Map<String, Object> time = Json.map(value);
            times.add(new Time(time(time.get("at")), Boolean.TRUE.equals(time.get("live")), "cancelled".equals(time.get("state")), "delayed".equals(time.get("state")), PlainText.of(time.get("track"), 12), PlainText.of(time.get("load"), 12)));
        }
        return new Row(system, line, color(from.get("color")), color(from.get("textColor")), to, PlainText.of(from.get("direction")), PlainText.of(from.get("from")), Boolean.TRUE.equals(from.get("old")), List.copyOf(times));
    }

    private static String before(String text, String mark) {
        int at = text.indexOf(mark);
        return at > 0 ? text.substring(0, at) : text;
    }

    private static int color(Object hex) {
        return hex instanceof String text && text.matches("[0-9a-fA-F]{6}") ? Integer.parseInt(text, 16) : -1;
    }

    private static long optionalTime(Object value) {
        return value == null ? 0 : time(value);
    }

    private static long time(Object value) {
        // Between 2001 and 2100: a time in milliseconds, or none at all, is a mistake.
        if (value instanceof Double seconds && seconds >= 1e9 && seconds < 4.1e9) return seconds.longValue();
        throw new IllegalArgumentException("not a time");
    }

    /** Of a place with several systems, one can be old alone. If the server does not say which, all are. */
    boolean isOld(Row row) {
        return status == Status.OLD && (row.old() || rows.stream().noneMatch(Row::old));
    }

    /** After `until`, a new answer has the next trains: not worth a warning while one is about to come. */
    private static final long SOON_SECONDS = 60;

    /** Trains may run that are not in it. `isFailing`: the last fetch brought nothing. */
    boolean isPartly(long now, boolean isFailing) {
        return status == Status.PARTLY || (until > 0 && now > until && (isFailing || now - at > SOON_SECONDS));
    }

    /** No live time in it, so its times do not age with the minutes. */
    boolean isTimetable() {
        return dataAt == 0;
    }
}

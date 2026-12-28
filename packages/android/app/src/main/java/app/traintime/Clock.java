package app.traintime;

import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

/** Clock times as the app writes them, "5:43 PM", always in the station's time zone. */
final class Clock {

    private static final DateTimeFormatter DIGITS = DateTimeFormatter.ofPattern("h:mm", Locale.US);
    private static final DateTimeFormatter HALF = DateTimeFormatter.ofPattern("a", Locale.US);
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("EEE", Locale.US);
    /** Nearer times need no weekday, even across midnight. */
    private static final long SAME_NIGHT_SECONDS = 6 * 3600;

    private Clock() {}

    private static ZonedDateTime at(long unix, Region region) {
        return Instant.ofEpochSecond(unix).atZone(region.zone);
    }

    /** "5:43" */
    static String digits(long unix, Region region) {
        return DIGITS.format(at(unix, region));
    }

    /** "AM" or "PM" */
    static String half(long unix, Region region) {
        return HALF.format(at(unix, region));
    }

    /** "5:43 PM" */
    static String full(long unix, Region region) {
        return digits(unix, region) + " " + half(unix, region);
    }

    /** "Sun" if the time is on another day and not just the coming or last night, else "". */
    static String otherDay(long unix, long now, Region region) {
        if (Math.abs(unix - now) <= SAME_NIGHT_SECONDS || at(unix, region).toLocalDate().equals(at(now, region).toLocalDate())) return "";
        return DAY.format(at(unix, region));
    }

    /** "5:43", and AM or PM and the day only where they are others than now. */
    static String brief(long unix, long now, Region region) {
        return brief(unix, now, now, region);
    }

    /** The same beside a time before it, `previous`, which may have said the day or the half already. */
    static String brief(long unix, long previous, long now, Region region) {
        String day = otherDay(unix, now, region);
        if (day.equals(otherDay(previous, now, region))) day = "";
        // A new day always says its half: what was said before was another day's.
        return (day.isEmpty() ? "" : day + " ") + digits(unix, region) + (day.isEmpty() && isSameHalf(unix, previous, region) ? "" : " " + half(unix, region));
    }

    /** "Sun 5:43 PM", the day only where it is another than now. */
    static String clear(long unix, long now, Region region) {
        String day = otherDay(unix, now, region);
        return (day.isEmpty() ? "" : day + " ") + full(unix, region);
    }

    static boolean isSameHalf(long a, long b, Region region) {
        return at(a, region).toLocalDate().equals(at(b, region).toLocalDate()) && half(a, region).equals(half(b, region));
    }
}

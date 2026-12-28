package app.traintime;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * What the notification of a followed station says, in both of its forms.
 *
 * @param header   the small line above it
 * @param title    not in the form with values
 * @param expanded the title when it is opened
 * @param lines    one for each train
 * @param values   the same trains for Android 17's form, or none if that form cannot tell them apart
 */
record NoticeWords(String header, String title, String expanded, List<String> lines, String valuesHeader, List<Value> values) {

    /** `zeroAt`: Unix seconds by the server's clock to count down to, or 0 to show `text`. */
    record Value(String label, long zeroAt, String text) {}

    /** Android has room for about this many letters. */
    private static final int LABEL = 10;
    /** A short word alone, as in "R Bay", says too little. */
    private static final int SHORT = 3;
    /** Beginnings that several destinations have, so that alone they do not say where a train goes. */
    private static final Set<String> SHARED = Set.of(
        "north", "south", "east", "west", "upper", "lower", "santa", "saint", "fort", "port", "mount", "grand", "great", "long", "park", "union",
        "bukit", "jurong", "tampines", "punggol", "woodlands", "bedok", "marina"
    );

    /** `until` is when the following ends, in Unix seconds. */
    static NoticeWords of(Place place, Saved saved, Saved.Moment moment, long until) {
        Region region = place.region();
        String name = place.name();
        String ends = name + ", until " + Clock.full(until, region);
        Answer answer = saved.answer();
        long now = saved.serverNow(moment);
        long busy = saved.busyUntil(moment);
        String wait = "Busy. Next refresh at " + Clock.brief(busy, now, region);
        boolean isOffline = saved.problem() == Saved.Problem.NO_CONNECTION;
        String trouble = isOffline ? "no connection" : "no new times";
        if (answer == null) {
            boolean isFailing = saved.problem() != Saved.Problem.NONE;
            String title = isFailing ? capital(trouble) + ", " + name : name;
            return new NoticeWords("", title, isFailing ? title : ends, List.of(busy > 0 ? wait : isFailing ? "No current times" : "Getting times"), name, List.of());
        }

        List<Trains.Train> trains = Trains.forNotice(Trains.ahead(answer, now));
        long old = trains.stream().filter((train) -> isOld(answer, train)).count();
        boolean isFailing = saved.problem() != Saved.Problem.NONE || (answer.status() == Answer.Status.OLD && (old > 0 || trains.isEmpty()));
        // One system of several can be old alone.
        if (saved.problem() == Saved.Problem.NONE && old > 0 && old < trains.size()) trouble = "some times are old";
        String age = answer.isTimetable() ? "timetable" : "as of " + Clock.clear(answer.dataAt(), now, region);
        // First, because the end of a title is what is cut.
        String title = isFailing ? capital(trouble) + ", " + name : name;
        List<String> lines = new ArrayList<>();
        for (Trains.Train train : trains) lines.add(line(train, now, region));
        if (lines.isEmpty()) lines.add(Trains.isAllCancelled(answer, now) ? "Trains cancelled" : "No current times");
        boolean isPartly = answer.isPartly(now, saved.problem() != Saved.Problem.NONE);
        if (isPartly && !trains.isEmpty()) lines.add("Some trains may be missing");
        if (busy > 0) lines.add(wait);
        String state = isFailing ? trouble + ", " : isPartly ? "some missing, " : "";
        return new NoticeWords(isPartly ? "some missing, " + age : age, title, isFailing ? title : ends, List.copyOf(lines), capital(state) + name + ", " + age, busy > 0 ? List.of() : values(saved, answer, now, region));
    }

    private static boolean isOld(Answer answer, Trains.Train train) {
        return train.next().live() && answer.isOld(train.row());
    }

    /** "F Jamaica-179 St: 5:43, 5:50, at Upper Level". What is cut at the end is not the time. */
    private static String line(Trains.Train train, long now, Region region) {
        Answer.Time next = train.next();
        String name = Badge.written(train.row()) + " " + train.row().to() + ": ";
        String place = train.row().from().isEmpty() ? "" : ", at " + train.row().from();
        List<Answer.Time> later = Trains.later(train, 1);
        if (next.delayed()) {
            if (later.isEmpty()) return name + "delayed" + place;
            return name + "delayed, then " + Clock.brief(later.get(0).at(), now, region) + (later.get(0).live() ? "" : ", scheduled") + place;
        }
        StringBuilder times = new StringBuilder(Clock.brief(next.at(), now, region));
        // One word at the end speaks for both times, so both must be of one kind.
        if (!later.isEmpty() && later.get(0).live() == next.live()) times.append(", ").append(Clock.brief(later.get(0).at(), next.at(), now, region));
        return name + times + (next.live() ? "" : ", scheduled") + place;
    }

    /**
     * For Android 17's form, which has room for a short label and one value for each train. None if the label would
     * have to say more: that a time is scheduled, where the train leaves, or which of two destinations is meant.
     */
    private static List<Value> values(Saved saved, Answer answer, long now, Region region) {
        List<Trains.Train> trains = Trains.forNotice(Trains.ahead(answer, now, true));
        boolean isLong = false;
        for (Trains.Train train : trains) {
            Answer.Time next = train.next();
            if (!next.delayed() && !next.live() || !train.row().from().isEmpty()) return List.of();
            isLong |= !next.delayed() && (!Clock.isSameHalf(next.at(), now, region) || !Clock.otherDay(next.at(), now, region).isEmpty());
        }
        List<Value> values = new ArrayList<>();
        Set<String> labels = new HashSet<>();
        for (Trains.Train train : trains) {
            String label = label(train.row(), answer.rows());
            if (label.isEmpty() || !labels.add(label)) return List.of();
            Answer.Time next = train.next();
            String time = next.delayed() ? "Delayed" : isLong ? Clock.clear(next.at(), now, region) : Clock.digits(next.at(), region);
            // A countdown must not run on when nobody knows whether it is still true.
            boolean mayCount = !next.delayed() && saved.problem() == Saved.Problem.NONE && !isOld(answer, train);
            values.add(new Value(label, mayCount ? next.at() : 0, time));
        }
        // Three have no room for more than the digits.
        return List.copyOf(isLong && values.size() > 2 ? values.subList(0, 2) : values);
    }

    /**
     * "F Jamaica": the line and the start of the destination. "" if that would not say which it is: a beginning such
     * as "San" never does, and any other not where the station also has trains to another place that begins so.
     */
    static String label(Answer.Row row, List<Answer.Row> all) {
        // PATH's lines are named after their ends already.
        String line = row.system().equals("path") ? "" : Badge.plain(row);
        String to = plain(row.to());
        String[] words = to.split(" ");
        String start = words[0];
        int room = LABEL - (line.isEmpty() ? 0 : line.length() + 1);
        for (int i = 1; i < words.length; i++) {
            String longer = start + " " + words[i];
            boolean isShort = i == 1 && start.length() <= SHORT;
            // One letter more is better than one missing at the end: "R Bay Ridge".
            if (longer.length() > (isShort ? room + 1 : room)) {
                if (isShort && room >= start.length() + 1 + SHORT) start = longer.substring(0, room);
                break;
            }
            start = longer;
        }
        // The name of a terminal can have two parts, and the first is enough.
        boolean isWhole = start.equals(to) || start.equals(plain(row.to().split("[-/]")[0]));
        boolean saysNothing = start.matches("\\p{L}{1,3}\\.?") && !start.equals("SFO") || SHARED.contains(start.toLowerCase(Locale.US));
        if (!isWhole && saysNothing) return "";
        if (!start.equals(to)) {
            for (Answer.Row other : all) {
                String place = plain(other.to());
                if (!place.equals(to) && place.startsWith(start)) return "";
            }
        }
        return line.isEmpty() ? start : line + " " + start;
    }

    private static String plain(String to) {
        return to.replaceAll("[ \\-/]+", " ").trim();
    }

    /** The trouble begins a line. */
    private static String capital(String text) {
        return text.isEmpty() ? text : text.substring(0, 1).toUpperCase(Locale.US) + text.substring(1);
    }
}

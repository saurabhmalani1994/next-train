package app.traintime;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Everything the widget says, for both of its sizes: which state it is in, and the words for it.
 *
 * @param about     under the name: how old the times are, or what is being done about it
 * @param band      a warning over the trains of the wide one, or ""
 * @param trains    none if there is a message instead
 * @param refreshing no further tap counts
 */
record WidgetWords(Two name, Two about, String band, List<Line> trains, Message message, boolean refreshing) {

    /** The words of the wide size and of the small one. */
    record Two(String wide, String small) {
        static Two same(String text) {
            return new Two(text, text);
        }
    }

    enum Action { NONE, REFRESH, CHOOSE }

    /** `text` is only in the wide size. */
    record Message(Two title, String text, Action action, Two button) {}

    /**
     * One train.
     *
     * @param day   "Sat" if it is not today, else ""
     * @param time  "5:43", or "Delayed"
     * @param half  "PM"; the wide size shows it only with `needsHalf`
     * @param scheduled from a timetable: shown light, with a clock
     * @param from  "at Port Authority", the part of a large station where it leaves, or ""
     * @param under the direction, or what else is known
     * @param track "Track 2" beside a direction, where there is room for it, or ""
     */
    record Line(Badge badge, String to, String from, String under, String track, String day, String time, String half, boolean needsHalf, boolean scheduled, boolean delayed, List<String> later, String laterKind, String spoken) {
        /** "Sat PM", for a train of another day. */
        String dayText() {
            return day + " " + half;
        }

        /** "5:50, 5:57" */
        String laterText(int most) {
            return later.isEmpty() ? "" : laterKind + String.join(", ", later.subList(0, Math.min(most, later.size())));
        }
    }

    private static final long LONG_SECONDS = 600;
    static final String CHOOSE = "Choose a station";
    private static final Two NEW_TIMES = new Two("Get new times", "Refresh");
    private static final Two CHOOSE_ONE = new Two(CHOOSE, "Choose");

    /** `place` is null for "The last station I opened" as long as none was. */
    static WidgetWords of(Place place, Saved saved, Saved.Moment moment, boolean refreshing) {
        return of(place, saved, moment, refreshing, false);
    }

    /** `tapped`: the rider wants new times. If the server has asked to be left alone, the widget says until when. */
    static WidgetWords of(Place place, Saved saved, Saved.Moment moment, boolean refreshing, boolean tapped) {
        WidgetWords words = ofState(place, saved, moment, refreshing);
        long busy = saved.busyUntil(moment);
        if (!tapped || busy == 0 || place == null || refreshing) return words;
        String until = Clock.brief(busy, saved.serverNow(moment), place.region());
        String next = "Busy. Next refresh at " + until;
        Two about = new Two(words.about.wide(), "busy until " + until);
        Message message = words.message == null ? null : new Message(words.message.title(), next, words.message.action(), words.message.button());
        return new WidgetWords(words.name, about, message == null ? next : "", words.trains, message, false);
    }

    private static WidgetWords ofState(Place place, Saved saved, Saved.Moment moment, boolean refreshing) {
        if (place == null) {
            return message(Two.same("Train Time"), Two.same(""), new Message(Two.same("No station chosen"), "Open a station in the app, or choose one.", Action.CHOOSE, CHOOSE_ONE), false);
        }
        Two name = Two.same(place.name());
        Answer answer = saved.answer();
        if (place.isWithoutTimes()) {
            return message(name, Two.same("MRT/LRT"), new Message(Two.same("No train times for MRT"), "They are not published.", Action.CHOOSE, new Two("Choose a bus stop", "Choose")), false);
        }
        if (answer == null) {
            Two about = refreshing ? Two.same("refreshing") : code(place, "", "");
            if (refreshing || saved.problem() == Saved.Problem.NONE) return message(name, code(place, "", ""), new Message(Two.same("Getting times"), "", Action.NONE, Two.same("")), refreshing);
            boolean offline = saved.problem() == Saved.Problem.NO_CONNECTION;
            return message(name, about, new Message(Two.same(offline ? "No connection" : "No times right now"), offline ? "" : "The times service has none to give.", Action.REFRESH, NEW_TIMES), false);
        }

        long now = saved.serverNow(moment);
        Two about = refreshing ? Two.same("refreshing") : asOf(place, answer, now);
        if (answer.status() == Answer.Status.UNKNOWN) return message(name, about, new Message(new Two("This station is no longer listed", "Station not listed"), "", Action.CHOOSE, CHOOSE_ONE), refreshing);
        if (answer.status() == Answer.Status.UNSUPPORTED) return message(name, about, new Message(Two.same("No times for this station"), "", Action.CHOOSE, CHOOSE_ONE), refreshing);

        List<Trains.Train> trains = Trains.forWidget(Trains.ahead(answer, now));
        if (trains.isEmpty()) return message(name, about, nothing(place, answer, now), refreshing);

        List<Line> lines = new ArrayList<>();
        for (Trains.Train train : trains) lines.add(line(train, answer, now, place.region()));
        String band = "";
        String few = place.isBusStop() ? "Some buses may be missing" : "Some trains may be missing";
        boolean isPartly = answer.isPartly(now, saved.problem() != Saved.Problem.NONE);
        String changed = isPartly ? " " + few + "." : place.isBusStop() ? " Buses may have changed." : " Trains may have changed.";
        // The small one has room for the first train only.
        boolean isFirstOld = isOld(answer, trains.get(0)), isAnyOld = trains.stream().anyMatch((train) -> isOld(answer, train));
        Two said = about;
        String digits = answer.isTimetable() ? "timetable" : "as of " + Clock.digits(answer.dataAt(), place.region());
        if (saved.problem() == Saved.Problem.NO_CONNECTION) {
            band = "No connection." + changed;
            said = new Two(about.wide(), answer.isTimetable() ? "offline, timetable" : "offline, " + digits);
        } else if (saved.problem() == Saved.Problem.NO_NEW_TIMES || isAnyOld) {
            // One system of several can be old alone.
            boolean isAll = saved.problem() != Saved.Problem.NONE || trains.stream().allMatch((train) -> isOld(answer, train));
            band = (isAll ? "No new times." : "Some times are old.") + changed;
            if (saved.problem() != Saved.Problem.NONE || isFirstOld) said = new Two(about.wide(), "not renewed, " + digits);
        } else if (isPartly) {
            band = few;
            said = new Two(about.wide(), "some missing, " + digits);
        }
        return new WidgetWords(name, refreshing ? about : said, band, List.copyOf(lines), null, refreshing);
    }

    private static boolean isOld(Answer answer, Trains.Train train) {
        return train.next().live() && answer.isOld(train.row());
    }

    private static WidgetWords message(Two name, Two about, Message message, boolean refreshing) {
        return new WidgetWords(name, about, "", List.of(), message, refreshing);
    }

    /** Why no train is shown. "No trains" is said only of an answer that is complete, empty and fresh. */
    private static Message nothing(Place place, Answer answer, long now) {
        if (answer.coveredUntil() > 0 && answer.coveredUntil() <= now) {
            return new Message(new Two("This timetable has ended", "Timetable has ended"), "Trains may still run.", Action.REFRESH, NEW_TIMES);
        }
        boolean isWhole = answer.rows().isEmpty() && answer.status() == Answer.Status.OK && !Trains.isTooOld(answer, now);
        if (isWhole && answer.coveredUntil() > 0) return new Message(Two.same("Later times are not known yet"), "", Action.REFRESH, NEW_TIMES);
        if (isWhole) return new Message(Two.same(place.isBusStop() ? "No buses listed" : "No trains listed"), "Service may have ended for now.", Action.REFRESH, NEW_TIMES);
        if (answer.rows().isEmpty() && !Trains.isTooOld(answer, now)) return new Message(Two.same("No times right now"), "Some could not be read.", Action.REFRESH, NEW_TIMES);
        if (Trains.isAllCancelled(answer, now)) return new Message(Two.same(place.isBusStop() ? "Buses cancelled" : "Trains cancelled"), "No other times are known.", Action.REFRESH, NEW_TIMES);
        return new Message(Two.same("These times have passed"), now - answer.at() < LONG_SECONDS ? "" : "It is long since the last refresh.", Action.REFRESH, NEW_TIMES);
    }

    private static Two asOf(Place place, Answer answer, long now) {
        if (answer.isTimetable()) return answer.rows().isEmpty() ? code(place, "as of " + Clock.clear(answer.at(), now, place.region()), "as of " + Clock.digits(answer.at(), place.region())) : code(place, "timetable", "timetable");
        String wide = "as of " + Clock.clear(answer.dataAt(), now, place.region());
        return code(place, wide, "as of " + Clock.digits(answer.dataAt(), place.region()));
    }

    /** A bus stop's number goes first: opposite stops often share a name. */
    private static Two code(Place place, String wide, String small) {
        if (!place.isBusStop()) return Two.same(wide);
        return new Two("Stop " + place.stopCode() + (wide.isEmpty() ? "" : ", " + wide), place.stopCode() + (small.isEmpty() ? "" : ", " + small));
    }

    private static Line line(Trains.Train train, Answer answer, long now, Region region) {
        Answer.Row row = train.row();
        Answer.Time next = train.next();
        List<Answer.Time> after = Trains.later(train, 2);
        List<String> later = new ArrayList<>();
        List<String> laterSpoken = new ArrayList<>();
        for (Answer.Time time : after) {
            // Beside each other, so AM or PM only where it changes from the time before.
            boolean isFirst = later.isEmpty();
            later.add(Clock.brief(time.at(), isFirst ? next.delayed() ? now : next.at() : after.get(0).at(), now, region));
            laterSpoken.add(later.get(later.size() - 1));
        }
        boolean changesKind = !after.isEmpty() && (next.delayed() || after.get(0).live() != next.live());
        String kind = !changesKind ? "" : after.get(0).live() ? next.delayed() ? "" : "live " : "scheduled ";
        Badge badge = Badge.of(row);
        String day = next.delayed() ? "" : Clock.otherDay(next.at(), now, region);
        String time = next.delayed() ? "Delayed" : Clock.digits(next.at(), region);
        String half = next.delayed() ? "" : Clock.half(next.at(), region);
        String said = next.delayed() ? "delayed" : (day.isEmpty() ? "" : day + " ") + time + " " + half + (next.live() ? "" : ", scheduled");
        String spoken = badge.spoken() + " to " + row.to() + where(train, answer) + ", " + said + (laterSpoken.isEmpty() ? "" : ", then " + kind + String.join(" and ", laterSpoken));
        return new Line(badge, row.to(), row.from().isEmpty() ? "" : "at " + row.from(), under(train), besides(train), day, time, half, !next.delayed() && !Clock.isSameHalf(next.at(), now, region), !next.live() && !next.delayed(), next.delayed(), List.copyOf(later), kind, spoken);
    }

    /** What a listener needs to know besides: the part of the station, the track, and how full a bus is. */
    private static String where(Trains.Train train, Answer answer) {
        Answer.Row row = train.row();
        StringBuilder where = new StringBuilder(row.from().isEmpty() ? "" : ", at " + row.from());
        // The destination says which way, unless the line goes there both ways. A platform is always worth saying.
        boolean isUnclear = answer.rows().stream().anyMatch((other) -> other.line().equals(row.line()) && other.to().equals(row.to()) && !other.direction().equals(row.direction()));
        if (!row.direction().isEmpty() && (isUnclear || row.direction().startsWith("Platform"))) where.append(", ").append(row.direction());
        String track = track(train), load = load(train);
        if (!track.isEmpty()) where.append(", on track ").append(track);
        if (!load.isEmpty()) where.append(", ").append(load.toLowerCase(Locale.US));
        return where.toString();
    }

    /** The subway's track codes are internal and mean nothing on the platform. */
    private static String track(Trains.Train train) {
        return train.row().system().equals("subway") ? "" : train.next().track();
    }

    private static String load(Trains.Train train) {
        return switch (train.next().load()) {
            case "seats" -> "Seats";
            case "standing" -> "Standing";
            case "limited" -> "Limited standing";
            default -> "";
        };
    }

    /** Some directions are platforms already. */
    private static String besides(Trains.Train train) {
        String direction = train.row().direction();
        return direction.isEmpty() || direction.startsWith("Platform") || track(train).isEmpty() ? "" : "Track " + track(train);
    }

    private static String under(Trains.Train train) {
        Answer.Row row = train.row();
        if (!row.direction().isEmpty()) return row.direction();
        return track(train).isEmpty() ? load(train) : "Track " + track(train);
    }
}

package app.traintime;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Which trains of an answer are still ahead, and which of those are shown. The order is the app's own. */
final class Trains {

    /** A row of the answer with the times that are still ahead, never empty. */
    record Train(Answer.Row row, List<Answer.Time> times) {
        Answer.Time next() {
            return times.get(0);
        }
    }

    /** Live times older than this are not shown, even if still ahead. */
    static final long MAX_AGE_SECONDS = 3600;
    static final int MAX_IN_NOTICE = 3;

    private Trains() {}

    /** How long after its time a train may still stand there: as in the app. */
    static long goneSeconds(String system) {
        return system.equals("subway") || system.equals("sgbus") ? 60 : 30;
    }

    /** All that are ahead, the soonest first. A delayed one, whose time is not known, comes after those that run. */
    static List<Train> ahead(Answer answer, long now) {
        return ahead(answer, now, false);
    }

    /** `exact`: a train is gone at its very second, for a countdown that must not run below zero. */
    static List<Train> ahead(Answer answer, long now, boolean exact) {
        List<Train> trains = new ArrayList<>();
        if (isTooOld(answer, now)) return trains;
        for (Answer.Row row : answer.rows()) {
            long grace = exact ? 0 : goneSeconds(row.system());
            List<Answer.Time> times = new ArrayList<>();
            for (Answer.Time time : row.times()) if (!time.cancelled() && (time.delayed() || time.at() + grace > now)) times.add(time);
            if (!times.isEmpty()) trains.add(new Train(row, List.copyOf(times)));
        }
        // Stable, so that at equal times the server's fixed order stays.
        trains.sort(Comparator.comparing((Train t) -> t.next().delayed()).thenComparing((t) -> t.next().at()));
        return trains;
    }

    /** Nothing is ahead but trains that do not run. */
    static boolean isAllCancelled(Answer answer, long now) {
        if (isTooOld(answer, now) || !ahead(answer, now).isEmpty()) return false;
        for (Answer.Row row : answer.rows()) for (Answer.Time time : row.times()) if (time.cancelled() && time.at() + goneSeconds(row.system()) > now) return true;
        return false;
    }

    static boolean isTooOld(Answer answer, long now) {
        return now - (answer.isTimetable() ? answer.at() : answer.dataAt()) > MAX_AGE_SECONDS;
    }

    /** The next one each way; where all go the same way, or nobody says which, the next two. */
    static List<Train> forWidget(List<Train> ahead) {
        Map<String, Train> ways = new LinkedHashMap<>();
        for (Train train : ahead) ways.putIfAbsent(train.row().direction(), train);
        List<Train> chosen = ways.size() > 1 ? new ArrayList<>(ways.values()) : ahead;
        return List.copyOf(chosen.subList(0, Math.min(2, chosen.size())));
    }

    /** The next three of different line and destination. */
    static List<Train> forNotice(List<Train> ahead) {
        List<Train> chosen = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (Train train : ahead) {
            if (chosen.size() < MAX_IN_NOTICE && seen.add(train.row().line() + "|" + train.row().to())) chosen.add(train);
        }
        return chosen;
    }

    /**
     * The trains after the next one, at most `most`, and all of one kind: a live time and one from the timetable
     * never stand in one list as if they were the same.
     */
    static List<Answer.Time> later(Train train, int most) {
        List<Answer.Time> later = new ArrayList<>();
        for (Answer.Time time : train.times().subList(1, train.times().size())) {
            if (time.delayed()) continue;
            if (later.size() == most || (!later.isEmpty() && later.get(0).live() != time.live())) break;
            later.add(time);
        }
        return later;
    }
}

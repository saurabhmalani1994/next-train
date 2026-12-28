package app.traintime;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The last answer for a station, and how the last fetch went.
 *
 * @param text      the answer as it came, or null before the first one
 * @param received  the phone's clocks when it came
 * @param problem   what went wrong since, if anything
 * @param waitUntil the server asked not to be asked again before this, by `elapsed`
 */
record Saved(String text, Answer answer, Moment received, Problem problem, Moment waitUntil) {

    enum Problem {
        NONE,
        /** Nobody could be reached. */
        NO_CONNECTION,
        /** The server or the operator had no new times to give. */
        NO_NEW_TIMES,
    }

    /**
     * The phone's clocks at one moment. The clock on its screen can be wrong or be set; `elapsed` counts on by
     * itself until the phone restarts, which `boot` tells.
     *
     * @param wall    Unix time in milliseconds
     * @param elapsed milliseconds since the phone started
     * @param boot    how often it has started, or -1 if not known
     */
    record Moment(long wall, long elapsed, int boot) {
        static final Moment NONE = new Moment(0, 0, -1);

        boolean isSameRun(Moment later) {
            return boot >= 0 && boot == later.boot && elapsed <= later.elapsed;
        }
    }

    static final Saved EMPTY = new Saved(null, null, Moment.NONE, Problem.NONE, Moment.NONE);
    /** The longest wait a server is believed. */
    static final long MAX_WAIT_MS = 3600_000;

    Saved with(String newText, Answer newAnswer, Moment now) {
        return new Saved(newText, newAnswer, now, Problem.NONE, Moment.NONE);
    }

    Saved failed(Problem why, long waitMs, Moment now) {
        Moment until = waitMs <= 0 ? Moment.NONE : new Moment(now.wall, now.elapsed + Math.min(waitMs, MAX_WAIT_MS), now.boot);
        return new Saved(text, answer, received, why, until);
    }

    boolean mustWait(Moment now) {
        return waitUntil.boot == now.boot && waitUntil.elapsed > now.elapsed && waitUntil.elapsed - now.elapsed <= MAX_WAIT_MS;
    }

    /** Unix seconds by the server's clock from when it may be asked again, or 0 for at once. */
    long busyUntil(Moment now) {
        return mustWait(now) ? serverNow(now) + (waitUntil.elapsed - now.elapsed + 999) / 1000 : 0;
    }

    /** Unix seconds now by the server's clock, which is right where the phone's may not be. */
    long serverNow(Moment now) {
        if (answer != null && received.isSameRun(now)) return answer.at() + (now.elapsed - received.elapsed) / 1000;
        return now.wall / 1000;
    }

    /** Milliseconds since the answer came, or a very long time. */
    long age(Moment now) {
        return answer != null && received.isSameRun(now) ? now.elapsed - received.elapsed : Long.MAX_VALUE;
    }

    String toJson() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("text", text);
        map.put("wall", received.wall);
        map.put("elapsed", received.elapsed);
        map.put("boot", received.boot);
        map.put("problem", problem.name());
        map.put("waitElapsed", waitUntil.elapsed);
        map.put("waitBoot", waitUntil.boot);
        return Json.write(map);
    }

    /** What another version of the app saved, or a damaged file, is as good as nothing. */
    static Saved of(String json) {
        if (json == null) return EMPTY;
        try {
            Map<String, Object> map = Json.object(json);
            String text = (String) map.get("text");
            return new Saved(
                text,
                text == null ? null : Answer.of(text),
                new Moment(number(map, "wall"), number(map, "elapsed"), (int) number(map, "boot")),
                Problem.valueOf((String) map.get("problem")),
                new Moment(0, number(map, "waitElapsed"), (int) number(map, "waitBoot"))
            );
        } catch (IllegalArgumentException | ClassCastException | NullPointerException e) {
            return EMPTY;
        }
    }

    private static long number(Map<String, Object> map, String key) {
        return ((Double) map.get(key)).longValue();
    }
}

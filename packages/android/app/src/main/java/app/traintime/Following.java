package app.traintime;

import java.util.function.Consumer;

/**
 * One station followed for 30 minutes: when to fetch, when to redraw, and when it is over. It fetches only while the
 * screen is on. Main thread only. Without Android types, so it can be unit tested; FollowService is the real phone.
 */
final class Following {

    static final long LASTS_MS = 30 * 60_000;
    static final long EVERY_MS = 30_000;
    /** After a second failure in a row. */
    static final long SLOWER_MS = 60_000;
    /** Turning the screen off and on does not fetch more often than this, nor does tapping Refresh than the next. */
    static final long SCREEN_MS = 10_000;
    static final long TAP_MS = 2_000;

    interface Phone {
        Saved.Moment moment();

        boolean isScreenOn();

        void fetch(Consumer<Reply> done);

        /** Runs later. Only one at a time: the next call replaces it. */
        void wake(long ms, Runnable task);

        void sleep();

        void show(NoticeWords words, Saved.Moment now, long serverNow);

        /** The end: no more fetching, and the notification goes away. */
        void end();
    }

    final Place place;

    private final Phone phone;
    private final long endsAt;
    private long until;
    private Saved saved = Saved.EMPTY;
    private NoticeWords shown;
    private boolean isFetching;
    private boolean isOver;
    private int failures;
    private long askedAt;
    private long nextFetch;

    Following(Place place, Phone phone) {
        this.place = place;
        this.phone = phone;
        Saved.Moment now = phone.moment();
        endsAt = now.elapsed() + LASTS_MS;
        until = (now.wall() + LASTS_MS) / 1000;
        nextFetch = now.elapsed();
        askedAt = now.elapsed() - LASTS_MS;
    }

    /** When it ends, in Unix seconds: by the phone's clock at first, by the server's once it has answered. */
    long until() {
        return until;
    }

    /** Looks at what is due. Called at the start, when the time set with `wake` has come, and when the screen goes on or off. */
    void step() {
        if (isOver) return;
        Saved.Moment now = phone.moment();
        if (now.elapsed() >= endsAt) {
            stop();
            return;
        }
        if (shown == null) show(now);
        if (!phone.isScreenOn()) {
            phone.sleep();
            return;
        }
        if (!isFetching && now.elapsed() >= nextFetch && !saved.mustWait(now)) fetch(now);
        if (isOver) return;
        show(now);
        phone.wake(Math.max(250, untilNext(now)), this::step);
    }

    void screenOn() {
        long now = phone.moment().elapsed();
        if (now - askedAt >= SCREEN_MS) nextFetch = Math.min(nextFetch, now);
        step();
    }

    void refresh() {
        long now = phone.moment().elapsed();
        if (now - askedAt >= TAP_MS) nextFetch = now;
        step();
    }

    void stop() {
        if (isOver) return;
        isOver = true;
        phone.sleep();
        phone.end();
    }

    private void fetch(Saved.Moment started) {
        isFetching = true;
        askedAt = started.elapsed();
        phone.fetch((reply) -> {
            isFetching = false;
            if (isOver) return;
            saved = reply.after(saved, phone.moment());
            Saved.Moment now = phone.moment();
            long ends = saved.serverNow(now) + (endsAt - now.elapsed()) / 1000;
            // Not for a second more or less, which could turn the minute shown back and forth.
            if (saved.answer() != null && Math.abs(ends - until) > 5) until = ends;
            failures = reply.problem() == Saved.Problem.NONE ? 0 : failures + 1;
            // From when it was asked, so that a slow answer does not stretch the pace.
            nextFetch = askedAt + (failures > 1 ? SLOWER_MS : EVERY_MS);
            Answer.Status status = saved.answer() == null ? null : saved.answer().status();
            // Asking again would not help: this station has no times, or is gone.
            if (status == Answer.Status.UNSUPPORTED || status == Answer.Status.UNKNOWN) stop();
            else step();
        });
    }

    private void show(Saved.Moment now) {
        NoticeWords words = NoticeWords.of(place, saved, now, until);
        if (words.equals(shown)) return;
        shown = words;
        phone.show(words, now, saved.serverNow(now));
    }

    /** Milliseconds to the next fetch, the end, or the moment a train has gone, whichever comes first. */
    private long untilNext(Saved.Moment now) {
        long next = endsAt - now.elapsed();
        if (!isFetching) {
            long fetch = saved.mustWait(now) ? Math.max(nextFetch, saved.waitUntil().elapsed()) : nextFetch;
            next = Math.min(next, fetch - now.elapsed());
        }
        if (saved.answer() == null) return next;
        long server = saved.serverNow(now);
        long promised = saved.answer().until() + 1;
        if (promised > server) next = Math.min(next, (promised - server) * 1000);
        for (Answer.Row row : saved.answer().rows()) {
            for (Answer.Time time : row.times()) {
                // Once when a countdown reaches zero, and once when a clock time is taken away.
                for (long at : new long[] { time.at(), time.at() + Trains.goneSeconds(row.system()) }) {
                    if (at > server) next = Math.min(next, (at - server) * 1000);
                }
            }
        }
        return next;
    }
}

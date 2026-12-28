package app.traintime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.junit.Test;

/** The 30 minutes of a followed station, on a phone whose clock the test moves. */
public class FollowingTest {

    private static final class TestPhone implements Following.Phone {
        long ms;
        boolean screen = true;
        boolean ended;
        long wakeAt = -1;
        Runnable task;
        Consumer<Reply> asked;
        final List<Long> fetches = new ArrayList<>();
        final List<NoticeWords> shown = new ArrayList<>();
        /** Null: does not answer until the test does. */
        Reply answer = Reply.of(200, Boards.jay(), null);

        @Override
        public Saved.Moment moment() {
            return new Saved.Moment(Boards.NOW * 1000 + ms, 5_000_000 + ms, 3);
        }

        @Override
        public boolean isScreenOn() {
            return screen;
        }

        @Override
        public void fetch(Consumer<Reply> done) {
            assertFalse("fetches after the end", ended);
            assertTrue("fetches with the screen off", screen);
            fetches.add(ms / 1000);
            asked = done;
            if (answer != null) reply(answer);
        }

        void reply(Reply reply) {
            Consumer<Reply> done = asked;
            asked = null;
            done.accept(reply);
        }

        @Override
        public void wake(long after, Runnable next) {
            wakeAt = ms + after;
            task = next;
        }

        @Override
        public void sleep() {
            task = null;
        }

        @Override
        public void show(NoticeWords words, Saved.Moment now, long serverNow) {
            shown.add(words);
        }

        @Override
        public void end() {
            assertFalse("ends twice", ended);
            ended = true;
        }

        void runUntil(long seconds) {
            while (task != null && wakeAt <= seconds * 1000) {
                ms = Math.max(ms, wakeAt);
                Runnable next = task;
                task = null;
                next.run();
            }
            ms = seconds * 1000;
        }

        NoticeWords last() {
            return shown.get(shown.size() - 1);
        }
    }

    private final TestPhone phone = new TestPhone();
    private final Following following = new Following(Boards.JAY, phone);

    @Test
    public void every30SecondsFor30Minutes() {
        following.step();
        assertEquals("Getting times", phone.shown.get(0).lines().get(0));
        phone.runUntil(1799);
        assertEquals(60, phone.fetches.size());
        assertEquals(List.of(0L, 30L, 60L), phone.fetches.subList(0, 3));
        assertFalse(phone.ended);
        phone.runUntil(1800);
        assertTrue(phone.ended);
        assertNull(phone.task);
        assertEquals(60, phone.fetches.size());
    }

    @Test
    public void aSlowAnswerDoesNotStretchThePace() {
        phone.answer = null;
        following.step();
        phone.ms = 8000;
        phone.reply(Reply.of(200, Boards.jay(), null));
        phone.runUntil(31);
        assertEquals(List.of(0L, 30L), phone.fetches);
    }

    @Test
    public void nothingIsFetchedWhileTheScreenIsOff() {
        following.step();
        phone.runUntil(5);
        phone.screen = false;
        following.step();
        phone.runUntil(600);
        assertEquals(1, phone.fetches.size());
        phone.screen = true;
        following.screenOn();
        assertEquals(List.of(0L, 600L), phone.fetches);
    }

    @Test
    public void theScreenGoingOffAndOnDoesNotFetchTooOften() {
        following.step();
        phone.runUntil(9);
        following.screenOn();
        assertEquals(1, phone.fetches.size());
        phone.runUntil(10);
        following.screenOn();
        assertEquals(2, phone.fetches.size());
    }

    @Test
    public void itEndsInADarkPocketToo() {
        following.step();
        phone.screen = false;
        following.step();
        phone.ms = 1_800_000;
        // The phone's alarm calls this.
        following.step();
        assertTrue(phone.ended);
        following.screenOn();
        following.refresh();
        following.step();
        assertEquals(1, phone.fetches.size());
    }

    @Test
    public void refreshFetchesAtOnceButNotWithEveryTap() {
        following.step();
        phone.runUntil(1);
        following.refresh();
        assertEquals(1, phone.fetches.size());
        phone.runUntil(5);
        following.refresh();
        following.refresh();
        assertEquals(List.of(0L, 5L), phone.fetches);
    }

    @Test
    public void afterFailuresSlowerAndClockTimesOnly() {
        following.step();
        phone.answer = Reply.NO_CONNECTION;
        phone.runUntil(240);
        assertEquals(List.of(0L, 30L, 60L, 120L, 180L, 240L), phone.fetches);
        assertEquals("No connection, Jay St-MetroTech", phone.last().expanded());
        for (NoticeWords.Value value : phone.last().values()) assertEquals(0, value.zeroAt());
        phone.answer = Reply.of(200, Boards.jay(), null);
        phone.runUntil(331);
        assertEquals(List.of(300L, 330L), phone.fetches.subList(6, 8));
        assertTrue(phone.last().expanded().startsWith("Jay St-MetroTech, until "));
    }

    @Test
    public void theServersWaitIsKept() {
        phone.answer = Reply.of(429, null, "100");
        following.step();
        phone.runUntil(50);
        following.refresh();
        assertEquals(1, phone.fetches.size());
        phone.runUntil(101);
        assertEquals(List.of(0L, 100L), phone.fetches);
    }

    @Test
    public void aTrainLeavesTheListInTime() {
        phone.answer = Reply.of(200, Boards.board("ok", Boards.row("F", "Jamaica-179 St", "", Boards.live(60), Boards.live(480))), null);
        following.step();
        phone.answer = null;
        phone.runUntil(59);
        assertEquals("F Jamaica", phone.last().values().get(0).label());
        phone.runUntil(61);
        // Counts down to the F after it at once; in clock times the first stands there a minute longer.
        assertEquals(Boards.NOW + 480, phone.last().values().get(0).zeroAt());
        assertTrue(phone.last().lines().get(0).startsWith("F Jamaica-179 St: 5:43"));
        phone.runUntil(121);
        assertTrue(phone.last().lines().get(0).startsWith("F Jamaica-179 St: 5:50"));
    }

    @Test
    public void aStationWithoutTimesEndsIt() {
        for (String status : new String[] { "unsupported", "unknown" }) {
            TestPhone other = new TestPhone();
            other.answer = Reply.of(200, Boards.board(status), null);
            new Following(Boards.JAY, other).step();
            assertTrue(status, other.ended);
            assertNull(other.task);
        }
    }

    @Test
    public void anAnswerAfterStopChangesNothing() {
        phone.answer = null;
        following.step();
        int before = phone.shown.size();
        following.stop();
        phone.reply(Reply.of(200, Boards.jay(), null));
        assertEquals(before, phone.shown.size());
        assertNull(phone.task);
    }

    @Test
    public void theEndIsGivenByTheServersClock() {
        // The phone is two hours behind.
        phone.answer = Reply.of(200, Boards.jay().replace("\"at\":" + Boards.NOW + ",\"status\"", "\"at\":" + (Boards.NOW + 7200) + ",\"status\""), null);
        assertEquals(Boards.NOW + 1800, following.until());
        following.step();
        assertEquals(Boards.NOW + 7200 + 1800, following.until());
    }
}

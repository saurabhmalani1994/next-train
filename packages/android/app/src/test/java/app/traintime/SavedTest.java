package app.traintime;

import static app.traintime.Boards.MOMENT;
import static app.traintime.Boards.moment;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class SavedTest {

    @Test
    public void isTheSameAfterSaving() {
        Saved saved = Boards.saved(Boards.jay()).failed(Saved.Problem.NO_CONNECTION, 0, moment(9));
        Saved back = Saved.of(saved.toJson());
        assertEquals(saved.answer(), back.answer());
        assertEquals(saved.problem(), back.problem());
        assertEquals(saved.received(), back.received());
        assertEquals(Saved.EMPTY, Saved.of(Saved.EMPTY.toJson()));
    }

    @Test
    public void whatCannotBeReadIsNothing() {
        for (String bad : new String[] { null, "", "{}", "[]", "{\"text\":7}", Boards.saved(Boards.jay()).toJson().replace("NONE", "OTHER") }) assertSame(Saved.EMPTY, Saved.of(bad));
    }

    @Test
    public void aFailureKeepsTheTimesAndANewAnswerEndsIt() {
        Saved failed = Reply.NO_CONNECTION.after(Boards.saved(Boards.jay()), moment(60));
        assertEquals(2, failed.answer().rows().size());
        assertEquals(MOMENT, failed.received());
        assertEquals(Saved.Problem.NONE, Reply.of(200, Boards.jay(), null).after(failed, moment(90)).problem());
    }

    @Test
    public void waitsAsTheServerAsksButNotForever() {
        Saved busy = Reply.of(429, null, "60").after(Saved.EMPTY, MOMENT);
        assertTrue(busy.mustWait(moment(59)));
        assertFalse(busy.mustWait(moment(60)));
        Saved long1 = Reply.of(429, null, "999999").after(Saved.EMPTY, MOMENT);
        assertFalse(long1.mustWait(moment(3600)));
        // A restart ends it.
        assertFalse(busy.mustWait(new Saved.Moment(0, 5_000_000, 4)));
    }
}

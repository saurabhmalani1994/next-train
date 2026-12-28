package app.traintime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.time.ZonedDateTime;
import java.util.TimeZone;
import org.junit.Test;

public class ClockTest {

    private static long at(String local) {
        return ZonedDateTime.parse(local).toEpochSecond();
    }

    @Test
    public void theStationsTimeWhereverThePhoneIs() {
        TimeZone before = TimeZone.getDefault();
        try {
            for (String zone : new String[] { "Asia/Singapore", "America/New_York", "Pacific/Kiritimati" }) {
                TimeZone.setDefault(TimeZone.getTimeZone(zone));
                assertEquals("5:42 PM", Clock.full(Boards.NOW, Region.NYNJ));
                assertEquals("2:42 PM", Clock.full(Boards.NOW, Region.BAY_AREA));
                assertEquals("6:42 AM", Clock.full(Boards.NOW, Region.SINGAPORE));
            }
        } finally {
            TimeZone.setDefault(before);
        }
    }

    @Test
    public void midnightAndOtherDays() {
        long late = at("2026-12-28T23:58:00-05:00[America/New_York]");
        long night = at("2026-12-29T00:04:00-05:00[America/New_York]");
        long morning = at("2026-12-29T06:30:00-05:00[America/New_York]");
        assertEquals("12:04 AM", Clock.brief(night, late, Region.NYNJ));
        assertEquals("Tue 6:30 AM", Clock.brief(morning, late, Region.NYNJ));
        assertEquals("6:30", Clock.brief(morning, night, Region.NYNJ));
        assertEquals("Mon 11:58 PM", Clock.clear(late, morning, Region.NYNJ));
        // The same letters twelve hours later are another time.
        assertFalse(Clock.isSameHalf(night, night + 86400, Region.NYNJ));
        assertTrue(Clock.isSameHalf(night, morning, Region.NYNJ));
    }

    @Test
    public void theHourThatComesTwice() {
        // The clocks go back at 2:00 AM: 1:30 comes twice, an hour apart.
        long first = at("2026-11-01T01:30:00-04:00[America/New_York]");
        assertEquals("1:30 AM", Clock.full(first, Region.NYNJ));
        assertEquals("1:30 AM", Clock.full(first + 3600, Region.NYNJ));
        assertEquals("3:00 AM", Clock.full(at("2026-03-08T01:59:00-05:00[America/New_York]") + 60, Region.NYNJ));
    }

    @Test
    public void aWrongPhoneClockDoesNotMatter() {
        Saved saved = Boards.saved(Boards.jay());
        // Set two hours ahead by hand after the answer came.
        Saved.Moment wrong = new Saved.Moment((Boards.NOW + 7200) * 1000, Boards.MOMENT.elapsed() + 30_000, 3);
        assertEquals(Boards.NOW + 30, saved.serverNow(wrong));
        // After a restart only the phone's clock is left.
        assertEquals(Boards.NOW + 90, saved.serverNow(new Saved.Moment((Boards.NOW + 90) * 1000, 100, 4)));
    }
}

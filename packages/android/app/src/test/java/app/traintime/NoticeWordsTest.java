package app.traintime;

import static app.traintime.Boards.JAY;
import static app.traintime.Boards.NOW;
import static app.traintime.Boards.board;
import static app.traintime.Boards.jay;
import static app.traintime.Boards.live;
import static app.traintime.Boards.moment;
import static app.traintime.Boards.row;
import static app.traintime.Boards.rowOf;
import static app.traintime.Boards.saved;
import static app.traintime.Boards.scheduled;
import static app.traintime.Boards.time;
import static app.traintime.Boards.timetable;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.List;
import org.junit.Test;

public class NoticeWordsTest {

    private static NoticeWords words(Saved saved, long seconds) {
        return NoticeWords.of(JAY, saved, moment(seconds), NOW + 1800);
    }

    private static final String LIVE = board("ok", row("F", "Jamaica-179 St", "Uptown", live(60), live(480), live(900)), row("R", "Bay Ridge-95 St", "Downtown", live(360), live(840)));

    @Test
    public void bothForms() {
        NoticeWords words = words(saved(jay()), 0);
        assertEquals("as of 5:42 PM", words.header());
        assertEquals("Jay St-MetroTech", words.title());
        assertEquals("Jay St-MetroTech, until 6:12 PM", words.expanded());
        assertEquals(List.of("F Jamaica-179 St: 5:43, 5:50", "R Bay Ridge-95 St: 5:48, 5:56, scheduled"), words.lines());
        assertEquals("Jay St-MetroTech, as of 5:42 PM", words.valuesHeader());
        // The form with values cannot say that the R is scheduled and where it goes.
        assertTrue(words.values().isEmpty());
        NoticeWords live = words(saved(LIVE), 0);
        assertEquals(List.of(new NoticeWords.Value("F Jamaica", NOW + 60, "5:43"), new NoticeWords.Value("R Bay Ridge", NOW + 360, "5:48")), live.values());
    }

    @Test
    public void afterAFailureNothingCountsDown() {
        for (Saved.Problem problem : new Saved.Problem[] { Saved.Problem.NO_CONNECTION, Saved.Problem.NO_NEW_TIMES }) {
            NoticeWords words = words(saved(LIVE).failed(problem, 0, moment(30)), 30);
            String said = problem == Saved.Problem.NO_CONNECTION ? "No connection" : "No new times";
            // The state goes first, and in the closed notification too.
            assertEquals(said + ", Jay St-MetroTech", words.title());
            assertEquals(said + ", Jay St-MetroTech", words.expanded());
            assertEquals(said + ", Jay St-MetroTech, as of 5:42 PM", words.valuesHeader());
            assertEquals(2, words.values().size());
            for (NoticeWords.Value value : words.values()) assertEquals(0, value.zeroAt());
        }
        for (NoticeWords.Value value : words(saved(board("old", row("F", "Jamaica", "", live(60)))), 0).values()) assertEquals(0, value.zeroAt());
    }

    @Test
    public void aCountdownEndsAtZeroAndTheClockTimeAMinuteLater() {
        NoticeWords words = words(saved(LIVE), 60);
        assertEquals(NOW + 480, words.values().get(1).zeroAt());
        assertTrue(words.lines().get(0).startsWith("F Jamaica-179 St: 5:43"));
        assertTrue(words(saved(jay()), 120).lines().get(1).startsWith("F Jamaica-179 St: 5:50"));
    }

    @Test
    public void nothingToShow() {
        assertEquals(List.of("Getting times"), words(Saved.EMPTY, 0).lines());
        assertEquals(List.of("No current times"), words(Saved.EMPTY.failed(Saved.Problem.NO_CONNECTION, 0, moment(0)), 0).lines());
        assertEquals("No connection, Jay St-MetroTech", words(Saved.EMPTY.failed(Saved.Problem.NO_CONNECTION, 0, moment(0)), 0).expanded());
        NoticeWords passed = words(saved(jay()), 1700);
        assertEquals(List.of("No current times"), passed.lines());
        assertTrue(passed.values().isEmpty());
    }

    @Test
    public void delayedAndTimetable() {
        NoticeWords delayed = words(saved(board("ok", row("F", "Jamaica-179 St", "", time(-90, true, "delayed")))), 0);
        assertEquals(List.of("F Jamaica-179 St: delayed"), delayed.lines());
        assertEquals(new NoticeWords.Value("F Jamaica", 0, "Delayed"), delayed.values().get(0));
        assertEquals("timetable", words(saved(timetable(row("F", "Jamaica", "", scheduled(60)))), 0).header());
    }

    @Test
    public void shortLabels() {
        assertEquals("F Jamaica", label("subway", "F", "Jamaica-179 St"));
        assertEquals("A Far Rock", label("subway", "A", "Far Rockaway-Mott Av"));
        assertEquals("33rd", label("path", "HOB-33", "33rd Street"));
        assertEquals("Hoboken", label("path", "HOB-33", "Hoboken"));
        assertEquals("61 Eunos", label("sgbus", "61", "Eunos Interchange"));
    }

    private static String label(String system, String line, String to) {
        List<Answer.Row> rows = Answer.of(board("ok", rowOf(system, line, to, "", live(60)))).rows();
        return NoticeWords.label(rows.get(0), rows);
    }

    @Test
    public void theDayAndThePlaceInTheStation() {
        long late = 5 * 3600 + 18 * 60, early = 11 * 3600 + 28 * 60;
        String json = timetable(row("F", "Jamaica", "", scheduled(late), scheduled(early))).replace("\"line\"", "\"from\":\"Upper Level\",\"line\"");
        assertEquals(List.of("F Jamaica: 11:00, Tue 5:10 AM, scheduled, at Upper Level"), words(saved(json), 0).lines());
    }

    @Test
    public void anExpressIsWrittenAsRidersKnowIt() {
        NoticeWords words = words(saved(board("ok", row("7X", "Flushing-Main St", "", live(60)), row("6X", "Pelham Bay Park", "", live(90)))), 0);
        assertTrue(words.lines().get(0).startsWith("7 express Flushing-Main St: 5:43"));
        assertEquals("7 Flushing", words.values().get(0).label());
        assertEquals("6 Pelham", words.values().get(1).label());
    }

    @Test
    public void labelsThatDoNotTellTrainsApart() {
        String two = board("ok", rowOf("caltrain", "Local", "San Francisco", "North", live(60)), rowOf("caltrain", "Local", "San Jose Diridon", "South", live(90)));
        assertTrue(words(saved(two), 0).values().isEmpty());
        assertEquals(List.of("Local San Francisco: 5:43", "Local San Jose Diridon: 5:43"), words(saved(two), 0).lines());
        String place = LIVE.replace("\"line\":\"F\"", "\"from\":\"Upper Level\",\"line\":\"F\"");
        assertTrue(words(saved(place), 0).values().isEmpty());
        assertEquals("R Bay Ridge", label("subway", "R", "Bay Ridge-95 St"));
        // Alone, "Local San" could be either of two ends.
        assertTrue(words(saved(board("ok", rowOf("caltrain", "Local", "San Francisco", "North", live(60)))), 0).values().isEmpty());
        for (String to : new String[] { "San Jose Diridon", "South Ferry", "New York Penn Station", "Jurong East Int", "St George" }) assertEquals(to, "", label("caltrain", "Limited", to));
        assertEquals("N Ocean", label("muni", "N", "Ocean Beach"));
        assertEquals("World", label("path", "NWK-WTC", "World Trade Center"));
        assertEquals("Red SFO", label("bart", "Red", "SFO Airport"));
        assertEquals("1 St George", label("subway", "1", "St George"));
        // The station has trains to both, though only one of them is shown.
        String both = board("ok", rowOf("bart", "Blue", "Oakland Airport", "", live(60)), rowOf("bart", "Red", "Oakland City Center", "", live(120)), rowOf("bart", "Green", "Richmond", "", live(180)));
        List<Answer.Row> rows = Answer.of(both).rows();
        assertEquals("", NoticeWords.label(rows.get(0), rows));
        assertEquals("Green Richmond", NoticeWords.label(rows.get(2), rows));
    }

    @Test
    public void threeValuesHaveRoomForDigitsOnly() {
        long night = 5 * 3600;
        String[] rows = { row("F", "Jamaica", "", live(night)), row("R", "Bay Ridge", "", live(night + 60)), row("A", "Inwood", "", live(night + 5000)) };
        NoticeWords late = NoticeWords.of(JAY, saved(board("ok", rows).replace("\"dataAt\":" + NOW, "\"dataAt\":" + (NOW + night - 60))), moment(night - 60), NOW);
        assertEquals(List.of("10:42 PM", "10:43 PM"), late.values().stream().map(NoticeWords.Value::text).toList());
        String soon = board("ok", row("F", "Jamaica", "", live(60)), row("R", "Bay Ridge", "", live(90)), row("A", "Inwood", "", live(120)));
        assertEquals(List.of("5:43", "5:43", "5:44"), words(saved(soon), 0).values().stream().map(NoticeWords.Value::text).toList());
    }

    @Test
    public void whatElseIsSaid() {
        assertEquals(List.of("F Jamaica: delayed, then 5:47"), words(saved(board("ok", row("F", "Jamaica", "", time(-90, true, "delayed"), live(300), live(900)))), 0).lines());
        assertEquals(List.of("Trains cancelled"), words(saved(board("ok", row("F", "Jamaica", "", time(90, true, "cancelled")))), 0).lines());
        NoticeWords partly = words(saved(LIVE.replace("\"ok\"", "\"partly\"")), 0);
        assertEquals("Some trains may be missing", partly.lines().get(2));
        assertEquals("some missing, as of 5:42 PM", partly.header());
        assertEquals("Some missing, Jay St-MetroTech, as of 5:42 PM", partly.valuesHeader());
        NoticeWords busy = words(saved(LIVE).failed(Saved.Problem.NO_NEW_TIMES, 600_000, moment(0)), 0);
        assertEquals("Busy. Next refresh at 5:52", busy.lines().get(2));
    }

    @Test
    public void oneOldSystemStopsOnlyItsOwnCountdowns() {
        String f = row("F", "Jamaica", "", live(90)).replace("\"line\"", "\"old\":true,\"line\"");
        NoticeWords words = words(saved(board("old", rowOf("path", "HOB-33", "Hoboken", "", live(60)), f)), 0);
        assertEquals("Some times are old, Jay St-MetroTech", words.title());
        assertEquals(NOW + 60, words.values().get(0).zeroAt());
        assertEquals(0, words.values().get(1).zeroAt());
    }

    @Test
    public void noWarningWhileNewTimesAreAboutToCome() {
        String json = LIVE.replace("\"until\":" + (NOW + 900), "\"until\":" + (NOW + 20));
        assertEquals(2, words(saved(json), 40).lines().size());
        assertEquals("Some trains may be missing", words(saved(json), 61).lines().get(2));
        assertEquals("Some trains may be missing", words(saved(json).failed(Saved.Problem.NO_CONNECTION, 0, moment(30)), 40).lines().get(2));
    }
}

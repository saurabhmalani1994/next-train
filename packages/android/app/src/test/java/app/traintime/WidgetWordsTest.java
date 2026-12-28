package app.traintime;

import static app.traintime.Boards.BUS;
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
import static app.traintime.Boards.widget;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class WidgetWordsTest {

    @Test
    public void theNextTrainEachWay() {
        WidgetWords words = widget(JAY, saved(jay()), 0);
        assertEquals("Jay St-MetroTech", words.name().wide());
        assertEquals("as of 5:42 PM", words.about().wide());
        assertEquals("", words.band());
        assertNull(words.message());
        WidgetWords.Line first = words.trains().get(0);
        assertEquals("Jamaica-179 St", first.to());
        assertEquals("Uptown", first.under());
        assertEquals("5:43", first.time());
        assertEquals("PM", first.half());
        assertEquals("5:50, 5:57", first.laterText(2));
        assertFalse(first.scheduled());
        WidgetWords.Line second = words.trains().get(1);
        assertTrue(second.scheduled());
        assertEquals("5:48", second.time());
        assertTrue(second.spoken(), second.spoken().contains("scheduled"));
    }

    @Test
    public void neverACountOfMinutes() {
        for (long later : new long[] { 0, 60, 400, 800, 1000, 4000 }) {
            String all = widget(JAY, saved(jay()), later).toString();
            assertFalse(all, all.matches(".*\\d ?min.*"));
        }
    }

    @Test
    public void offlineTheTimesAheadStay() {
        Saved offline = saved(jay()).failed(Saved.Problem.NO_CONNECTION, 0, moment(200));
        WidgetWords words = widget(JAY, offline, 200);
        assertEquals("No connection. Trains may have changed.", words.band());
        assertEquals("offline, as of 5:42", words.about().small());
        assertEquals("5:48", words.trains().get(0).time());
        assertEquals("5:50", words.trains().get(1).time());
        WidgetWords none = widget(JAY, offline, 1200);
        assertEquals("These times have passed", none.message().title().wide());
        assertEquals(WidgetWords.Action.REFRESH, none.message().action());
    }

    @Test
    public void refusedOrOldTimesAreCalledSo() {
        assertEquals("No new times. Trains may have changed.", widget(JAY, saved(jay()).failed(Saved.Problem.NO_NEW_TIMES, 0, moment(9)), 9).band());
        assertEquals("No new times. Trains may have changed.", widget(JAY, saved(board("old", row("F", "Jamaica", "", live(60)))), 0).band());
        assertEquals("Some trains may be missing", widget(JAY, saved(board("partly", row("F", "Jamaica", "", live(60)))), 0).band());
        assertEquals("Some buses may be missing", widget(BUS, saved(board("partly", rowOf("sgbus", "61", "Eunos Int", "", live(60)))), 0).band());
    }

    @Test
    public void refreshingKeepsTheTimes() {
        WidgetWords words = WidgetWords.of(JAY, saved(jay()), moment(0), true);
        assertEquals("refreshing", words.about().small());
        assertEquals(2, words.trains().size());
        assertTrue(words.refreshing());
    }

    @Test
    public void whyNothingIsShown() {
        assertEquals("No trains listed", title(JAY, saved(board("ok")), 0));
        assertEquals("No buses listed", title(BUS, saved(board("ok")), 0));
        assertEquals("No times right now", title(JAY, saved(board("partly")), 0));
        assertEquals("These times have passed", title(JAY, saved(board("ok")), 7200));
        assertEquals("No times for this station", title(JAY, saved(board("unsupported")), 0));
        assertEquals("This station is no longer listed", title(JAY, saved(board("unknown")), 0));
        assertEquals("No connection", title(JAY, Saved.EMPTY.failed(Saved.Problem.NO_CONNECTION, 0, moment(0)), 0));
        assertEquals("No times right now", title(JAY, Saved.EMPTY.failed(Saved.Problem.NO_NEW_TIMES, 0, moment(0)), 0));
        assertEquals("Getting times", title(JAY, Saved.EMPTY, 0));
        assertEquals("No station chosen", title(null, Saved.EMPTY, 0));
        assertEquals("No train times for MRT", title(Boards.place("sgrail:EW16", "Outram Park", "singapore"), Saved.EMPTY, 0));
        assertEquals("This timetable has ended", title(JAY, saved(timetable(row("F", "Jamaica", "", scheduled(60))).replace("\"v\":1", "\"v\":1,\"coveredUntil\":" + (NOW + 90))), 200));
    }

    private static String title(Place place, Saved saved, long seconds) {
        return widget(place, saved, seconds).message().title().wide();
    }

    @Test
    public void aTimetableHasNoAge() {
        WidgetWords words = widget(JAY, saved(timetable(row("F", "Jamaica", "", scheduled(3600), scheduled(90_000)))), 0);
        assertEquals("timetable", words.about().wide());
        assertEquals("6:42", words.trains().get(0).time());
        // Tomorrow's train is not mistaken for one of today.
        assertEquals("Tue 6:42 PM", words.trains().get(0).laterText(1));
    }

    @Test
    public void amAndPmWhereTheHalfOfTheDayChanges() {
        long noon = 18 * 3600 + 18 * 60;
        WidgetWords.Line line = widget(JAY, saved(timetable(row("F", "Jamaica", "", scheduled(noon)))), 0).trains().get(0);
        assertEquals("Tue", line.day());
        assertEquals("12:00", line.time());
        assertEquals("PM", line.half());
        assertTrue(line.needsHalf());
    }

    @Test
    public void aBusStopSaysItsNumberAndItsOwnTime() {
        WidgetWords words = widget(BUS, saved(board("ok", rowOf("sgbus", "61", "Eunos Int", "", live(120)))), 0);
        assertEquals("Stop 05012, as of 6:42 AM", words.about().wide());
        assertEquals("05012, as of 6:42", words.about().small());
        assertEquals("6:44", words.trains().get(0).time());
    }

    @Test
    public void aDelayedTrainHasNoTime() {
        WidgetWords.Line line = widget(JAY, saved(board("ok", row("F", "Jamaica", "", time(-90, true, "delayed"), live(600)))), 0).trains().get(0);
        assertEquals("Delayed", line.time());
        assertTrue(line.delayed());
    }

    private static String with(String time, String more) {
        return time.replace("}", "," + more + "}");
    }

    private static WidgetWords.Line first(String json, long seconds) {
        return widget(JAY, saved(json), seconds).trains().get(0);
    }

    @Test
    public void aTrackOrLoadStandsOnlyBesideItsOwnTrain() {
        String two = board("ok", rowOf("njt", "NEC", "Trenton", "", with(live(60), "\"track\":\"9\""), live(600)));
        assertEquals("Track 9", first(two, 0).under());
        assertEquals("", first(two, 300).under());
        String second = board("ok", rowOf("njt", "NEC", "Trenton", "", with(time(60, true, "cancelled"), "\"track\":\"9\""), with(live(600), "\"track\":\"4\"")));
        assertEquals("Track 4", first(second, 0).under());
        assertEquals("Seats", first(board("ok", rowOf("sgbus", "61", "Eunos Int", "", with(live(60), "\"load\":\"seats\""))), 0).under());
        assertEquals("", first(board("ok", rowOf("subway", "F", "Jamaica", "", with(live(60), "\"track\":\"B4\""))), 0).under());
    }

    @Test
    public void whereInALargeStationARowLeaves() {
        String json = board("ok", row("A", "Inwood", "Uptown", live(60))).replace("\"line\"", "\"from\":\"Port Authority\",\"line\"");
        assertEquals("at Port Authority", first(json, 0).from());
        assertTrue(first(json, 0).spoken().contains("to Inwood, at Port Authority, 5:43 PM"));
    }

    @Test
    public void aLateOnlyTrainHasNotPassed() {
        String json = board("ok", row("F", "Jamaica", "Uptown", time(-300, true, "delayed"))).replace(",\"until\":" + (NOW + 900), "");
        assertEquals("Delayed", first(json, 0).time());
        // Rows, but nothing that runs: never "No trains listed".
        WidgetWords.Message none = widget(JAY, saved(json.replace("delayed", "cancelled")), 0).message();
        assertEquals("These times have passed", none.title().wide());
        String cancelled = board("ok", row("F", "Jamaica", "", time(300, true, "cancelled")));
        assertEquals("Trains cancelled", title(JAY, saved(cancelled), 0));
        assertEquals("These times have passed", title(JAY, saved(cancelled), 400));
    }

    @Test
    public void partlyWithoutNamesOfWhatIsMissing() {
        assertEquals("Some trains may be missing", widget(JAY, saved(board("partly", row("F", "Jamaica", "", live(60)))), 0).band());
    }

    @Test
    public void theWeekdayCountsFromNow() {
        // 11 PM and 5:10 AM: near to each other, but the second is far from now.
        long late = 5 * 3600 + 18 * 60, early = 11 * 3600 + 28 * 60;
        WidgetWords.Line line = first(timetable(row("F", "Jamaica", "", scheduled(late), scheduled(early), scheduled(early + 1800))), 0);
        assertEquals("", line.day());
        assertEquals("11:00", line.time());
        assertEquals("Tue 5:10 AM, 5:40", line.laterText(2));
    }

    @Test
    public void whatIsSaidOfATrain() {
        String track = with(live(60), "\"track\":\"4\"");
        assertTrue(first(board("ok", rowOf("njt", "NEC", "Trenton", "", track)), 0).spoken().startsWith("NEC to Trenton, on track 4, 5:43 PM"));
        assertFalse(first(board("ok", row("F", "Jamaica", "", track)), 0).spoken().contains("track"));
        String bus = rowOf("sgbus", "61", "Eunos Int", "", with(live(60), "\"load\":\"standing\""), with(live(600), "\"load\":\"seats\""));
        assertTrue(first(board("ok", bus), 0).spoken().startsWith("Bus 61 to Eunos Int, standing, 5:43 PM"));
        // The direction only where the destination does not tell it.
        assertFalse(first(jay(), 0).spoken().contains("Uptown"));
        assertTrue(first(board("ok", row("S", "Times Sq", "Westbound", live(60)), row("S", "Times Sq", "Eastbound", live(90))), 0).spoken().contains("to Times Sq, Westbound, "));
        assertTrue(first(board("ok", rowOf("bart", "Blue", "Daly City", "Platform 1", live(60))), 0).spoken().contains("Platform 1"));
    }

    @Test
    public void afterTheEndOfWhatWasPromised() {
        String json = board("ok", row("F", "Jamaica", "", live(120)), row("A", "Inwood", "", live(1800))).replace("\"until\":" + (NOW + 900), "\"until\":" + (NOW + 120));
        Saved offline = saved(json).failed(Saved.Problem.NO_CONNECTION, 0, moment(60));
        assertEquals("No connection. Trains may have changed.", widget(JAY, offline, 60).band());
        assertEquals("No connection. Some trains may be missing.", widget(JAY, offline, 1500).band());
        assertEquals("Some trains may be missing", widget(JAY, saved(json), 1500).band());
        assertEquals("some missing, as of 5:42", widget(JAY, saved(json), 1500).about().small());
        assertEquals("These times have passed", title(JAY, offline, 1900));
    }

    @Test
    public void oneOldSystemDoesNotMakeTheOthersOld() {
        String path = rowOf("path", "HOB-33", "Hoboken", "", live(60)), f = row("F", "Jamaica", "", live(90)).replace("\"line\"", "\"old\":true,\"line\"");
        WidgetWords both = widget(JAY, saved(board("old", path, f)), 0);
        assertEquals("Some times are old. Trains may have changed.", both.band());
        assertEquals("as of 5:42 PM", both.about().small());
        assertEquals("No new times. Trains may have changed.", widget(JAY, saved(board("old", f)), 0).band());
        assertEquals("not renewed, as of 5:42", widget(JAY, saved(board("old", f)), 0).about().small());
    }

    @Test
    public void aTapWhileTheServerIsBusyIsAnswered() {
        Saved busy = saved(jay()).failed(Saved.Problem.NO_NEW_TIMES, 600_000, moment(0));
        assertEquals("not renewed, as of 5:42", widget(JAY, busy, 0).about().small());
        WidgetWords tapped = WidgetWords.of(JAY, busy, moment(0), false, true);
        assertEquals("Busy. Next refresh at 5:52", tapped.band());
        assertEquals("busy until 5:52", tapped.about().small());
        assertEquals(2, tapped.trains().size());
        assertEquals("", WidgetWords.of(JAY, busy, moment(601), false, true).message() == null ? "" : "message");
        assertEquals("No new times. Trains may have changed.", WidgetWords.of(JAY, busy, moment(601), false, true).band());
        Saved none = Saved.EMPTY.failed(Saved.Problem.NO_NEW_TIMES, 600_000, moment(0));
        assertEquals("Busy. Next refresh at 5:52", WidgetWords.of(JAY, none, moment(0), false, true).message().text());
    }

    @Test
    public void aNewDayAlwaysSaysItsHalf() {
        long now = NOW + 5 * 3600, night = NOW + 8 * 3600, tuesday = NOW + 12 * 3600;
        assertEquals("1:42 AM", Clock.brief(night, now, Region.NYNJ));
        assertEquals("Tue 5:42 AM", Clock.brief(tuesday, night, now, Region.NYNJ));
        assertEquals("5:42 PM", Clock.brief(tuesday + 12 * 3600, tuesday, now, Region.NYNJ));
    }
}

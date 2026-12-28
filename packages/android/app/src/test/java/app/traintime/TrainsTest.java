package app.traintime;

import static app.traintime.Boards.NOW;
import static app.traintime.Boards.board;
import static app.traintime.Boards.destinations;
import static app.traintime.Boards.live;
import static app.traintime.Boards.row;
import static app.traintime.Boards.rowOf;
import static app.traintime.Boards.scheduled;
import static app.traintime.Boards.time;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.List;
import org.junit.Test;

public class TrainsTest {

    private static List<Trains.Train> ahead(long seconds, String... rows) {
        return Trains.ahead(Answer.of(board("ok", rows)), NOW + seconds);
    }

    @Test
    public void passedTimesAreLeftOut() {
        String subway = row("F", "Jamaica", "", live(60), live(480));
        assertEquals(NOW + 60, ahead(119, subway).get(0).next().at());
        assertEquals(NOW + 480, ahead(120, subway).get(0).next().at());
        assertTrue(ahead(540, subway).isEmpty());
        String path = rowOf("path", "HOB-33", "33rd Street", "", live(60));
        assertEquals(1, ahead(89, path).size());
        assertTrue(ahead(90, path).isEmpty());
        // A countdown ends at zero.
        assertTrue(Trains.ahead(Answer.of(board("ok", path)), NOW + 60, true).isEmpty());
    }

    @Test
    public void cancelledTrainsNeverCountAndDelayedOnesComeLast() {
        String cancelled = row("A", "Inwood", "", time(30, true, "cancelled"), live(700));
        String delayed = row("C", "Euclid Av", "", time(-90, true, "delayed"));
        assertEquals(List.of("Jamaica", "Inwood", "Euclid Av"), destinations(ahead(0, delayed, cancelled, row("F", "Jamaica", "", live(300)))));
        assertEquals(NOW + 700, ahead(0, cancelled).get(0).next().at());
        assertEquals(List.of(), Trains.later(ahead(0, row("A", "Inwood", "", live(9), time(99, true, "delayed"))).get(0), 2));
    }

    @Test
    public void theWidgetShowsTheNextOneEachWay() {
        String up1 = row("F", "Jamaica", "Uptown", live(60));
        String up2 = row("A", "Inwood", "Uptown", live(120));
        String down = row("R", "Bay Ridge", "Downtown", live(600));
        assertEquals(List.of("Jamaica", "Bay Ridge"), destinations(Trains.forWidget(ahead(0, up1, up2, down))));
        assertEquals(List.of("Jamaica", "Inwood"), destinations(Trains.forWidget(ahead(0, up1, up2))));
    }

    @Test
    public void theNoticeShowsThreeDifferentOnes() {
        String[] rows = { row("F", "Jamaica", "", live(60)), row("F", "Jamaica", "Uptown", live(70)), row("A", "Inwood", "", live(80)), row("C", "Euclid Av", "", live(90)), row("R", "Bay Ridge", "", live(95)) };
        assertEquals(List.of("Jamaica", "Inwood", "Euclid Av"), destinations(Trains.forNotice(ahead(0, rows))));
    }

    @Test
    public void laterTimesAreOfOneKind() {
        assertEquals(1, Trains.later(ahead(0, row("F", "Jamaica", "", live(60), live(90), scheduled(400), live(500))).get(0), 2).size());
    }

    @Test
    public void liveTimesOlderThanAnHourAreNotShown() {
        String late = row("F", "Jamaica", "", live(7000));
        assertEquals(1, ahead(3600, late).size());
        assertTrue(ahead(3601, late).isEmpty());
    }

    @Test
    public void equalTimesKeepTheServersOrder() {
        assertEquals(List.of("B", "A"), destinations(ahead(0, row("1", "B", "", live(60)), row("2", "A", "", live(60)))));
    }
}

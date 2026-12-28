package app.traintime;

import static app.traintime.Boards.NOW;
import static app.traintime.Boards.board;
import static app.traintime.Boards.live;
import static app.traintime.Boards.row;
import static app.traintime.Boards.rowOf;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;
import org.junit.Test;

public class AnswerTest {

    /** The example of the server's README, with fields this version does not know. */
    private static final String EXAMPLE =
        "{ \"v\": 1, \"at\": 1798458100, \"status\": \"partly\", \"dataAt\": 1798458075, \"oldAt\": 1798458195, \"until\": 1798459100, \"missing\": [\"7\"], \"more\": true, \"new\": {\"a\":[1.5e3,null]}," +
        "\"rows\": [{ \"system\": \"subway\", \"line\": \"A\", \"color\": \"0062CF\", \"textColor\": \"FFFFFF\", \"to\": \"Inwood-207 St\", \"direction\": \"Uptown\", \"from\": \"Port Authority\"," +
        "\"times\": [{ \"at\": 1798458160, \"live\": true, \"track\": \"9\", \"load\": \"seats\" }, { \"at\": 1798458700, \"live\": false }, { \"at\": 1798459100, \"live\": true, \"state\": \"cancelled\" }] }] }";

    @Test
    public void readsTheServersExample() {
        Answer answer = Answer.of(EXAMPLE);
        assertEquals(1798458100, answer.at());
        assertEquals(1798458075, answer.dataAt());
        assertEquals(Answer.Status.PARTLY, answer.status());
        assertFalse(answer.isTimetable());
        Answer.Row row = answer.rows().get(0);
        assertEquals("A", row.line());
        assertEquals(0x0062CF, row.color());
        assertEquals("Inwood-207 St", row.to());
        assertEquals(3, row.times().size());
        assertFalse(row.times().get(1).live());
        assertTrue(row.times().get(2).cancelled());
        assertEquals("Port Authority", row.from());
        assertEquals("9", row.times().get(0).track());
        assertEquals("seats", row.times().get(0).load());
        assertEquals("", row.times().get(1).track());
    }

    @Test
    public void anythingElseIsRefusedAsAWhole() {
        String good = board("ok", row("F", "Jamaica-179 St", "Uptown", live(60)));
        Answer.of(good);
        for (String bad : new String[] { "", "null", "[]", "<html>", good + "x", good.substring(0, good.length() - 1), good.replace("\"v\":1", "\"v\":2"), good.replace("\"F\"", "\"\""), good.replace("\"F\"", "7"), good.replace("" + (NOW + 60), "" + NOW + "000"), good.replace("" + (NOW + 60), "\"soon\""), good.replace("[{\"at\"", "[7,{\"at\""), "{\"v\":1}" }) {
            assertThrows(bad, IllegalArgumentException.class, () -> Answer.of(bad));
        }
    }

    @Test
    public void aDeepOrLongAnswerDoesNoHarm() {
        assertThrows(IllegalArgumentException.class, () -> Answer.of("{\"v\":".repeat(5000)));
        assertThrows(IllegalArgumentException.class, () -> Answer.of("[".repeat(5000)));
        String[] times = Collections.nCopies(40, live(60)).toArray(new String[0]);
        Answer many = Answer.of(board("ok", Collections.nCopies(40, row("F", "Jamaica", "", times)).toArray(new String[0])));
        assertEquals(12, many.rows().size());
        assertEquals(12, many.rows().get(0).times().size());
    }

    @Test
    public void anUnknownStatusShowsNothing() {
        assertEquals(Answer.Status.UNAVAILABLE, Answer.of(board("later")).status());
        assertEquals(Answer.Status.UNSUPPORTED, Answer.of(board("unsupported")).status());
    }

    @Test
    public void wordsArePlainAndShort() {
        assertEquals("a b c", PlainText.of(" a\n\n b\u0000\t\u202Ec\u200B "));
        assertEquals("<b>x</b>", PlainText.of("<b>x</b>"));
        assertEquals(60, PlainText.of("x".repeat(100_000)).length());
        assertEquals("", PlainText.of(7.0));
        // Not cut in the middle of a letter of two halves.
        String cut = PlainText.of("\uD83D\uDE87".repeat(5), 3);
        assertEquals("\uD83D\uDE87\uD83D\uDE87\u2026", cut);
        String long60 = "y".repeat(90);
        assertEquals(60, Answer.of(board("ok", row("F", long60, long60, live(60)))).rows().get(0).to().length());
    }

    @Test
    public void namesAreWrittenAsInTheApp() {
        assertEquals("6", Answer.of(board("ok", row("6 via 5", "Pelham", "", live(60)))).rows().get(0).line());
        assertEquals("Fisherman\u2019s Wharf", Answer.of(board("ok", rowOf("muni", "F", "Fisherman`s Wharf via Market", "", live(60)))).rows().get(0).to());
    }

    @Test
    public void repliesOfTheServer() {
        assertEquals(Saved.Problem.NONE, Reply.of(200, EXAMPLE, null).problem());
        for (String body : new String[] { "", "<html>", board("unavailable") }) assertEquals(Saved.Problem.NO_NEW_TIMES, Reply.of(200, body, null).problem());
        Reply busy = Reply.of(503, "{\"error\":\"try_again\"}", "30");
        assertEquals(Saved.Problem.NO_NEW_TIMES, busy.problem());
        assertEquals(30_000, busy.waitMs());
        assertEquals(new Reply(null, null, Saved.Problem.NO_NEW_TIMES, 3600_000), Reply.of(503, "{\"error\":\"switched_off\"}", "3600"));
        for (String odd : new String[] { null, "", "-5", "9999999999", "Wed, 21 Oct 2026 07:28:00 GMT" }) assertEquals(0, Reply.of(429, null, odd).waitMs());
    }

    @Test
    public void aLongBodyIsNotReadToItsEnd() throws IOException {
        assertEquals(16 * 1024, Reply.read(new ByteArrayInputStream(new byte[16 * 1024])).length());
        assertThrows(IOException.class, () -> Reply.read(new ByteArrayInputStream(new byte[16 * 1024 + 1])));
    }

    @Test
    public void onlyCodesAndDirectionAreSent() {
        assertEquals("https://t.example/v1/board?stations=subway:A41", Reply.address("https://t.example/", Boards.JAY, ""));
        assertEquals("https://t.example/v1/board?stations=subway:A41&direction=Uptown+%26+The+Bronx", Reply.address("https://t.example", Boards.JAY, "Uptown & The Bronx"));
    }

    @Test
    public void aStationFromOutsideIsChecked() {
        assertEquals(Boards.JAY, Place.of(Json.object(Json.write(Boards.JAY.toMap()))));
        String good = Json.write(Boards.JAY.toMap());
        for (String bad : new String[] { good.replace("[\"subway:A41\"]", "[]"), good.replace("[\"subway:A41\"]", "[\"a:1&x=2\"]"), good.replace("nynj", "moon"), good.replace("Jay St-MetroTech", " "), good.replace("[\"subway:A41\"]", "[" + "\"subway:1\",".repeat(6) + "\"subway:1\"]") }) {
            assertThrows(bad, IllegalArgumentException.class, () -> Place.of(Json.object(bad)));
        }
        assertFalse(Place.isId("subway:127\n"));
        assertFalse(Place.isId(null));
    }
}

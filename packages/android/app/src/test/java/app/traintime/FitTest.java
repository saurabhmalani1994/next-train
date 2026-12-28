package app.traintime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.util.List;
import org.junit.Test;

public class FitTest {

    private static Fit.Ruler ruler(float scale) {
        return new Fit.Ruler() {
            @Override
            public float dp(float sp) {
                return sp * scale;
            }

            @Override
            public float width(String text, float dp, Fit.Weight weight) {
                return text.length() * dp * (weight == Fit.Weight.BOLD ? .55f : .52f);
            }
        };
    }

    private static Fit fit(float width, float height, float scale, Saved saved) {
        WidgetWords words = Boards.widget(Boards.JAY, saved, 0);
        return Fit.of(width, height, words, Look.NEW_YORK, ruler(scale));
    }

    @Test
    public void theTwoSizesOfTheDesign() {
        Saved saved = Boards.saved(Boards.jay());
        Fit wide = fit(338, 182, 1, saved);
        assertTrue(wide.isWide);
        assertEquals(2, wide.trains);
        assertEquals(List.of("Uptown", "Downtown"), wide.under);
        assertEquals(List.of("5:50, 5:57", "5:56"), wide.below);
        Fit small = fit(158, 182, 1, saved);
        assertFalse(small.isWide);
        assertEquals(1, small.trains);
        assertEquals(List.of("then 5:50"), small.under);
    }

    @Test
    public void largeTextLeavesOutBeforeItShrinks() {
        Fit wide = fit(338, 182, 1.5f, Boards.saved(Boards.jay()));
        assertEquals(List.of("", ""), wide.under);
        assertEquals(List.of("", ""), wide.below);
        assertEquals(33, wide.time, .1);
    }

    @Test
    public void theWarningKeepsItsFirstSentence() {
        Saved offline = Boards.saved(Boards.jay()).failed(Saved.Problem.NO_CONNECTION, 0, Boards.MOMENT);
        assertEquals("No connection. Trains may have changed.", fit(338, 182, 1, offline).band);
        // In the narrowest wide size and with the widest letters.
        Fit.Ruler wide = new Fit.Ruler() {
            @Override
            public float dp(float sp) {
                return sp * 2;
            }

            @Override
            public float width(String text, float dp, Fit.Weight weight) {
                return text.length() * dp * .9f;
            }
        };
        assertEquals("No connection.", Fit.of(270, 182, Boards.widget(Boards.JAY, offline, 0), Look.NEW_YORK, wide).band);
    }

    @Test
    public void everySizeHasAnAnswer() {
        Saved[] states = { Boards.saved(Boards.jay()), Boards.saved(Boards.jay()).failed(Saved.Problem.NO_CONNECTION, 0, Boards.MOMENT), Saved.EMPTY, Boards.saved(Boards.board("ok")) };
        for (Saved saved : states) {
            for (float scale : new float[] { .85f, 1, 1.3f, 2 }) {
                for (int width = 40; width < 700; width += 30) {
                    for (int height = 40; height < 500; height += 30) {
                        Fit fit = fit(width, height, scale, saved);
                        assertNotNull(fit);
                        assertTrue(fit.name > 0 && (fit.time > 0 || fit.title > 0));
                    }
                }
            }
        }
    }

    private static WidgetWords message(String json) {
        return Boards.widget(Boards.JAY, Boards.saved(json), 7200);
    }

    @Test
    public void aLowMessageLeavesOutBeforeItShrinks() {
        WidgetWords passed = message(Boards.jay());
        assertEquals("It is long since the last refresh.", Fit.of(344, 182, passed, Look.NEW_YORK, ruler(1)).text);
        for (Look look : new Look[] { Look.NEW_YORK, Look.of("singapore", Boards.BUS) }) {
            Fit low = Fit.of(344, 110, passed, look, ruler(1));
            assertEquals("", low.text);
            assertTrue(low.isAside);
            assertEquals(18, low.name, .1);
            assertEquals(14, low.small, .1);
            // The button beside it does the same as the arrow.
            assertEquals(Fit.Arrow.NONE, low.arrow);
            assertTrue(low.height(passed, look) <= 110);
        }
    }

    @Test
    public void noLettersBelowTwelve() {
        Saved[] states = { Boards.saved(Boards.jay()), Boards.saved(Boards.jay()).failed(Saved.Problem.NO_CONNECTION, 0, Boards.MOMENT), Saved.EMPTY, Boards.saved(Boards.board("ok")) };
        for (Saved saved : states) {
            for (float scale : new float[] { 1, 1.5f, 2 }) {
                for (int width = 110; width < 420; width += 20) {
                    for (int height = 110; height < 300; height += 20) {
                        Fit fit = fit(width, height, scale, saved);
                        String size = width + "x" + height + " at " + scale;
                        assertTrue(size, fit.name >= 12 && fit.small >= 12 && fit.to >= 12 && (fit.title >= 12 || fit.time >= 12));
                        assertTrue(size, fit.aboutText.isEmpty() || fit.about >= 12);
                    }
                }
            }
        }
    }

    @Test
    public void longNamesTakeTwoLinesBeforeTheyAreCut() {
        Place place = Boards.place("path:1", "Far Rockaway-Mott Avenue and Beach Channel", "nynj");
        String train = Boards.row("F", "Coney Island-Stillwell Av", "Brooklyn", Boards.live(300), Boards.live(600));
        Fit wide = Fit.of(276, 182, Boards.widget(place, Boards.saved(Boards.board("ok", train)), 0), Look.NEW_YORK, ruler(1));
        assertEquals(2, wide.nameLines);
        assertFalse(wide.cutsName || wide.cutsTo);
        Fit small = Fit.of(158, 182, Boards.widget(Boards.JAY, Boards.saved(Boards.board("ok", train)), 0), Look.NEW_YORK, ruler(1));
        assertEquals(2, small.toLines);
        assertFalse(small.cutsName || small.cutsTo);
    }

    @Test
    public void theNarrowestKeepsTheDestination() {
        Fit fit = fit(110, 110, 1, Boards.saved(Boards.jay()));
        assertEquals(1, fit.nameLines);
        assertFalse(fit.cutsTo);
        assertEquals(Fit.Arrow.NONE, fit.arrow);
    }

    @Test
    public void largerLettersDoNotTakeTheArrow() {
        for (float scale : new float[] { 1.15f, 1.5f, 2 }) {
            for (int height = 140; height < 220; height += 10) assertTrue(fit(158, height, scale, Boards.saved(Boards.jay())).arrow != Fit.Arrow.NONE);
        }
    }

    @Test
    public void largerTextIsNeverSmaller() {
        String[] trains = { Boards.row("F", "Coney Island-Stillwell Av", "Brooklyn", Boards.live(300), Boards.live(600)), Boards.row("R", "Bay Ridge-95 St", "Queens", Boards.live(400)) };
        for (String name : new String[] { "Jay St-MetroTech", "President St-Medgar Evers College", "Cortlandt St / Park Place / Chambers St" }) {
            WidgetWords words = Boards.widget(Boards.place("subway:1", name, "nynj"), Boards.saved(Boards.board("ok", trains)), 0);
            for (int width = 130; width < 400; width += 15) {
                for (int height = 110; height < 260; height += 15) {
                    Fit normal = Fit.of(width, height, words, Look.NEW_YORK, ruler(1));
                    for (float scale : new float[] { 1.15f, 1.3f, 1.5f, 2 }) {
                        Fit large = Fit.of(width, height, words, Look.NEW_YORK, ruler(scale));
                        String size = name + " " + width + "x" + height + " at " + scale;
                        assertTrue(size, large.name >= normal.name - .01 && large.to >= normal.to - .01 && large.time >= normal.time - .01 && large.small >= normal.small - .01 && large.about >= normal.about - .01);
                        assertTrue(size, normal.cutsName || !large.cutsName);
                        assertTrue(size, normal.cutsTo || !large.cutsTo);
                    }
                }
            }
        }
    }

    @Test
    public void linesEndAfterAHyphenAndNeverBeforeAnAnd() {
        assertEquals("Jay St-\u200BMetroTech", Fit.breakable("Jay St-MetroTech"));
        assertEquals("Cortlandt St / Park Place", Fit.breakable("Cortlandt St / Park Place"));
        assertEquals("Outram Pk Stn/\u200BSGH", Fit.breakable("Outram Pk Stn/SGH"));
        assertEquals("Broadway\u00A0& 46th\u00A0St", Fit.breakable("Broadway & 46th St"));
        // A short word is not left alone on the last line.
        assertEquals("Jamaica-\u200B179\u00A0St", Fit.breakable("Jamaica-179 St"));
        assertEquals("Eunos Int", Fit.breakable("Eunos Int"));
    }

    @Test
    public void whereTheTrainLeavesStays() {
        String json = Boards.board("ok", Boards.row("A", "Inwood-207 St", "Uptown", Boards.live(60), Boards.live(480))).replace("\"line\"", "\"from\":\"Port Authority\",\"line\"");
        for (Saved saved : new Saved[] { Boards.saved(json), Boards.saved(json).failed(Saved.Problem.NO_CONNECTION, 0, Boards.MOMENT) }) {
            for (float scale : new float[] { 1, 1.3f, 2 }) {
                for (int height : new int[] { 110, 140, 182 }) {
                    assertEquals("at Port Authority", fit(158, height, scale, saved).under.get(0));
                    assertTrue(fit(344, height, scale, saved).under.get(0).startsWith("at Port Authority"));
                }
            }
        }
        assertEquals("at Port Authority, Uptown", fit(344, 182, 1, Boards.saved(json)).under.get(0));
        // No room for both: the direction goes, not the end of the place.
        assertEquals("at Port Authority", fit(272, 182, 1, Boards.saved(json)).under.get(0));
    }

    @Test
    public void anotherDayStandsBelowTheTime() {
        Saved saved = Boards.saved(Boards.timetable(Boards.row("F", "Jamaica", "", Boards.scheduled(40_000), Boards.scheduled(42_000))));
        Fit small = fit(158, 182, 1, saved);
        assertEquals("Tue AM", small.under.get(0));
        assertEquals(26, small.time, .1);
        Fit wide = fit(344, 110, 1, saved);
        assertEquals("Tue AM", wide.below.get(0));
        assertEquals(22, wide.time, .1);
    }

    @Test
    public void badgesOfOneWidth() {
        Saved saved = Boards.saved(Boards.board("ok", Boards.rowOf("bart", "Orange", "Richmond", "North", Boards.live(60)), Boards.rowOf("bart", "Red", "Millbrae", "South", Boards.live(90))));
        assertEquals(Badge.width(Boards.widget(Boards.JAY, saved, 0).trains().get(0).badge(), ruler(1)), fit(344, 182, 1, saved).badgeWidth, .01);
    }

    @Test
    public void itMeasuresLittle() {
        int[] asked = { 0 };
        Fit.Ruler counting = new Fit.Ruler() {
            @Override
            public float dp(float sp) {
                return sp * 2;
            }

            @Override
            public float width(String text, float dp, Fit.Weight weight) {
                asked[0]++;
                return ruler(2).width(text, dp, weight);
            }
        };
        WidgetWords busy = WidgetWords.of(Boards.JAY, Boards.saved(Boards.jay()).failed(Saved.Problem.NO_NEW_TIMES, 600_000, Boards.MOMENT), Boards.MOMENT, false, true);
        for (int width : new int[] { 130, 164, 280, 344 }) {
            asked[0] = 0;
            Fit.of(width, 160, busy, Look.NEW_YORK, counting);
            assertTrue(width + ": " + asked[0], asked[0] < 8000);
        }
    }

    @Test
    public void aLowBusStopWithAWarningKeepsItsTimesLarge() {
        String json = Boards.board("ok", Boards.rowOf("sgbus", "61", "Eunos Int", "", Boards.live(60)), Boards.rowOf("sgbus", "124", "HarbourFront Int", "", Boards.live(120)));
        Saved offline = Boards.saved(json).failed(Saved.Problem.NO_CONNECTION, 0, Boards.MOMENT);
        Look bus = Look.of("auto", Boards.BUS);
        assertTrue(bus.busPole());
        WidgetWords words = Boards.widget(Boards.BUS, offline, 0);
        for (int height = 110; height < 150; height += 5) {
            Fit fit = Fit.of(344, height, words, bus, ruler(1));
            assertTrue(height + ": " + fit.time, fit.time >= 20);
            assertTrue(fit.height(words, bus) <= height);
            assertFalse(fit.aboutText.isEmpty());
        }
        assertTrue(Fit.of(344, 182, words, bus, ruler(1)).isPole);
    }

    @Test
    public void aDestinationIsCutRatherThanHidden() {
        String json = Boards.board("ok", Boards.row("F", "Coney Island-Stillwell Av", "", Boards.live(60)));
        Fit fit = fit(130, 110, 1, Boards.saved(json));
        assertTrue(fit.toLines >= 1 && fit.to >= 12);
        assertTrue(fit.height(Boards.widget(Boards.JAY, Boards.saved(json), 0), Look.NEW_YORK) <= 110);
    }

    @Test
    public void theTrackStandsBesideTheDirectionWhereThereIsRoom() {
        String json = Boards.board("ok", Boards.rowOf("caltrain", "Local", "San Francisco", "Northbound", Boards.live(60).replace("}", ",\"track\":\"1\"}")));
        assertEquals(List.of("Track 1, Northbound"), fit(344, 182, 1, Boards.saved(json)).under);
        assertEquals(List.of("Northbound"), fit(275, 182, 1, Boards.saved(json)).under);
    }

    @Test
    public void theAgeLosesItsHalfBeforeAsOf() {
        assertEquals("as of 5:42 PM", fit(158, 182, 1, Boards.saved(Boards.jay())).aboutText);
        assertEquals("as of 5:42", fit(110, 182, 1, Boards.saved(Boards.jay())).aboutText);
    }
}

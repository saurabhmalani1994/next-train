package app.traintime;

import static app.traintime.LocationRules.Step.ASK;
import static app.traintime.LocationRules.Step.ASK_PRECISE;
import static app.traintime.LocationRules.Step.DENIED;
import static app.traintime.LocationRules.Step.READ;
import static app.traintime.LocationRules.first;
import static app.traintime.LocationRules.refusal;
import static app.traintime.LocationRules.settle;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import app.traintime.LocationRules.Refusal;
import org.junit.Test;

public class LocationRulesTest {

    @Test
    public void preciseLocationIsReadWithoutAsking() {
        for (boolean userAsked : new boolean[] { true, false }) {
            assertEquals(READ, first(true, true, false, false, userAsked));
        }
    }

    @Test
    public void approximateLocationIsUsedAndPreciseOfferedOnceOnRefresh() {
        assertEquals(READ, first(true, false, false, false, false));
        assertEquals(ASK_PRECISE, first(true, false, false, false, true));
        assertEquals(READ, first(true, false, false, true, true));
    }

    @Test
    public void openingTheAppDoesNotAskAgainAfterARefusalButRefreshDoes() {
        assertEquals(ASK, first(false, false, false, false, false));
        assertEquals(DENIED, first(false, false, true, false, false));
        assertEquals(ASK, first(false, false, true, false, true));
    }

    @Test
    public void aRefusalIsRememberedAndSettingsAreNotOfferedStraightAfterIt() {
        assertEquals(new Refusal(true, false), refusal(true, 3000, false));
        assertEquals("a quick tap on the first prompt", new Refusal(true, false), refusal(true, 100, false));
        assertEquals("refused for good just now", new Refusal(true, false), refusal(false, 3000, true));
    }

    @Test
    public void anAnswerWithoutAPromptOffersSettings() {
        assertEquals(new Refusal(true, true), refusal(false, 50, true));
        assertEquals("allowed once, then blocked in settings", new Refusal(true, true), refusal(false, 50, false));
    }

    @Test
    public void closingThePromptIsNotARefusal() {
        assertEquals(new Refusal(false, false), refusal(false, 3000, false));
        assertEquals("a quick swipe", new Refusal(false, false), refusal(false, 1000, false));
    }

    @Test
    public void waitsBrieflyForABetterReading() {
        assertTrue(settle(20, 100, true));
        assertFalse(settle(400, 100, true));
        assertTrue(settle(400, 3000, true));
        assertTrue("approximate never improves", settle(2000, 0, false));
    }
}

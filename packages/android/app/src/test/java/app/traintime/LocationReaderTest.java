package app.traintime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import app.traintime.LocationReader.Fix;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Consumer;
import org.junit.Test;

public class LocationReaderTest {

    /** A phone whose providers and clock the test controls. */
    private static final class FakePhone implements LocationReader.Phone {

        final List<String> providers = new ArrayList<>(List.of("gps", "network", "fused"));
        final Map<String, Fix> last = new HashMap<>();
        /** Requests and timers still running. */
        final Map<String, Consumer<Fix>> running = new TreeMap<>();
        final Map<Long, Runnable> timers = new TreeMap<>();
        String forbidden = "";
        long now = 1000;
        boolean on = true;

        public boolean isOn() { return on; }

        public List<String> providers() { return providers; }

        public Fix last(String provider) { return last.get(provider); }

        public Runnable request(String provider, Consumer<Fix> answer) {
            if (provider.equals(forbidden)) return null;
            running.put(provider, answer);
            return () -> running.remove(provider);
        }

        public Runnable after(long ms, Runnable task) {
            long at = now + ms;
            timers.put(at, task);
            return () -> timers.remove(at);
        }

        public long nowMs() { return now; }

        void pass(long ms) {
            now += ms;
            for (long at : new ArrayList<>(timers.keySet())) {
                Runnable task = at <= now ? timers.remove(at) : null;
                if (task != null) task.run();
            }
        }

        void answer(String provider, Fix fix) { running.get(provider).accept(fix); }
    }

    private final FakePhone phone = new FakePhone();
    private final List<String> results = new ArrayList<>();

    private static Fix fix(float accuracy, long ageMs) { return new Fix(40, -74, accuracy, 5, ageMs); }

    private LocationReader start(boolean precise, long maximumAgeMs) {
        LocationReader reader = new LocationReader(phone, precise, (fix, error) -> results.add(fix == null ? error : "" + fix.accuracy()));
        reader.start(maximumAgeMs, 12_000);
        return reader;
    }

    private void assertDone(String result) {
        assertEquals(List.of(result), results);
        assertTrue("providers still running: " + phone.running.keySet(), phone.running.isEmpty());
        assertTrue("timers still running", phone.timers.isEmpty());
    }

    @Test
    public void leavingTheScreenStopsEveryProvider() {
        LocationReader reader = start(true, 0);
        assertEquals(3, phone.running.size());
        reader.stop();
        assertDone("STOPPED");
        reader.stop();
        phone.pass(20_000);
        assertDone("STOPPED");
    }

    @Test
    public void leavingTheScreenGivesNoReadingEvenIfThereIsAPoorOne() {
        phone.last.put("fused", fix(400, 10));
        LocationReader reader = start(true, 30_000);
        phone.answer("network", fix(300, 0));
        phone.on = false;
        reader.stop();
        assertDone("STOPPED");
    }

    @Test
    public void switchingLocationOffDuringAReadingIsReportedAsOff() {
        start(true, 0);
        phone.on = false;
        for (String provider : List.of("gps", "network", "fused")) phone.answer(provider, null);
        assertDone("OFF");
    }

    @Test
    public void aGoodReadingEndsItAtOnce() {
        start(true, 0);
        phone.answer("network", fix(20, 0));
        assertDone("20.0");
    }

    @Test
    public void aPoorReadingWaitsForABetterOneThenIsUsed() {
        start(true, 0);
        phone.answer("network", fix(400, 0));
        assertEquals(List.of(), results);
        phone.answer("fused", fix(900, 0));
        phone.pass(3000);
        assertDone("400.0");
    }

    @Test
    public void anApproximateReadingIsUsedAtOnce() {
        start(false, 0);
        phone.answer("network", fix(2000, 0));
        assertDone("2000.0");
    }

    @Test
    public void noAnswerTimesOut() {
        start(true, 0);
        phone.pass(3000);
        assertEquals(List.of(), results);
        phone.pass(9000);
        assertDone("TIMEOUT");
    }

    @Test
    public void everyProviderFailingEndsEarly() {
        phone.forbidden = "gps";
        start(true, 0);
        phone.answer("network", null);
        phone.answer("fused", null);
        assertDone("UNAVAILABLE");
    }

    @Test
    public void noProvidersIsUnavailable() {
        phone.providers.clear();
        start(true, 0);
        assertDone("UNAVAILABLE");
    }

    @Test
    public void aSavedReadingIsUsedOnlyWhenRecentEnough() {
        phone.last.put("fused", fix(10, 20_000));
        start(true, 0);
        assertEquals("Refresh wants a new one", List.of(), results);
        phone.answer("gps", fix(30, 0));
        assertDone("30.0");
        results.clear();
        start(true, 30_000);
        assertDone("10.0");
    }
}

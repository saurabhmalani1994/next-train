package app.traintime;

import java.util.ArrayList;
import java.util.List;

/** Made-up answers of the times server for the tests, in the format of its README. */
final class Boards {

    /** Monday 28 December 2026, 5:42:00 PM in New York, which is 6:42 AM on Tuesday in Singapore. */
    static final long NOW = 1798497720;
    static final Saved.Moment MOMENT = moment(0);

    private Boards() {}

    /** The phone's clocks some seconds after NOW. */
    static Saved.Moment moment(long seconds) {
        return new Saved.Moment((NOW + seconds) * 1000, 5_000_000 + seconds * 1000, 3);
    }

    static Place place(String id, String name, String region) {
        String system = id.substring(0, id.indexOf(':'));
        return Place.of(Json.object("{\"id\":\"" + id + "\",\"ids\":[\"" + id + "\"],\"name\":\"" + name + "\",\"region\":\"" + region + "\",\"system\":\"" + system + "\"}"));
    }

    static final Place JAY = place("subway:A41", "Jay St-MetroTech", "nynj");
    static final Place BUS = place("sgbus:05012", "Outram Pk Stn/SGH", "singapore");

    static String live(long seconds) {
        return time(seconds, true, "");
    }

    static String scheduled(long seconds) {
        return time(seconds, false, "");
    }

    static String time(long seconds, boolean live, String state) {
        return "{\"at\":" + (NOW + seconds) + ",\"live\":" + live + (state.isEmpty() ? "" : ",\"state\":\"" + state + "\"") + "}";
    }

    static String row(String line, String to, String direction, String... times) {
        return rowOf("subway", line, to, direction, times);
    }

    static String rowOf(String system, String line, String to, String direction, String... times) {
        return "{\"system\":\"" + system + "\",\"line\":\"" + line + "\",\"color\":\"EB6800\",\"textColor\":\"FFFFFF\",\"to\":\"" + to + "\",\"direction\":\"" + direction + "\",\"times\":[" + String.join(",", times) + "]}";
    }

    static String board(String status, String... rows) {
        return "{\"v\":1,\"at\":" + NOW + ",\"status\":\"" + status + "\",\"dataAt\":" + NOW + ",\"oldAt\":" + (NOW + 120) + ",\"until\":" + (NOW + 900) + ",\"rows\":[" + String.join(",", rows) + "]}";
    }

    static String timetable(String... rows) {
        return board("ok", rows).replace(",\"dataAt\":" + NOW, "");
    }

    static String jay() {
        return board("ok", row("F", "Jamaica-179 St", "Uptown", live(60), live(480), live(900)), row("R", "Bay Ridge-95 St", "Downtown", scheduled(360), scheduled(840)));
    }

    static Saved saved(String json) {
        return Saved.EMPTY.with(json, Answer.of(json), MOMENT);
    }

    static WidgetWords widget(Place place, Saved saved, long seconds) {
        return WidgetWords.of(place, saved, moment(seconds), false);
    }

    static List<String> destinations(List<Trains.Train> trains) {
        List<String> names = new ArrayList<>();
        for (Trains.Train train : trains) names.add(train.row().to());
        return names;
    }
}

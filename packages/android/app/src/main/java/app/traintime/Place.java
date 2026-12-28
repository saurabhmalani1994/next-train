package app.traintime;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * A station as the web app hands it over, because the times server sends no names.
 *
 * @param id     the web app's name for it, which opens it there
 * @param ids    the codes the times server is asked for: one to six
 * @param system the one system it belongs to, or "" if several share it
 * @param historic a Muni stop of the F line alone, which has signs of its own
 */
record Place(String id, List<String> ids, String name, Region region, String system, boolean historic) {

    private static final int MAX_IDS = 6;
    private static final String ID = "[a-z]{2,10}:[A-Za-z0-9_-]{1,40}";

    static boolean isId(String id) {
        return id != null && id.matches(ID);
    }

    /** @throws IllegalArgumentException if anything is missing or not as expected */
    static Place of(Map<String, Object> from) {
        List<String> ids = new ArrayList<>();
        for (Object id : Json.list(from.get("ids"))) {
            if (!(id instanceof String text) || !isId(text)) throw new IllegalArgumentException("not a station");
            ids.add(text);
        }
        String name = PlainText.of(from.get("name"));
        if (ids.isEmpty() || ids.size() > MAX_IDS || name.isEmpty() || !(from.get("id") instanceof String id) || !isId(id)) throw new IllegalArgumentException("not a station");
        String system = PlainText.of(from.get("system"), 10);
        return new Place(id, List.copyOf(ids), name, Region.of(from.get("region")), system, Boolean.TRUE.equals(from.get("historic")));
    }

    Map<String, Object> toMap() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("id", id);
        map.put("ids", ids);
        map.put("name", name);
        map.put("region", region.id);
        map.put("system", system);
        map.put("historic", historic);
        return map;
    }

    boolean isBusStop() {
        return system.equals("sgbus");
    }

    /** MRT and LRT stations: their train times are not published. */
    boolean isWithoutTimes() {
        return system.equals("sgrail");
    }

    /** The number on a bus stop's pole. Opposite stops often share a name. */
    String stopCode() {
        return id.substring(id.indexOf(':') + 1);
    }
}

package app.traintime;

import java.time.ZoneId;

/** The areas the app covers. Every time is shown in its station's own time zone, wherever the phone is. */
enum Region {
    NYNJ("nynj", "America/New_York"),
    BAY_AREA("bayarea", "America/Los_Angeles"),
    SINGAPORE("singapore", "Asia/Singapore");

    /** As the web app calls it. */
    final String id;
    final ZoneId zone;

    Region(String id, String zone) {
        this.id = id;
        this.zone = ZoneId.of(zone);
    }

    static Region of(Object id) {
        for (Region region : values()) if (region.id.equals(id)) return region;
        throw new IllegalArgumentException("unknown region");
    }
}

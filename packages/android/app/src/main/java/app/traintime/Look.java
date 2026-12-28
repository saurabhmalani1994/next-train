package app.traintime;

/**
 * The block with the station's name, in the colors of the app's themes: packages/web/src/themes.css.
 *
 * @param ink2    the second line in it
 * @param line    the thin white line of New York's signs
 * @param busPole two bands as on Singapore's bus stops: the stop's code on blue, then its name on a pale one
 */
record Look(int block, int ink, int ink2, boolean line, boolean busPole) {

    static final int BUS_BLUE = 0xFF1F7590;
    static final int BUS_PALE = 0xFFDFE8E3;
    static final int BUS_INK = 0xFF1D1D1D;
    private static final int WHITE = 0xFFFFFFFF;
    private static final int BLACK = 0xFF000000;

    static final Look NEW_YORK = new Look(BLACK, WHITE, 0xFFB4B7BB, true, false);

    /** `theme` is the rider's choice in the app; anything unknown means by the station's area. */
    static Look of(String theme, Place place) {
        String chosen = switch (theme) {
            case "new-york", "bay-area", "singapore" -> theme;
            default -> place == null ? "new-york" : switch (place.region()) {
                case NYNJ -> "new-york";
                case BAY_AREA -> "bay-area";
                case SINGAPORE -> "singapore";
            };
        };
        String system = place == null ? "" : place.system();
        if (chosen.equals("bay-area")) {
            if (!system.equals("muni")) return new Look(0xFF111111, WHITE, 0xFFCFCAC4, false, false);
            return place.historic() ? new Look(0xFFCD8B29, BLACK, BLACK, false, false) : new Look(0xFFAB0232, WHITE, WHITE, false, false);
        }
        if (chosen.equals("singapore")) {
            if (system.equals("sgbus")) return new Look(BUS_BLUE, WHITE, WHITE, false, true);
            return new Look(0xFF004750, WHITE, 0xFFD3E0E2, false, false);
        }
        return NEW_YORK;
    }
}

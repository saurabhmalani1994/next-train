package app.traintime;

import java.util.List;
import java.util.Map;

/**
 * A line's badge as the app draws it: the system decides the shape.
 *
 * @param lines  what is written on it, on one line or two
 * @param spoken how it is read aloud
 */
record Badge(Shape shape, List<String> lines, int color, int textColor, String spoken) {

    enum Shape { CIRCLE, DIAMOND, PILL, TAG, PLATE, BUS }

    /** Route codes that riders know by another name. */
    private static final Map<String, String> SUBWAY = Map.of("GS", "S", "FS", "S", "H", "S", "SI", "SIR");
    private static final int GRAY = 0x4A4D52;
    private static final int WHITE = 0xFFFFFF;

    static String label(Answer.Row row) {
        return row.system().equals("subway") ? SUBWAY.getOrDefault(row.line(), row.line()) : row.line();
    }

    /** As it is written in a sentence: "7 express", for the 7 in a diamond. */
    static String written(Answer.Row row) {
        return isExpress(row) ? plain(row) + " express" : label(row);
    }

    /** Where there is no room for "express". */
    static String plain(Answer.Row row) {
        return isExpress(row) ? label(row).substring(0, 1) : label(row);
    }

    private static boolean isExpress(Answer.Row row) {
        return row.system().equals("subway") && label(row).matches(".X");
    }

    static Badge of(Answer.Row row) {
        String label = label(row);
        int color = row.color() < 0 ? GRAY : row.color();
        int text = row.color() < 0 || row.textColor() < 0 ? WHITE : row.textColor();
        return switch (row.system()) {
            case "subway" -> isExpress(row)
                ? new Badge(Shape.DIAMOND, List.of(plain(row)), color, text, written(row))
                : new Badge(label.length() > 1 ? Shape.PILL : Shape.CIRCLE, List.of(label), color, text, label);
            case "path" -> {
                String[] ends = label.split("-");
                yield new Badge(Shape.PLATE, ends.length == 2 ? List.of(ends) : List.of(label), color, text, label);
            }
            case "muni" -> new Badge(label.length() > 2 ? Shape.PILL : Shape.CIRCLE, List.of(label), color, text, label);
            case "bart" -> new Badge(Shape.PILL, List.of(label), color, text, label.equals("OAK") ? "Oakland Airport train" : label + " Line");
            case "sgbus" -> new Badge(Shape.BUS, List.of(label), color, text, "Bus " + label);
            case "caltrain" -> {
                String[] words = label.split(" ");
                yield new Badge(Shape.TAG, words.length == 2 ? List.of(words) : List.of(label), color, text, label);
            }
            default -> new Badge(Shape.TAG, List.of(label), color, text, label);
        };
    }

    /** The size of the letters in dp. A badge is a sign: it does not grow with the rider's text. */
    float textSize() {
        return switch (shape) {
            case CIRCLE -> lines.get(0).length() > 1 ? 15 : 19;
            case DIAMOND -> 17;
            case BUS -> 17;
            case PILL, TAG, PLATE -> lines.size() > 1 ? 12 : 15;
        };
    }

    boolean isRound() {
        return shape == Shape.CIRCLE || shape == Shape.DIAMOND;
    }

    /** All are Fit.BADGE high. */
    static float width(Badge badge, Fit.Ruler ruler) {
        if (badge.isRound()) return Fit.BADGE;
        float text = 0;
        for (String line : badge.lines) text = Math.max(text, ruler.width(line, badge.textSize(), Fit.Weight.BOLD));
        return Math.min(MAX_WIDTH, Math.max(badge.shape == Shape.BUS ? 48 : 34, text + (badge.shape == Shape.PILL ? 16 : 10)));
    }

    /** For a line's name of a length no operator has used so far. */
    static final float MAX_WIDTH = 72;

    /** Too light to stand on a white board without an edge. */
    boolean isPale() {
        return (0.299 * (color >> 16 & 255) + 0.587 * (color >> 8 & 255) + 0.114 * (color & 255)) > 210;
    }
}

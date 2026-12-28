package app.traintime;

/** Words from outside, made fit to be shown: one line, of limited length, with nothing in it that is not seen. */
final class PlainText {

    static final int MAX = 60;

    private PlainText() {}

    static String of(Object value) {
        return of(value, MAX);
    }

    /** "" for anything that is not text. */
    static String of(Object value, int max) {
        if (!(value instanceof String text)) return "";
        StringBuilder out = new StringBuilder();
        text.codePoints().limit(4L * max).forEach((c) -> {
            int type = Character.getType(c);
            // Format characters can turn the direction of the text around them.
            if (type == Character.FORMAT || type == Character.SURROGATE || type == Character.PRIVATE_USE || type == Character.UNASSIGNED) return;
            boolean space = Character.isWhitespace(c) || Character.isSpaceChar(c) || type == Character.CONTROL;
            if (!space) out.appendCodePoint(c);
            else if (out.length() > 0 && out.charAt(out.length() - 1) != ' ') out.append(' ');
        });
        String plain = out.toString().trim();
        if (plain.codePointCount(0, plain.length()) <= max) return plain;
        return plain.substring(0, plain.offsetByCodePoints(0, max - 1)).trim() + "\u2026";
    }
}

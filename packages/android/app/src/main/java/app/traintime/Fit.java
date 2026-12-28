package app.traintime;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * What of the widget fits into a size, with the rider's text size. Things are left out in a fixed order: the
 * direction and the further times, then the second train; of a message its second sentence, then the place for its
 * button, then the age. Only if that is not enough do the letters get smaller, never below 12 dp, and never smaller
 * than they are at Android's normal text size. A station's name takes a second line, then smaller letters, before it
 * is cut; so does a destination. All lengths are in dp.
 */
final class Fit {

    enum Weight { PLAIN, MEDIUM, BOLD }

    /** Measures text on this phone. `sp` is a text size as the rider's setting then scales it. */
    interface Ruler {
        float dp(float sp);

        /** The width of a text of this size in dp. */
        float width(String text, float dp, Weight weight);
    }

    /** Where the arrow is. LOW: below the train of the small one. NONE: at the smallest sizes, or beside a button that does the same. */
    enum Arrow { TOP, LOW, NONE }

    static final float WIDE_FROM = 270;
    static final float LOW_BELOW = 150;
    /** Android 12 and up let nobody make it narrower than this. */
    static final float NARROW = 130;
    static final float EDGE = 16;
    static final float BADGE = 28;
    static final float GAP = 10;
    static final float CLOCK = 20;
    static final float ARROW = 48;
    /** The picture in a message's button, with its space. */
    static final float SIGN = 32;
    static final float SMALLEST = 12;
    private static final float[] SHRINK = { 1, .92f, .84f, .77f, .7f, .63f, .57f, .5f, .43f };
    /** What to try, in this order: how much is left out, and whether the destination takes one line (0), two (1), or smaller letters (2). */
    private static final int[][] WIDE = { { 0, 0 }, { 1, 0 }, { 0, 1 }, { 1, 1 }, { 0, 2 }, { 1, 2 }, { 2, 0 }, { 2, 1 }, { 2, 2 } };
    private static final int[][] SMALL = { { 0, 0 }, { 0, 1 }, { 1, 0 }, { 1, 1 }, { 2, 0 }, { 2, 1 }, { 3, 0 }, { 3, 1 }, { 0, 2 }, { 1, 2 }, { 2, 2 }, { 3, 2 } };
    private static final int[][] MESSAGE = { { 0, 0 }, { 1, 0 }, { 2, 0 }, { 3, 0 }, { 4, 0 } };
    /** A line of text is this much higher than its size. */
    private static final float LINE = 1.18f;

    /** The layout with rows, rather than the one with a single train. */
    final boolean isWide;
    float name;
    int nameLines = 1;
    /** The age, as far as there is room for it, or "". */
    String aboutText = "";
    float about;
    float time;
    /** 0 where AM or PM is left out. */
    float half;
    float to;
    int toLines = 1;
    float small;
    /** The warning, without its second sentence if that does not fit. */
    String band = "";
    float bandSize;
    int trains;
    /** The same for all, so that the destinations stand below each other. */
    float badgeWidth;
    /** For each train, the line under its destination, or "": in the small one, the last line. */
    final List<String> under = new ArrayList<>();
    int underLines = 1;
    /** For each train of the wide one, the line under its time, or "". */
    final List<String> below = new ArrayList<>();
    float title;
    int titleLines = 1;
    /** A message's second sentence, or "". */
    String text = "";
    int textLines;
    boolean hasButton;
    /** The button stands to the right of the title, and both use the words of the small size. */
    boolean isAside;
    Arrow arrow = Arrow.TOP;
    /** The name of a bus stop in a band of its own. */
    final boolean isPole;
    /** Less space around the lines. */
    final boolean isTight;
    /** Something had to be cut: a name or the age, or a destination or where the train leaves. */
    boolean cutsName;
    boolean cutsTo;
    /** About how much of the destinations can be read, from 0 to 1. */
    private float shownOfTo = 1;

    private final Ruler ruler;
    private final Notes notes;
    /** For a larger text size: how it looks at the normal one. */
    private final Fit normal;

    private Fit(boolean isWide, boolean isTight, boolean isPole, Ruler ruler, Notes notes, Fit normal) {
        this.isWide = isWide;
        this.isTight = isTight;
        this.isPole = isPole;
        this.ruler = ruler;
        this.notes = notes;
        this.normal = normal;
    }

    static Fit of(float width, float height, WidgetWords words, Look look, Ruler ruler) {
        Notes notes = new Notes(ruler);
        if (ruler.dp(1) <= 1) return search(width, height, words, look, ruler, notes, null);
        Fit normal = search(width, height, words, look, new Ruler() {
            @Override
            public float dp(float sp) {
                return sp;
            }

            @Override
            public float width(String text, float dp, Weight weight) {
                return ruler.width(text, dp, weight);
            }
        }, notes, null);
        Fit larger = search(width, height, words, look, ruler, notes, normal);
        return larger == null ? normal : larger;
    }

    /** With `normal`: null if nothing fits that is at least as large. */
    private static Fit search(float width, float height, WidgetWords words, Look look, Ruler ruler, Notes notes, Fit normal) {
        boolean isWide = width >= WIDE_FROM;
        // On a low one, a bus stop's two bands leave the trains no room beside a warning.
        boolean mayJoin = isWide && look.busPole() && height < LOW_BELOW && !words.band().isEmpty();
        Fit withCutTo = null;
        Fit withCutName = null;
        Fit smallest = null;
        for (float shrink : SHRINK) {
            for (int[] way : words.message() != null ? MESSAGE : isWide ? WIDE : SMALL) {
                // Its name on one line, on two, smaller, or cut.
                for (int nameWay = 0; nameWay < (normal == null ? 4 : 3); nameWay++) {
                    for (boolean isTight : height < LOW_BELOW ? new boolean[] { true } : new boolean[] { false, true }) {
                        for (boolean isPole : mayJoin ? new boolean[] { true, false } : new boolean[] { look.busPole() }) {
                            Fit fit = new Fit(isWide, isTight, isPole, ruler, notes, normal);
                            if (!fit.fill(way[0], nameWay, way[1], shrink, width, height, words)) continue;
                            smallest = fit;
                            if (fit.height(words, look) > height) continue;
                            if (!fit.cutsName && !fit.cutsTo) return fit;
                            if (!fit.cutsName && (withCutTo == null || fit.shownOfTo > withCutTo.shownOfTo)) withCutTo = fit;
                            if (withCutName == null && nameWay == 3) withCutName = fit;
                        }
                    }
                }
            }
        }
        if (normal != null) return null;
        // The last one is for sizes that home screens hardly make: cut off below.
        return withCutTo != null ? withCutTo : withCutName != null ? withCutName : smallest;
    }

    /** False if there is no such step for these words. */
    private boolean fill(int step, int nameWay, int toWay, float shrink, float width, float height, WidgetWords words) {
        small = size(14, shrink);
        to = size(isWide ? 16 : 15, shrink);
        boolean hasAbout = true;
        if (words.message() != null) {
            if (!message(step, width, words.message())) return false;
            hasAbout = isWide ? step != 3 : step == 0;
        } else if (!(isWide ? rows(step, toWay, shrink, width, height, words) : one(step, toWay, shrink, width, words))) return false;

        float room = width - EDGE - (arrow == Arrow.TOP ? ARROW : EDGE);
        // A bus stop's name has a band of its own, below the arrow.
        float nameRoom = isPole ? width - 2 * EDGE : room;
        String nameText = isWide ? words.name().wide() : words.name().small();
        float usual = isWide ? 18 : 16;
        float full = size(usual, shrink);
        float least = nameWay == 0 || nameWay == 3 ? Math.min(full * .9f, usual) : nameWay == 1 ? full * .6f : 0;
        nameLines = nameWay == 1 || nameWay == 2 ? 2 : 1;
        name = shrunk(nameText, full, Math.max(least, normal == null ? 0 : normal.name), nameLines, nameRoom, Weight.BOLD);
        cutsName = linesOf(nameText, name, nameRoom, Weight.BOLD) > nameLines;
        // Too narrow for most names: a second line would take the destination's place.
        boolean isNarrow = width < NARROW;
        if (isNarrow && nameLines == 2) return false;
        if (isNarrow && nameWay == 3 && arrow != Arrow.TOP) cutsName = false;
        if (nameLines == 2 && linesOf(nameText, name, nameRoom, Weight.BOLD) == 1) nameLines = 1;

        aboutText = !hasAbout ? "" : isWide ? words.about().wide() : words.about().small();
        float leastAbout = normal == null ? 0 : normal.about;
        about = shrunk(aboutText, small, leastAbout, 1, room, Weight.PLAIN);
        if (ruler.width(aboutText, about, Weight.PLAIN) > room) {
            // First without AM or PM, but not where a day says that it was another half.
            aboutText = aboutText.replaceAll("(as of \\d+:\\d+) [AP]M$", "$1");
            about = shrunk(aboutText, small, leastAbout, 1, room, Weight.PLAIN);
        }
        if (ruler.width(aboutText, about, Weight.PLAIN) > room) {
            aboutText = aboutText.replace("as of ", "");
            about = shrunk(aboutText, small, leastAbout, 1, room, Weight.PLAIN);
        }
        cutsName |= ruler.width(aboutText, about, Weight.PLAIN) > room;
        return true;
    }

    private boolean message(int step, float width, WidgetWords.Message message) {
        boolean isRefresh = message.action() == WidgetWords.Action.REFRESH;
        hasButton = message.action() != WidgetWords.Action.NONE;
        title = to * 1.07f;
        arrow = isWide ? Arrow.TOP : Arrow.NONE;
        float room = width - EDGE - 8;
        if (isWide) {
            if (step == 4 || step >= 2 && !hasButton) return false;
            if (step == 0) {
                text = message.text();
                textLines = text.isEmpty() ? 0 : Math.min(2, linesOf(text, small, room, Weight.PLAIN));
            }
            isAside = step >= 2;
            if (isAside) {
                room -= SIGN + ruler.width(message.button().small(), small * 1.07f, Weight.BOLD) + 12;
                if (isRefresh) arrow = Arrow.NONE;
            }
        } else {
            // The arrow at the top does the same as the button.
            if (step == 2) {
                if (!isRefresh) return false;
                hasButton = false;
                arrow = Arrow.TOP;
            }
            if (step > 2) return false;
        }
        String words = isWide && !isAside ? message.title().wide() : message.title().small();
        titleLines = Math.min(2, linesOf(words, title, room, Weight.BOLD));
        title = shrunk(words, title, title * .5f, titleLines, room, Weight.BOLD);
        return true;
    }

    private boolean rows(int step, int toWay, float shrink, float width, float height, WidgetWords words) {
        boolean hasDetails = step == 0;
        // The band takes the room of the second lines.
        if (hasDetails && (height < LOW_BELOW || !words.band().isEmpty())) return false;
        trains = step == 2 ? Math.min(1, words.trains().size()) : words.trains().size();
        List<WidgetWords.Line> shown = words.trains().subList(0, trains);
        for (WidgetWords.Line line : shown) badgeWidth = Math.max(badgeWidth, Badge.width(line.badge(), ruler));
        time = size(22, shrink);
        half = size(14, shrink);
        float room = width - 2 * EDGE - badgeWidth - 2 * GAP;
        int later = hasDetails ? 2 : 0;
        for (WidgetWords.Line line : shown) {
            // Some of the row is for the destination.
            if (!shrinkTime(line, line.needsHalf(), room * .62f, 22)) return false;
            while (later > 0 && ruler.width(line.laterText(later), small, Weight.PLAIN) > room * .5f) later--;
        }
        float[] left = new float[trains];
        for (int i = 0; i < trains; i++) {
            WidgetWords.Line line = shown.get(i);
            // Another day is part of the time, and never left out.
            below.add(line.day().isEmpty() ? line.laterText(later) : line.dayText());
            left[i] = room - Math.max(timeWidth(line, time, half, line.needsHalf()), ruler.width(below.get(i), small, Weight.PLAIN));
        }
        float full = to;
        for (int i = 0; i < trains; i++) {
            WidgetWords.Line line = shown.get(i);
            destination(line.to(), full, usualTo(), toWay, left[i]);
            String both = !hasDetails ? line.from() : join(line.from(), line.under());
            String all = !hasDetails ? both : join(line.from(), join(line.track(), line.under()));
            // Where the train leaves is part of it. The track and the direction are not worth a second line.
            boolean hasRoom = ruler.width(all, small, Weight.PLAIN) <= left[i];
            under.add(hasRoom ? all : !line.from().isEmpty() && ruler.width(both, small, Weight.PLAIN) > left[i] ? line.from() : both);
        }
        for (int i = 0; i < trains; i++) if (!shown.get(i).from().isEmpty()) place(under.get(i), left[i]);
        band = words.band();
        float whole = width - 2 * EDGE;
        bandSize = shrunk(band, small, normal == null ? 0 : normal.bandSize, 1, whole, Weight.PLAIN);
        if (ruler.width(band, bandSize, Weight.PLAIN) > whole) {
            band = band.substring(0, band.indexOf(". ") + 1);
            bandSize = shrunk(band, small, 0, 1, whole, Weight.PLAIN);
        }
        return true;
    }

    private float usualTo() {
        return isWide ? 16 : 15;
    }

    private boolean one(int step, int toWay, float shrink, float width, WidgetWords words) {
        arrow = step == 0 ? Arrow.LOW : step < 3 ? Arrow.TOP : Arrow.NONE;
        // Larger letters are not worth the way to refresh.
        if (normal != null && arrow == Arrow.NONE && normal.arrow != Arrow.NONE) return false;
        trains = Math.min(1, words.trains().size());
        time = size(26, shrink);
        half = size(14, shrink);
        for (WidgetWords.Line line : words.trains().subList(0, trains)) {
            badgeWidth = Badge.width(line.badge(), ruler);
            float room = width - EDGE - 8 - badgeWidth - 8;
            // Beside the time only where it is not below, and "PM" goes first, unless the train is not in this half of the day.
            if (!line.day().isEmpty() || !line.needsHalf() && timeWidth(line, time, half, true) > room) half = 0;
            if (!shrinkTime(line, half > 0, room, 26)) return false;
            destination(line.to(), to, usualTo(), toWay, width - EDGE - 8);
            float last = width - EDGE - (step == 0 ? ARROW - 12 : 8);
            // The day and the place are part of the train; the time after it is not.
            String needed = join(line.day().isEmpty() ? "" : line.dayText(), line.from());
            String then = line.laterText(1).isEmpty() ? "" : "then " + line.laterText(1);
            boolean hasThen = needed.isEmpty() && step < 2 && ruler.width(then, small, Weight.PLAIN) <= last;
            under.add(hasThen ? then : needed);
            if (!needed.isEmpty()) place(needed, last);
        }
        return true;
    }

    private static String join(String first, String second) {
        return first + (first.isEmpty() || second.isEmpty() ? "" : ", ") + second;
    }

    /** False if a larger text size leaves no room for it. */
    private boolean shrinkTime(WidgetWords.Line line, boolean showHalf, float room, float usual) {
        float least = normal == null ? SMALLEST : usual;
        while (time > least && timeWidth(line, time, half, showHalf) > room) {
            time *= .95f;
            half *= .95f;
        }
        return normal == null || timeWidth(line, time, half, showHalf) <= room;
    }

    /** The size is the same for all rows, so the longest decides. */
    private void destination(String text, float full, float usual, int way, float room) {
        if (way > 0 && linesOf(text, to, room, Weight.MEDIUM) > 1) toLines = 2;
        float least = Math.max(way < 2 ? full * .9f : 0, normal == null ? 0 : Math.min(usual, normal.to));
        to = Math.min(to, shrunk(text, full, least, toLines, room, Weight.MEDIUM));
        if (linesOf(text, to, room, Weight.MEDIUM) <= toLines) return;
        cutsTo = true;
        shownOfTo = Math.min(shownOfTo, Math.min(1, toLines * room / ruler.width(text, to, Weight.MEDIUM)));
    }

    /** Where the train leaves: a second line before it is cut. */
    private void place(String text, float room) {
        int lines = linesOf(text, small, room, Weight.PLAIN);
        underLines = Math.max(underLines, Math.min(2, lines));
        cutsTo |= lines > 2;
    }

    /** With a larger text size, never smaller than at the normal one. */
    private float size(float sp, float shrink) {
        float full = ruler.dp(sp);
        return Math.max(Math.min(full, normal == null ? SMALLEST : sp), full * shrink);
    }

    /** With AM or PM, which is small, and the clock of a scheduled time. */
    private float timeWidth(WidgetWords.Line line, float time, float half, boolean showHalf) {
        float width = ruler.width(line.time(), time, line.scheduled() ? Weight.PLAIN : Weight.BOLD);
        if (showHalf && line.day().isEmpty() && !line.half().isEmpty()) width += ruler.width(" " + line.half(), half, Weight.PLAIN);
        return width + (line.scheduled() ? CLOCK : 0);
    }

    /** Smaller letters, down to `least`, so that the text takes no more than these lines. */
    private float shrunk(String text, float size, float least, int lines, float room, Weight weight) {
        return notes.sizes.computeIfAbsent(new Question(text, size, least, lines, room, weight), (q) -> {
            float smallest = Math.min(size, Math.max(SMALLEST, least));
            float now = size;
            while (now > smallest && linesOf(text, now, room, weight) > lines) now = Math.max(smallest, now * .95f);
            return now;
        });
    }

    /** With the places where a line may end: after a hyphen and a slash too, but not before "&" or a short last word. */
    static String breakable(String text) {
        String tied = text.split(" ").length < 3 && !text.contains("-") ? text : text.replaceAll(" (\\S{1,4})$", "\u00A0$1");
        return tied.replaceAll("(?<=\\S[-/])(?=\\S)", "\u200B").replace(" &", "\u00A0&");
    }

    private int linesOf(String text, float size, float room, Weight weight) {
        return notes.lines.computeIfAbsent(new Question(text, size, 0, 0, room, weight), (q) -> notes.count(text, size, room, weight));
    }

    private record Question(String text, float size, float least, int lines, float room, Weight weight) {}

    /** What was measured for one picture: its many tries ask the same again and again, on the phone's main thread. */
    private static final class Notes {
        final Map<Question, Integer> lines = new HashMap<>();
        final Map<Question, Float> sizes = new HashMap<>();
        private final Map<String, String[]> words = new HashMap<>();
        private final Ruler ruler;

        Notes(Ruler ruler) {
            this.ruler = ruler;
        }

        /** A word that is too long for a line counts as too many. */
        int count(String text, float size, float room, Weight weight) {
            if (ruler.width(text, size, weight) <= room) return 1;
            int lines = 1;
            String line = "";
            for (String word : words.computeIfAbsent(text, (t) -> breakable(t).split("(?<=[ \u200B])"))) {
                word = word.replace("\u200B", "");
                if (ruler.width(word.trim(), size, weight) > room) return Integer.MAX_VALUE;
                if (ruler.width((line + word).trim(), size, weight) > room) {
                    lines++;
                    line = "";
                }
                line += word;
            }
            return lines;
        }
    }

    float padTop(Look look) {
        return isPole ? 0 : look.line() ? (isTight ? 9 : 14) : isTight ? 5 : 10;
    }

    float padBottom() {
        return isTight ? 4 : 8;
    }

    float headHeight(Look look) {
        float lines = nameLines * name * LINE;
        float below = band.isEmpty() ? 0 : bandSize * LINE + 6;
        float least = arrow == Arrow.TOP ? ARROW : 0;
        float age = aboutText.isEmpty() ? 0 : about * LINE;
        if (isPole) return Math.max(least, age == 0 ? 0 : age + 2 * poleAbove()) + lines + 2 * poleAbove() + below;
        return Math.max(padTop(look) + lines + age + padBottom(), least) + below;
    }

    /** Above and below the text in each of a bus stop's two bands. */
    float poleAbove() {
        return isTight ? 3 : 6;
    }

    private static boolean hasAny(List<String> texts) {
        return texts.stream().anyMatch((text) -> !text.isEmpty());
    }

    /** Below the last line of the small one: with the arrow beside it, both stand on one line. */
    float underLast() {
        return arrow == Arrow.LOW ? Math.max(4, (ARROW - underLines * small * LINE) / 2) : 0;
    }

    float height(WidgetWords words, Look look) {
        float head = headHeight(look);
        if (words.message() != null) {
            float said = titleLines * title * LINE + (textLines > 0 ? textLines * small * LINE + 2 : 0);
            if (isAside) return head + 4 + Math.max(said, ARROW);
            // The button is higher than what is seen of it, so a little of it may be missing.
            return head + 4 + said + (hasButton ? ARROW - (isTight && !isWide ? 8 : 0) : 0);
        }
        float between = isTight ? 4 : 8;
        float last = hasAny(under) ? underLines * small * LINE : 0;
        if (isWide) {
            float left = toLines * to * LINE + last;
            float right = time * LINE + (hasAny(below) ? small * LINE : 0);
            return head + trains * (Math.max(BADGE, Math.max(left, right)) + between);
        }
        float body = Math.max(BADGE, time * LINE) + toLines * to * LINE + between;
        return head + body + (arrow == Arrow.LOW ? Math.max(last + underLast(), ARROW - 10) : last);
    }
}

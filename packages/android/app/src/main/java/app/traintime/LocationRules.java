package app.traintime;

/** Decisions about asking for and accepting a location, without Android types so they can be unit tested. */
final class LocationRules {

    enum Step { READ, ASK, ASK_PRECISE, DENIED }

    /** What an unanswered or refused prompt means: `refused` is remembered, `settings` offers to open settings. */
    record Refusal(boolean refused, boolean settings) {}

    /** Good enough to pick a station without waiting for a better reading. */
    static final float GOOD_METERS = 50;
    /** After this long, any reading beats waiting. */
    static final long SETTLE_MS = 3000;
    /** A "no" faster than this came from Android without showing a prompt; nobody taps that fast. */
    static final long NO_PROMPT_MS = 700;

    private LocationRules() {}

    /**
     * What a request for location does first.
     *
     * @param userAsked true when the user tapped for it, false when the app reads by itself
     */
    static Step first(boolean coarse, boolean fine, boolean refusedBefore, boolean askedPrecise, boolean userAsked) {
        if (fine) return Step.READ;
        // Approximate is off by a mile or more. Offer precise once, then respect the choice.
        if (coarse) return userAsked && !askedPrecise ? Step.ASK_PRECISE : Step.READ;
        // Android stops showing the prompt after two refusals, so never spend one on just opening the app.
        return userAsked || !refusedBefore ? Step.ASK : Step.DENIED;
    }

    /**
     * After a prompt that granted nothing. Android does not say why, but it sets "rationale" after a first refusal,
     * and answers at once without a prompt when it is refused for good. Closing the prompt does neither.
     */
    static Refusal refusal(boolean rationale, long tookMs, boolean refusedBefore) {
        boolean noPrompt = !rationale && tookMs < NO_PROMPT_MS;
        return new Refusal(refusedBefore || rationale || noPrompt, noPrompt);
    }

    /** Whether to stop and use the best reading so far. Approximate readings never improve. */
    static boolean settle(float bestMeters, long elapsedMs, boolean precise) {
        return !precise || bestMeters <= GOOD_METERS || elapsedMs >= SETTLE_MS;
    }
}

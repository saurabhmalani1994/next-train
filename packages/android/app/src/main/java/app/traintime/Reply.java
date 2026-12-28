package app.traintime;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * What came back when the times server was asked. Without Android types, so it can be unit tested.
 *
 * @param text   the answer as it came, only without a problem
 * @param waitMs how long the server asks to be left alone
 */
record Reply(String text, Answer answer, Saved.Problem problem, long waitMs) {

    /** The server sends at most 8 KB. */
    static final int MAX_BYTES = 16 * 1024;
    static final Reply NO_CONNECTION = new Reply(null, null, Saved.Problem.NO_CONNECTION, 0);

    static Reply of(int status, String body, String retryAfter) {
        long wait = retryAfter != null && retryAfter.matches("\\d{1,6}") ? Long.parseLong(retryAfter) * 1000 : 0;
        if (status != 200) return new Reply(null, null, Saved.Problem.NO_NEW_TIMES, wait);
        try {
            Answer answer = Answer.of(body);
            // The operator has not answered the server: what the phone has is better.
            if (answer.status() == Answer.Status.UNAVAILABLE) return new Reply(null, null, Saved.Problem.NO_NEW_TIMES, wait);
            return new Reply(body, answer, Saved.Problem.NONE, 0);
        } catch (IllegalArgumentException e) {
            return new Reply(null, null, Saved.Problem.NO_NEW_TIMES, wait);
        }
    }

    Saved after(Saved before, Saved.Moment now) {
        return problem == Saved.Problem.NONE ? before.with(text, answer, now) : before.failed(problem, waitMs, now);
    }

    /** `server` is the address the app was built with. */
    static String address(String server, Place place, String direction) {
        try {
            String address = server.replaceAll("/+$", "") + "/v1/board?stations=" + String.join(",", place.ids());
            return direction.isEmpty() ? address : address + "&direction=" + URLEncoder.encode(direction, "UTF-8");
        } catch (UnsupportedEncodingException e) {
            throw new IllegalStateException(e);
        }
    }

    static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[4096];
        for (int n; (n = in.read(part)) >= 0; ) {
            if (out.size() + n > MAX_BYTES) throw new IOException("too long");
            out.write(part, 0, n);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }
}

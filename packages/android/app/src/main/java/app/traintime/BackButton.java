package app.traintime;

import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;

/** Enabled only while the page can go back, so the system's own back gesture works the rest of the time. */
final class BackButton extends OnBackPressedCallback {

    private final WebView page;

    BackButton(WebView page) {
        super(false);
        this.page = page;
    }

    @Override
    public void handleOnBackPressed() {
        // If the page does not answer, the next press leaves the app.
        setEnabled(false);
        page.evaluateJavascript("window.trainTimeBack && window.trainTimeBack()", null);
    }
}

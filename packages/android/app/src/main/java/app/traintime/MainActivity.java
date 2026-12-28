package app.traintime;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import android.view.View;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** From a widget or the notification. Any app can start this one, so what comes with them is checked. */
    private static final String OPEN_STATION = "app.traintime.OPEN_STATION";
    private static final String CHOOSE_FOR_WIDGET = "app.traintime.CHOOSE_FOR_WIDGET";
    private static final String STATION = "station";

    private BackButton back;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        // Opened again from the list of recent apps, or after a change of text size: that tap is long over.
        boolean isOldTap = savedInstanceState != null || (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (isOldTap) setIntent(new Intent(this, MainActivity.class));
        registerPlugin(ShellPlugin.class);
        registerPlugin(PhonePlugin.class);
        registerPlugin(NoWebViewPlugin.class);
        super.onCreate(savedInstanceState);
        // Null on a device without WebView, where Capacitor shows a message instead.
        if (bridge == null) return;
        SystemBarsLook.paintStrips(getWindow());
        applyTheme();
        // Android's stretch at the end of a page would show on top of the page's own pull to refresh.
        bridge.getWebView().setOverScrollMode(View.OVER_SCROLL_NEVER);
        back = new BackButton(bridge.getWebView());
        getOnBackPressedDispatcher().addCallback(this, back);
        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageStarted(WebView view) {
                    back.setEnabled(false);
                }

                /** Android may kill the page to free memory. Start again instead of crashing. */
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    recreate();
                    return true;
                }
            }
        );
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (bridge != null) applyTheme();
    }

    private void applyTheme() {
        SystemBarsLook.whiteIcons(getWindow());
        // Shown until the page has drawn itself.
        bridge.getWebView().setBackgroundColor(ContextCompat.getColor(this, R.color.app_background));
    }

    /** `number` tells the intents of several widgets apart. Without a place it just opens the app. */
    static PendingIntent open(Context context, int number, Place place) {
        if (place == null) return choose(context, number);
        return start(context, number, new Intent(context, MainActivity.class).setAction(OPEN_STATION).putExtra(STATION, place.id()));
    }

    /** Opens the page where a widget's station is chosen. */
    static PendingIntent choose(Context context, int widget) {
        return start(context, widget, new Intent(context, MainActivity.class).setAction(CHOOSE_FOR_WIDGET).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget));
    }

    private static PendingIntent start(Context context, int number, Intent intent) {
        return PendingIntent.getActivity(context, number, intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** What an intent asks the page to open, or null for nothing in particular. */
    static JSObject wanted(Intent intent) {
        try {
            if (OPEN_STATION.equals(intent.getAction())) {
                String station = intent.getStringExtra(STATION);
                if (Place.isId(station)) return new JSObject().put("station", station);
            }
            if (CHOOSE_FOR_WIDGET.equals(intent.getAction())) return new JSObject().put("widget", intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID));
        } catch (RuntimeException e) {
            // Android reads all extras at once, and throws at one of a class that only the sending app has.
        }
        return null;
    }

    void setPageHandlesBack(boolean handles) {
        back.setEnabled(handles);
    }
}

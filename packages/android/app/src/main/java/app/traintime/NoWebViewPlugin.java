package app.traintime;

import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Takes the place of Capacitor's built-in plugin of this name, which would let page code make the app start from
 * another folder, for good. Later registrations win, and this one has no methods to call.
 */
@CapacitorPlugin(name = "WebView")
public class NoWebViewPlugin extends Plugin {}

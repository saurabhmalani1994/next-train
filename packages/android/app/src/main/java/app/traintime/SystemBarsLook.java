package app.traintime;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.view.View;
import android.view.Window;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.util.Arrays;
import java.util.function.Supplier;

/**
 * Black status and navigation bars with white icons in both themes, like the page's sign and bottom bar. From
 * Android 15 the theme's bar colours are ignored, and an older WebView keeps the page out of those areas.
 */
final class SystemBarsLook {

    private SystemBarsLook() {}

    /** Capacitor sets the icons by theme in a posted task, so this posts too, after it. */
    static void whiteIcons(Window window) {
        View decor = window.getDecorView();
        decor.post(() -> {
            WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, decor);
            bars.setAppearanceLightStatusBars(false);
            bars.setAppearanceLightNavigationBars(false);
        });
    }

    /**
     * Draws the strips over everything. They are measured before each frame, because the bars can change without a
     * new layout, and Capacitor already holds the view's only listener for that.
     */
    static void paintStrips(Window window) {
        View decor = window.getDecorView();
        paintStrips(decor, () -> {
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(decor);
            return insets == null ? null : insets.getInsets(WindowInsetsCompat.Type.systemBars());
        });
    }

    static void paintStrips(View decor, Supplier<Insets> measure) {
        ColorDrawable[] strips = new ColorDrawable[4];
        for (int i = 0; i < strips.length; i++) {
            strips[i] = new ColorDrawable(Color.BLACK);
            decor.getOverlay().add(strips[i]);
        }
        int[] seen = new int[6];
        decor.getViewTreeObserver().addOnPreDrawListener(() -> {
            Insets bars = measure.get();
            if (bars == null) return true;
            int width = decor.getWidth();
            int height = decor.getHeight();
            int[] now = { width, height, bars.left, bars.top, bars.right, bars.bottom };
            if (Arrays.equals(now, seen)) return true;
            System.arraycopy(now, 0, seen, 0, now.length);
            strips[0].setBounds(0, 0, width, bars.top);
            strips[1].setBounds(0, height - bars.bottom, width, height);
            strips[2].setBounds(0, 0, bars.left, height);
            strips[3].setBounds(width - bars.right, 0, width, height);
            // New bounds alone draw nothing.
            decor.invalidate();
            return true;
        });
    }
}

package app.traintime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockConstruction;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import android.graphics.drawable.ColorDrawable;
import android.view.View;
import android.view.ViewOverlay;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.MockedConstruction;
import org.mockito.MockedStatic;

/** What the activity does to the window and the back button, with Android itself mocked. */
public class ScreenTest {

    private final Window window = mock(Window.class);
    private final View decor = mock(View.class);

    public ScreenTest() {
        when(window.getDecorView()).thenReturn(decor);
    }

    @Test
    public void backGoesToThePageOnceAndOnlyWhileThePageWantsIt() {
        WebView page = mock(WebView.class);
        BackButton back = new BackButton(page);
        assertFalse(back.isEnabled());
        back.setEnabled(true);
        back.handleOnBackPressed();
        verify(page).evaluateJavascript(contains("trainTimeBack()"), any());
        assertFalse("a page that hangs must not trap the user", back.isEnabled());
    }

    @Test
    public void barIconsAreWhiteAndSetAfterCapacitorsOwn() {
        WindowInsetsControllerCompat bars = mock(WindowInsetsControllerCompat.class);
        try (MockedStatic<WindowCompat> windows = mockStatic(WindowCompat.class)) {
            windows.when(() -> WindowCompat.getInsetsController(window, decor)).thenReturn(bars);
            SystemBarsLook.whiteIcons(window);
            verify(bars, never()).setAppearanceLightStatusBars(false);
            ArgumentCaptor<Runnable> posted = ArgumentCaptor.forClass(Runnable.class);
            verify(decor).post(posted.capture());
            posted.getValue().run();
            verify(bars).setAppearanceLightStatusBars(false);
            verify(bars).setAppearanceLightNavigationBars(false);
        }
    }

    @Test
    public void stripsFollowTheBarsWithoutTakingCapacitorsListener() {
        ViewTreeObserver observer = mock(ViewTreeObserver.class);
        when(decor.getOverlay()).thenReturn(mock(ViewOverlay.class));
        when(decor.getViewTreeObserver()).thenReturn(observer);
        when(decor.getWidth()).thenReturn(1080);
        when(decor.getHeight()).thenReturn(2400);
        Insets[] bars = new Insets[1];
        try (MockedConstruction<ColorDrawable> drawables = mockConstruction(ColorDrawable.class)) {
            SystemBarsLook.paintStrips(decor, () -> bars[0]);
            ArgumentCaptor<ViewTreeObserver.OnPreDrawListener> frame = ArgumentCaptor.forClass(ViewTreeObserver.OnPreDrawListener.class);
            verify(observer).addOnPreDrawListener(frame.capture());
            List<ColorDrawable> strips = drawables.constructed();
            assertEquals(4, strips.size());
            // Not measured yet, first size, the same again, then a taller status bar without a new layout.
            for (Insets now : Arrays.asList(null, Insets.of(0, 90, 0, 130), Insets.of(0, 90, 0, 130), Insets.of(0, 120, 0, 130))) {
                bars[0] = now;
                assertTrue("never blocks drawing", frame.getValue().onPreDraw());
            }
            verify(strips.get(0), times(1)).setBounds(0, 0, 1080, 90);
            verify(strips.get(0), times(1)).setBounds(0, 0, 1080, 120);
            verify(strips.get(1), times(2)).setBounds(0, 2270, 1080, 2400);
            verify(decor, times(2)).invalidate();
            verify(decor, never()).setOnApplyWindowInsetsListener(any());
        }
    }
}

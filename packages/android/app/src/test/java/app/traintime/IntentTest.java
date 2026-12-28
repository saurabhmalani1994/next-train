package app.traintime;

import static org.junit.Assert.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import android.content.Intent;
import org.junit.Test;

/** Any app can start this one, with whatever it likes. */
public class IntentTest {

    @Test
    public void anExtraThatCannotBeReadOpensTheAppAsUsual() {
        for (String action : new String[] { "app.traintime.OPEN_STATION", "app.traintime.CHOOSE_FOR_WIDGET", null }) {
            Intent intent = mock(Intent.class);
            when(intent.getAction()).thenReturn(action);
            // As BadParcelableException, for an extra of a class that this app does not have.
            when(intent.getStringExtra(any())).thenThrow(new RuntimeException("unknown class"));
            when(intent.getIntExtra(any(), anyInt())).thenThrow(new RuntimeException("unknown class"));
            assertNull(MainActivity.wanted(intent));
        }
    }

    @Test
    public void aStationThatIsNoneIsIgnored() {
        Intent intent = mock(Intent.class);
        when(intent.getAction()).thenReturn("app.traintime.OPEN_STATION");
        when(intent.getStringExtra("station")).thenReturn("<script>");
        assertNull(MainActivity.wanted(intent));
    }
}

package app.traintime;

import android.annotation.TargetApi;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.graphics.drawable.Icon;
import android.os.Build;

/** The notification of a followed station. Its look is Android's own: only the words and buttons are ours. */
final class FollowNotice {

    static final int ID = 1;
    private static final String CHANNEL = "followed";
    /** Notification.EXTRA_REQUEST_PROMOTED_ONGOING, which older phones do not know and ignore. */
    private static final String LIVE_UPDATE = "android.requestPromotedOngoing";

    private FollowNotice() {}

    static Notification of(Context context, Place place, NoticeWords words, Saved.Moment now, long serverNow) {
        makeChannel(context);
        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notice)
            .setContentIntent(MainActivity.open(context, FOLLOWED, place))
            .setDeleteIntent(FollowService.stopIntent(context))
            .addAction(action(context, R.drawable.ic_again, R.string.follow_refresh, FollowService.refreshIntent(context)))
            .addAction(action(context, R.drawable.ic_notice, R.string.follow_stop, FollowService.stopIntent(context)))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setLocalOnly(true)
            .setCategory(Notification.CATEGORY_STATUS)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(hidden(context));
        // Otherwise Android waits up to 10 seconds before it shows this.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) builder.getExtras().putBoolean(LIVE_UPDATE, true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.CINNAMON_BUN && !words.values().isEmpty()) {
            Android17.fill(builder, words, context.getResources().getConfiguration().fontScale, now, serverNow);
        } else {
            builder
                .setSubText(words.header().isEmpty() ? null : words.header())
                .setContentTitle(words.title())
                .setContentText(words.lines().get(0))
                .setStyle(new Notification.BigTextStyle().setBigContentTitle(words.expanded()).bigText(String.join("\n", words.lines())));
        }
        return builder.build();
    }

    /** What the lock screen shows if the rider hides private content there. */
    private static Notification hidden(Context context) {
        return new Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notice)
            .setContentTitle(context.getString(R.string.follow_hidden_title))
            .setContentText(context.getString(R.string.follow_hidden_text))
            .setShowWhen(false)
            .build();
    }

    private static Notification.Action action(Context context, int icon, int title, PendingIntent intent) {
        return new Notification.Action.Builder(Icon.createWithResource(context, icon), context.getString(title), intent).build();
    }

    /** Whether the rider would see it. Asks for nothing. */
    static boolean isAllowed(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return manager.areNotificationsEnabled() && (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
    }

    /** Silent, and never a pop-up, which would need a higher importance. A lower one is hidden on some lock screens. */
    private static void makeChannel(Context context) {
        NotificationChannel channel = new NotificationChannel(CHANNEL, context.getString(R.string.follow_channel), NotificationManager.IMPORTANCE_DEFAULT);
        channel.setSound(null, null);
        channel.enableVibration(false);
        channel.enableLights(false);
        channel.setShowBadge(false);
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    /** Tells this notification's intent to open the app from those of the widgets, whose numbers are positive. */
    private static final int FOLLOWED = -1;

    /** Apart from the rest, so that older phones never look for what they do not have. */
    @TargetApi(Build.VERSION_CODES.CINNAMON_BUN)
    private static final class Android17 {

        static void fill(Notification.Builder builder, NoticeWords words, float fontScale, Saved.Moment now, long serverNow) {
            Notification.MetricStyle style = new Notification.MetricStyle();
            // Large letters leave room for two.
            int most = fontScale >= 1.3f ? 2 : Trains.MAX_IN_NOTICE;
            for (NoticeWords.Value value : words.values().subList(0, Math.min(most, words.values().size()))) {
                // By the time since the phone started, so that a wrong clock on the phone does not matter.
                Notification.Metric.MetricValue shown = value.zeroAt() > 0
                    ? Notification.Metric.TimeDifference.forTimer(now.elapsed() + (value.zeroAt() - serverNow) * 1000, Notification.Metric.TimeDifference.FORMAT_ADAPTIVE)
                    : new Notification.Metric.FixedText(value.text());
                style.addMetric(new Notification.Metric(shown, value.label()));
            }
            builder.setSubText(words.valuesHeader()).setStyle(style);
        }
    }
}

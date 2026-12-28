package app.traintime;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.text.Spannable;
import android.text.SpannableStringBuilder;
import android.text.style.AbsoluteSizeSpan;
import android.text.style.StyleSpan;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Draws WidgetWords, in the size that Fit has worked out. */
final class WidgetPicture {

    private static final int DIP = TypedValue.COMPLEX_UNIT_DIP;

    private final Context context;
    private final int widget;
    private final WidgetWords words;
    private final Look look;
    private final Place place;
    private final Fit.Ruler ruler;

    private WidgetPicture(Context context, int widget, WidgetWords words, Look look, Place place) {
        this.context = context;
        this.widget = widget;
        this.words = words;
        this.look = look;
        this.place = place;
        this.ruler = ruler(context);
    }

    /** One picture for the phone held upright and one for it held sideways, where the cells have other sizes. */
    static RemoteViews of(Context context, int widget, Bundle options, WidgetWords words, Look look, Place place) {
        WidgetPicture picture = new WidgetPicture(context, widget, words, look, place);
        int width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        // Home screens that say nothing: as small as it can be, which fits into any size.
        if (width <= 0 || height <= 0) return picture.draw(130, 110);
        int wide = Math.max(width, options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH));
        int low = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT);
        return new RemoteViews(picture.draw(wide, low > 0 ? Math.min(low, height) : height), picture.draw(width, height));
    }

    static Fit.Ruler ruler(Context context) {
        DisplayMetrics metrics = context.getResources().getDisplayMetrics();
        Configuration configuration = context.getResources().getConfiguration();
        // The phone's setting for bold text makes all letters wider.
        boolean isAllBold = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && configuration.fontWeightAdjustment > 0 && configuration.fontWeightAdjustment != Configuration.FONT_WEIGHT_ADJUSTMENT_UNDEFINED;
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setSubpixelText(true);
        // The same few words are measured in many sizes, and width grows with the size.
        Map<Fit.Weight, Map<String, Float>> known = new EnumMap<>(Fit.Weight.class);
        return new Fit.Ruler() {
            @Override
            public float dp(float sp) {
                return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, metrics) / metrics.density;
            }

            @Override
            public float width(String text, float dp, Fit.Weight weight) {
                float each = known.computeIfAbsent(weight, (w) -> new HashMap<>()).computeIfAbsent(text, (t) -> {
                    paint.setTypeface(weight == Fit.Weight.BOLD || isAllBold ? Typeface.DEFAULT_BOLD : weight == Fit.Weight.MEDIUM ? Typeface.create("sans-serif-medium", Typeface.NORMAL) : Typeface.DEFAULT);
                    paint.setTextSize(100);
                    return paint.measureText(t) / 100;
                });
                // The home screen may round a little differently.
                return each * dp * 1.02f + .5f;
            }
        };
    }

    private RemoteViews draw(float width, float height) {
        Fit fit = Fit.of(width, height, words, look, ruler);
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget);
        views.setOnClickPendingIntent(android.R.id.background, MainActivity.open(context, widget, place));
        head(views, fit);
        body(views, fit);
        return views;
    }

    private String of(WidgetWords.Two two, Fit fit) {
        return fit.isWide ? two.wide() : two.small();
    }

    private void head(RemoteViews views, Fit fit) {
        String name = of(words.name(), fit);
        views.setInt(R.id.head, "setBackgroundColor", look.block());
        show(views, R.id.head_line, look.line());
        int above = px(fit.isPole ? fit.poleAbove() : fit.padTop(look));
        int below = px(fit.isPole ? fit.poleAbove() : fit.padBottom());
        boolean isArrowHere = fit.arrow == Fit.Arrow.TOP;
        views.setViewPadding(R.id.head_text, px(Fit.EDGE), above, px(isArrowHere ? Fit.ARROW : Fit.EDGE), below);

        int nameView = fit.isPole ? R.id.pole_name : R.id.name;
        show(views, R.id.name, !fit.isPole);
        show(views, R.id.pole_name, fit.isPole);
        if (fit.isPole) views.setViewPadding(R.id.pole_name, px(Fit.EDGE), px(fit.poleAbove()), px(Fit.EDGE), px(fit.poleAbove()));
        else views.setTextColor(R.id.name, look.ink());
        text(views, nameView, Fit.breakable(name), fit.name);
        views.setContentDescription(nameView, name);
        views.setInt(nameView, "setMaxLines", fit.nameLines);

        text(views, R.id.about, fit.aboutText, fit.about);
        views.setTextColor(R.id.about, look.ink2());
        text(views, R.id.band, fit.band, fit.bandSize);
        // White on black on every sign, as the app's warnings; New York's sign and its band are one block.
        views.setInt(R.id.band, "setBackgroundColor", 0xFF000000);

        arrow(views, R.id.refresh, isArrowHere);
        views.setInt(R.id.refresh, "setColorFilter", look.ink());
        arrow(views, R.id.refresh_low, fit.arrow == Fit.Arrow.LOW);
    }

    private void arrow(RemoteViews views, int id, boolean isShown) {
        show(views, id, isShown && place != null && !place.isWithoutTimes());
        views.setInt(id, "setImageAlpha", words.refreshing() ? 110 : 255);
        views.setContentDescription(id, context.getString(R.string.widget_refresh_station, words.name().wide()));
        views.setOnClickPendingIntent(id, TimesWidget.refresh(context, widget));
    }

    private void body(RemoteViews views, Fit fit) {
        show(views, R.id.trains, words.message() == null);
        show(views, R.id.message, words.message() != null);
        views.removeAllViews(R.id.trains);
        if (words.message() != null) {
            message(views, fit, words.message());
            return;
        }
        List<WidgetWords.Line> trains = words.trains().subList(0, fit.trains);
        for (int i = 0; i < trains.size(); i++) {
            if (i > 0) views.addView(R.id.trains, new RemoteViews(context.getPackageName(), R.layout.widget_divider));
            views.addView(R.id.trains, train(trains.get(i), fit, fit.under.get(i), fit.isWide ? fit.below.get(i) : ""));
        }
    }

    private void message(RemoteViews views, Fit fit, WidgetWords.Message message) {
        boolean hasLongWords = fit.isWide && !fit.isAside;
        text(views, R.id.message_title, hasLongWords ? message.title().wide() : message.title().small(), fit.title);
        views.setInt(R.id.message_title, "setMaxLines", fit.titleLines);
        text(views, R.id.message_text, fit.text, fit.small);
        views.setInt(R.id.message_text, "setMaxLines", 2);
        String button = hasLongWords ? message.button().wide() : message.button().small();
        button(views, message, button, fit, fit.hasButton && !fit.isAside, R.id.message_button, R.id.message_again, R.id.message_action, R.id.message_next);
        button(views, message, button, fit, fit.isAside, R.id.aside_button, R.id.aside_again, R.id.aside_action, R.id.aside_next);
    }

    private void button(RemoteViews views, WidgetWords.Message message, String said, Fit fit, boolean isShown, int id, int again, int action, int next) {
        show(views, id, isShown);
        if (!isShown) return;
        boolean isRefresh = message.action() == WidgetWords.Action.REFRESH;
        show(views, again, isRefresh);
        show(views, next, !isRefresh);
        views.setInt(again, "setImageAlpha", words.refreshing() ? 110 : 255);
        text(views, action, said, fit.small * 1.07f);
        views.setOnClickPendingIntent(id, isRefresh ? TimesWidget.refresh(context, widget) : MainActivity.choose(context, widget));
    }

    private RemoteViews train(WidgetWords.Line line, Fit fit, String under, String below) {
        RemoteViews views = new RemoteViews(context.getPackageName(), fit.isWide ? R.layout.widget_row : R.layout.widget_one);
        views.setContentDescription(R.id.train, line.spoken());
        if (!fit.isWide) views.setViewPadding(R.id.train, px(Fit.EDGE), px(fit.isTight ? 3 : 8), px(8), 0);
        boolean isBus = line.badge().shape() == Badge.Shape.BUS;
        show(views, R.id.badge, !isBus);
        show(views, R.id.badge_bus, isBus);
        if (isBus) text(views, R.id.badge_bus, line.badge().lines().get(0), line.badge().textSize());
        if (isBus) views.setInt(R.id.badge_bus, "setMinWidth", px(fit.badgeWidth));
        else views.setImageViewBitmap(R.id.badge, badge(line.badge(), fit.badgeWidth));
        show(views, R.id.clock, line.scheduled());

        SpannableStringBuilder time = new SpannableStringBuilder();
        // Of another day it stands below, with the day.
        boolean showHalf = line.day().isEmpty() && (fit.isWide ? line.needsHalf() : fit.half > 0);
        part(time, line.time(), fit.time, !line.scheduled());
        if (showHalf && !line.half().isEmpty()) part(time, " " + line.half(), fit.half, false);
        views.setTextViewText(R.id.time, time);
        text(views, R.id.to, Fit.breakable(line.to()), fit.to);
        views.setInt(R.id.to, "setMaxLines", fit.toLines);
        text(views, R.id.under, Fit.breakable(under), fit.small);
        views.setInt(R.id.under, "setMaxLines", fit.underLines);
        if (fit.isWide) {
            text(views, R.id.below, below, fit.small);
        } else {
            boolean isBesideArrow = fit.arrow == Fit.Arrow.LOW;
            show(views, R.id.rest, isBesideArrow);
            views.setViewPadding(R.id.under, 0, 0, isBesideArrow ? px(Fit.ARROW - 8 - 12) : 0, px(fit.underLast()));
        }
        return views;
    }

    private static void part(SpannableStringBuilder text, String part, float dp, boolean bold) {
        int start = text.length();
        text.append(part);
        text.setSpan(new AbsoluteSizeSpan(Math.round(dp), true), start, text.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
        if (bold) text.setSpan(new StyleSpan(Typeface.BOLD), start, text.length(), Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
    }

    /** Plain text always: nothing in it is read as markup. Without any, the view takes no room. */
    private static void text(RemoteViews views, int id, String text, float dp) {
        show(views, id, !text.isEmpty());
        views.setTextViewText(id, text);
        views.setTextViewTextSize(id, DIP, dp);
    }

    private static void show(RemoteViews views, int id, boolean isShown) {
        views.setViewVisibility(id, isShown ? View.VISIBLE : View.GONE);
    }

    private int px(float dp) {
        return Math.round(dp * context.getResources().getDisplayMetrics().density);
    }

    /** Widgets cannot draw shapes, so a badge is a picture. */
    private Bitmap badge(Badge badge, float room) {
        float density = context.getResources().getDisplayMetrics().density;
        float height = Fit.BADGE;
        // Circles and diamonds keep their shape, in the middle of the room.
        float width = badge.isRound() ? Fit.BADGE : room;
        Bitmap bitmap = Bitmap.createBitmap(Math.round(room * density), Math.round(height * density), Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        canvas.scale(bitmap.getWidth() / room, bitmap.getHeight() / height);
        canvas.translate((room - width) / 2, 0);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(0xFF000000 | badge.color());
        RectF box = new RectF(0, 0, width, height);
        float round = badge.shape() == Badge.Shape.TAG || badge.shape() == Badge.Shape.PLATE ? 0 : height / 2;
        if (badge.shape() == Badge.Shape.DIAMOND) {
            Path path = new Path();
            path.moveTo(width / 2, 0);
            path.lineTo(width, height / 2);
            path.lineTo(width / 2, height);
            path.lineTo(0, height / 2);
            path.close();
            canvas.drawPath(path, paint);
        } else {
            canvas.drawRoundRect(box, round, round, paint);
            if (badge.isPale()) {
                box.inset(.75f, .75f);
                paint.setStyle(Paint.Style.STROKE);
                paint.setStrokeWidth(1.5f);
                paint.setColor(0xFF4A4D52);
                canvas.drawRoundRect(box, round, round, paint);
                paint.setStyle(Paint.Style.FILL);
            }
        }
        paint.setColor(0xFF000000 | badge.textColor());
        paint.setTypeface(Typeface.DEFAULT_BOLD);
        paint.setTextAlign(Paint.Align.CENTER);
        List<String> lines = badge.lines();
        float size = badge.textSize();
        paint.setTextSize(size);
        float widest = 0;
        for (String line : lines) widest = Math.max(widest, paint.measureText(line));
        // Only for a name so long that the badge has reached its limit.
        if (widest > width - 6 && round == 0 || widest > width - 4) paint.setTextSize(size * (width - 6) / widest);
        for (int i = 0; i < lines.size(); i++) {
            float middle = height / 2 + (i - (lines.size() - 1) / 2f) * size * .98f;
            canvas.drawText(lines.get(i), width / 2, middle + paint.getTextSize() * .355f, paint);
        }
        return bitmap;
    }
}

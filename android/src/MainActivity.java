package app.khaata.personal;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ClipDrawable;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.*;
import android.text.InputType;
import android.util.TypedValue;
import android.view.*;
import android.view.animation.Interpolator;
import android.view.animation.PathInterpolator;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.URL;
import java.time.LocalDate;
import java.util.Collections;
import javax.net.ssl.HttpsURLConnection;

public final class MainActivity extends Activity implements AlertStore.Host {
    static final String ORIGIN = "https://rephrase-delighted-overall.ngrok-free.dev";
    private static final int OPEN = 1, SAVE = 2, CONFIRM = 3, SMS_PERMISSION = 4;

    private static final int COL_FOREST_TOP = 0xFF174531;
    private static final int COL_FOREST = 0xFF133A29;
    private static final int COL_FOREST_DEEP = 0xFF0C271B;
    private static final int COL_CREAM = 0xFFFAF4E4;
    private static final int COL_PAPER = 0xFFFFFDF7;
    private static final int COL_SAND = 0xFFF0E6CE;
    private static final int COL_INK = 0xFF141714;
    private static final int COL_MUTED = 0xFF5B564C;
    private static final int COL_CREAM_MUTED = 0xFFB7CABF;
    private static final int COL_MARIGOLD = 0xFFF9CE3E;
    private static final int COL_PISTACHIO = 0xFF9CE348;
    private static final int COL_VERMILION = 0xFFE54830;
    private static final int COL_VERMILION_SOFT = 0xFFFDE9E4;
    private static final int COL_VERMILION_DEEP = 0xFFBF301B;

    private static final Interpolator EASE_OUT = new PathInterpolator(0.22f, 1f, 0.36f, 1f);

    private WebView web;
    private ExpenseStore expenses;
    private AlertStore alerts;
    private FrameLayout failure;
    private ProgressBar progress;
    private ValueCallback<Uri[]> selection;

    private DeviceVault vault;
    private ScrollView gate;
    private LinearLayout gateCard, secretWrap, loadingRow;
    private LinearLayout secretInputBox;
    private TextView gateTitle, gateSubtitle, errorBanner, loadingText;
    private EditText secret;
    private Button toggleSecret, unlock, reset;
    private boolean secretVisible;
    private String pending;
    private boolean prompting, active, unlocked, hasSession;
    private int generation;
    private long pickerOpenedAt;
    private CancellationSignal signal;

    private static boolean trusted(Uri uri) {
        return "https".equals(uri.getScheme()) && ORIGIN.equals("https://" + uri.getEncodedAuthority());
    }

    private int dp(float value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private GradientDrawable forestBackdrop() {
        GradientDrawable bg = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[]{COL_FOREST_TOP, COL_FOREST, COL_FOREST_DEEP});
        bg.setGradientType(GradientDrawable.LINEAR_GRADIENT);
        return bg;
    }

    private GradientDrawable roundRect(int fill, float radiusDp, int strokeColor, float strokeDp) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(radiusDp));
        if (strokeDp > 0f) d.setStroke(Math.max(1, dp(strokeDp)), strokeColor);
        return d;
    }

    private Drawable rippleSurface(int fill, int rippleColor, float radiusDp, int strokeColor, float strokeDp) {
        GradientDrawable content = roundRect(fill, radiusDp, strokeColor, strokeDp);
        GradientDrawable mask = roundRect(Color.WHITE, radiusDp, 0, 0f);
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), content, mask);
    }

    private void attachPressMotion(View view) {
        view.setOnTouchListener((v, ev) -> {
            if (!v.isEnabled()) return false;
            int action = ev.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                v.animate().cancel();
                v.animate().scaleX(0.975f).scaleY(0.975f).setDuration(80).setInterpolator(EASE_OUT).start();
            } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                v.animate().cancel();
                v.animate().scaleX(1f).scaleY(1f).setDuration(140).setInterpolator(EASE_OUT).start();
            }
            return false;
        });
    }

    private LinearLayout buildBrandHeader() {
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.VERTICAL);
        header.setGravity(Gravity.CENTER_HORIZONTAL);

        FrameLayout emblemBox = new FrameLayout(this);
        emblemBox.setBackground(roundRect(COL_FOREST_DEEP, 18f, 0x30FAF4E4, 1f));
        emblemBox.setElevation(dp(8));
        ImageView icon = new ImageView(this);
        int bookId = getResources().getIdentifier("book", "drawable", getPackageName());
        if (bookId != 0) icon.setImageResource(bookId);
        icon.setScaleType(ImageView.ScaleType.FIT_CENTER);
        FrameLayout.LayoutParams iconLp = new FrameLayout.LayoutParams(dp(58), dp(58), Gravity.CENTER);
        emblemBox.addView(icon, iconLp);
        header.addView(emblemBox, new LinearLayout.LayoutParams(dp(74), dp(74)));

        TextView brandTitle = new TextView(this);
        brandTitle.setText("KHAATA");
        brandTitle.setTextColor(COL_CREAM);
        brandTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f);
        brandTitle.setTypeface(Typeface.create("sans-serif-condensed", Typeface.BOLD));
        brandTitle.setLetterSpacing(0.12f);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(-2, -2);
        titleLp.topMargin = dp(14);
        header.addView(brandTitle, titleLp);

        LinearLayout pill = new LinearLayout(this);
        pill.setOrientation(LinearLayout.HORIZONTAL);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setBackground(roundRect(0x8C0C271B, 999f, 0x33FAF4E4, 1f));
        pill.setPadding(dp(12), dp(5), dp(12), dp(5));

        View dot = new View(this);
        dot.setBackground(roundRect(COL_PISTACHIO, 999f, 0, 0f));
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(7), dp(7));
        dotLp.rightMargin = dp(7);
        pill.addView(dot, dotLp);

        TextView badge = new TextView(this);
        badge.setText("PRIVATE LEDGER");
        badge.setTextColor(COL_CREAM_MUTED);
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        badge.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        badge.setLetterSpacing(0.08f);
        pill.addView(badge);

        LinearLayout.LayoutParams pillLp = new LinearLayout.LayoutParams(-2, -2);
        pillLp.topMargin = dp(6);
        header.addView(pill, pillLp);
        return header;
    }

    private Button buildPrimaryButton(String label) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(COL_INK);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        b.setLetterSpacing(0.01f);
        b.setBackground(rippleSurface(COL_MARIGOLD, 0x30141714, 10f, COL_INK, 1.5f));
        b.setStateListAnimator(null);
        b.setElevation(dp(2));
        b.setPadding(dp(18), dp(12), dp(18), dp(12));
        b.setMinimumHeight(dp(50));
        attachPressMotion(b);
        return b;
    }

    private void styleProgressBar() {
        GradientDrawable track = new GradientDrawable();
        track.setColor(0x00000000);
        GradientDrawable fill = new GradientDrawable();
        fill.setColor(COL_MARIGOLD);
        ClipDrawable clip = new ClipDrawable(fill, Gravity.START, ClipDrawable.HORIZONTAL);
        LayerDrawable layers = new LayerDrawable(new Drawable[]{track, clip});
        layers.setId(0, android.R.id.background);
        layers.setId(1, android.R.id.progress);
        progress.setProgressDrawable(layers);
    }

    private void buildFailureView(FrameLayout root) {
        failure = new FrameLayout(this);
        failure.setBackground(forestBackdrop());
        failure.setVisibility(View.GONE);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.setPadding(dp(24), dp(24), dp(24), dp(24));

        col.addView(buildBrandHeader());

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundRect(COL_CREAM, 16f, COL_INK, 1.5f));
        card.setElevation(dp(10));
        card.setPadding(dp(24), dp(24), dp(24), dp(24));

        TextView h = new TextView(this);
        h.setText("Can’t reach Khaata");
        h.setTextColor(COL_INK);
        h.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f);
        h.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        card.addView(h);

        TextView msg = new TextView(this);
        msg.setText("Check your internet connection and tap below to reconnect to your ledger.");
        msg.setTextColor(COL_MUTED);
        msg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        msg.setLineSpacing(dp(3), 1f);
        LinearLayout.LayoutParams msgLp = new LinearLayout.LayoutParams(-1, -2);
        msgLp.topMargin = dp(8);
        msgLp.bottomMargin = dp(20);
        card.addView(msg, msgLp);

        Button retry = buildPrimaryButton("Try again");
        retry.setOnClickListener(v -> open());
        card.addView(retry, new LinearLayout.LayoutParams(-1, dp(50)));

        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(
            Math.min(getResources().getDisplayMetrics().widthPixels - dp(40), dp(390)), -2);
        cardLp.topMargin = dp(26);
        col.addView(card, cardLp);

        failure.addView(col, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));
        root.addView(failure, new FrameLayout.LayoutParams(-1, -1));
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(COL_FOREST);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets pad = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(pad.left, pad.top, pad.right, pad.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        web = new WebView(this);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setBackgroundColor(COL_CREAM);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        styleProgressBar();
        progress.setVisibility(View.GONE);
        root.addView(progress, new FrameLayout.LayoutParams(-1, Math.max(2, dp(2.5f)), Gravity.TOP));

        buildFailureView(root);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ctrl = getWindow().getInsetsController();
            if (ctrl != null) {
                ctrl.setSystemBarsAppearance(0,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Identify every subresource request to the ngrok development domain.
        s.setUserAgentString("KhaataAndroid/1.9");
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        expenses = new ExpenseStore(this, this::notifySyncUpdated);
        alerts = new AlertStore(this, this);
        web.addJavascriptInterface(expenses, "KhaataExpenses");
        web.addJavascriptInterface(alerts, "KhaataAlerts");
        web.setWebViewClient(new WebViewClient() {
            // Only packaged pages and scripts ever own the native queue bridge.
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri uri = req.getUrl();
                String path = uri.getPath();
                if (trusted(uri) && path != null) {
                    if (!req.isForMainFrame() && path.startsWith("/api/")) return null;
                    String file = path.isEmpty() || path.equals("/") ? "index.html" : path.substring(1);
                    if ("public/schedule.js".equals(file)) file = "schedule.js";
                    if (java.util.Arrays.asList("lib/budget.js", "lib/domain.js", "index.html", "styles.css", "app.js", "schedule.js", "favicon.svg", "hills.svg").contains(file)) {
                        String mime = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".svg") ? "image/svg+xml" : "text/html";
                        try {
                            return new WebResourceResponse(mime, "UTF-8", 200, "OK", Collections.singletonMap("Content-Security-Policy",
                                "default-src 'none'; script-src " + ORIGIN + "/app.js " + ORIGIN + "/schedule.js " + ORIGIN + "/public/schedule.js " + ORIGIN + "/lib/domain.js " + ORIGIN + "/lib/budget.js; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'"), getAssets().open(file));
                        } catch (IOException ignored) {}
                    }
                }
                if (!req.isForMainFrame() && "https".equals(uri.getScheme()) &&
                    ("fonts.googleapis.com".equals(uri.getHost()) || "fonts.gstatic.com".equals(uri.getHost()))) return null;
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!req.isForMainFrame() || !trusted(u)) return true;
                if ("/__device/logout".equals(u.getPath())) { forget(); return true; }
                if ("/__device/expired".equals(u.getPath())) {
                    hasSession = false;
                    if (unlocked) { showGate(null); beginUnlock(); }
                    return true;
                }
                if (!unlocked) return true;
                if ("/api/export".equals(u.getPath())) {
                    choose(SAVE, "application/json");
                    return true;
                }
                return !"/".equals(u.getPath());
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) offline();
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) offline();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView v, int percent) {
                progress.setProgress(percent);
                boolean show = percent < 100 && failure.getVisibility() != View.VISIBLE && unlocked;
                if (show) {
                    progress.animate().cancel();
                    progress.setAlpha(1f);
                    progress.setVisibility(View.VISIBLE);
                } else if (progress.getVisibility() == View.VISIBLE) {
                    progress.animate().alpha(0f).setDuration(150).setInterpolator(EASE_OUT)
                        .withEndAction(() -> progress.setVisibility(View.GONE)).start();
                }
            }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (selection != null) selection.onReceiveValue(null);
                selection = callback;
                String mime = "application/json";
                if (params != null && params.getAcceptTypes() != null) {
                    for (String accept : params.getAcceptTypes()) {
                        if (accept != null && accept.toLowerCase(java.util.Locale.ROOT).contains("pdf")) {
                            mime = "application/pdf";
                            break;
                        }
                    }
                }
                choose(OPEN, mime);
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        setupGate(root);
        captureSharedPdf(getIntent());
    }

    private void setupGate(FrameLayout root) {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        vault = new DeviceVault(this);

        gate = new ScrollView(this);
        gate.setFillViewport(true);
        gate.setOverScrollMode(View.OVER_SCROLL_NEVER);
        gate.setBackground(forestBackdrop());

        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setGravity(Gravity.CENTER);
        container.setPadding(dp(20), dp(32), dp(20), dp(28));

        container.addView(buildBrandHeader());

        // Main editorial card
        gateCard = new LinearLayout(this);
        gateCard.setOrientation(LinearLayout.VERTICAL);
        gateCard.setBackground(roundRect(COL_CREAM, 16f, COL_INK, 1.5f));
        gateCard.setElevation(dp(12));
        gateCard.setPadding(dp(22), dp(24), dp(22), dp(22));

        gateTitle = new TextView(this);
        gateTitle.setTextColor(COL_INK);
        gateTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21f);
        gateTitle.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        gateTitle.setLetterSpacing(-0.01f);
        gateCard.addView(gateTitle);

        gateSubtitle = new TextView(this);
        gateSubtitle.setTextColor(COL_MUTED);
        gateSubtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        gateSubtitle.setLineSpacing(dp(3), 1f);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(-1, -2);
        subLp.topMargin = dp(6);
        gateCard.addView(gateSubtitle, subLp);

        // Inline error callout
        errorBanner = new TextView(this);
        errorBanner.setTextColor(COL_VERMILION_DEEP);
        errorBanner.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        errorBanner.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        errorBanner.setLineSpacing(dp(2), 1f);
        errorBanner.setBackground(roundRect(COL_VERMILION_SOFT, 9f, COL_VERMILION, 1f));
        errorBanner.setPadding(dp(13), dp(10), dp(13), dp(10));
        errorBanner.setVisibility(View.GONE);
        LinearLayout.LayoutParams errLp = new LinearLayout.LayoutParams(-1, -2);
        errLp.topMargin = dp(14);
        gateCard.addView(errorBanner, errLp);

        // Private sign-in key input section
        secretWrap = new LinearLayout(this);
        secretWrap.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams swLp = new LinearLayout.LayoutParams(-1, -2);
        swLp.topMargin = dp(18);

        TextView keyLabel = new TextView(this);
        keyLabel.setText("PRIVATE SIGN-IN KEY");
        keyLabel.setTextColor(COL_MUTED);
        keyLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
        keyLabel.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        keyLabel.setLetterSpacing(0.08f);
        secretWrap.addView(keyLabel);

        secretInputBox = new LinearLayout(this);
        secretInputBox.setOrientation(LinearLayout.HORIZONTAL);
        secretInputBox.setGravity(Gravity.CENTER_VERTICAL);
        secretInputBox.setBackground(roundRect(COL_PAPER, 10f, 0x45141714, 1.5f));
        secretInputBox.setPadding(dp(14), dp(4), dp(8), dp(4));
        LinearLayout.LayoutParams boxLp = new LinearLayout.LayoutParams(-1, dp(52));
        boxLp.topMargin = dp(7);

        secret = new EditText(this);
        secret.setHint("Paste or enter your key");
        secret.setTextColor(COL_INK);
        secret.setHintTextColor(0x885B564C);
        secret.setBackground(new ColorDrawable(Color.TRANSPARENT));
        secret.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f);
        secret.setTypeface(Typeface.MONOSPACE);
        secret.setPadding(0, dp(8), dp(8), dp(8));
        secret.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        secret.setImeOptions(EditorInfo.IME_ACTION_DONE);
        secret.setSaveEnabled(false);
        secret.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        secret.setSingleLine(true);
        secret.setOnFocusChangeListener((v, hasFocus) ->
            secretInputBox.setBackground(roundRect(
                COL_PAPER, 10f, hasFocus ? COL_FOREST : 0x45141714, hasFocus ? 2f : 1.5f)));
        secret.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE || actionId == EditorInfo.IME_ACTION_GO) {
                beginUnlock();
                return true;
            }
            return false;
        });
        secretInputBox.addView(secret, new LinearLayout.LayoutParams(0, -1, 1f));

        toggleSecret = new Button(this);
        toggleSecret.setText("Show");
        toggleSecret.setAllCaps(false);
        toggleSecret.setTextColor(COL_INK);
        toggleSecret.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        toggleSecret.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        toggleSecret.setBackground(rippleSurface(COL_SAND, 0x24141714, 7f, 0x40141714, 1f));
        toggleSecret.setStateListAnimator(null);
        toggleSecret.setMinWidth(0);
        toggleSecret.setMinimumWidth(0);
        toggleSecret.setMinHeight(0);
        toggleSecret.setMinimumHeight(dp(34));
        toggleSecret.setPadding(dp(11), dp(6), dp(11), dp(6));
        toggleSecret.setOnClickListener(v -> toggleSecretVisibility());
        secretInputBox.addView(toggleSecret, new LinearLayout.LayoutParams(-2, dp(34)));

        secretWrap.addView(secretInputBox, boxLp);
        gateCard.addView(secretWrap, swLp);

        // Loading indicator row
        loadingRow = new LinearLayout(this);
        loadingRow.setOrientation(LinearLayout.HORIZONTAL);
        loadingRow.setGravity(Gravity.CENTER_VERTICAL);
        loadingRow.setVisibility(View.GONE);
        ProgressBar spin = new ProgressBar(this, null, android.R.attr.progressBarStyleSmall);
        spin.setIndeterminateTintList(ColorStateList.valueOf(COL_FOREST));
        LinearLayout.LayoutParams spinLp = new LinearLayout.LayoutParams(dp(18), dp(18));
        spinLp.rightMargin = dp(10);
        loadingRow.addView(spin, spinLp);
        loadingText = new TextView(this);
        loadingText.setText("Opening your ledger…");
        loadingText.setTextColor(COL_FOREST);
        loadingText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        loadingText.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        loadingRow.addView(loadingText);
        LinearLayout.LayoutParams loadLp = new LinearLayout.LayoutParams(-1, -2);
        loadLp.topMargin = dp(16);
        gateCard.addView(loadingRow, loadLp);

        // Primary Marigold CTA
        unlock = buildPrimaryButton("Unlock Khaata");
        unlock.setOnClickListener(v -> beginUnlock());
        LinearLayout.LayoutParams unlockLp = new LinearLayout.LayoutParams(-1, dp(50));
        unlockLp.topMargin = dp(20);
        gateCard.addView(unlock, unlockLp);

        int cardWidth = Math.min(getResources().getDisplayMetrics().widthPixels - dp(40), dp(390));
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(cardWidth, -2);
        cardLp.topMargin = dp(26);
        container.addView(gateCard, cardLp);

        // Subtle secondary text action below card
        reset = new Button(this);
        reset.setText("Use sign-in key instead");
        reset.setAllCaps(false);
        reset.setTextColor(0xCCF0EFE8);
        reset.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        reset.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        reset.setBackground(rippleSurface(0x00000000, 0x26FAF4E4, 999f, 0, 0f));
        reset.setStateListAnimator(null);
        reset.setPadding(dp(18), dp(10), dp(18), dp(10));
        reset.setMinimumHeight(dp(42));
        attachPressMotion(reset);
        reset.setOnClickListener(v -> new android.app.AlertDialog.Builder(this)
            .setTitle("Switch sign-in key?")
            .setMessage("Forget this device’s saved unlock? You’ll need your private Khaata key to sign back in.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Forget device", (d, i) -> forget())
            .show());
        LinearLayout.LayoutParams resetLp = new LinearLayout.LayoutParams(-2, -2);
        resetLp.topMargin = dp(14);
        container.addView(reset, resetLp);

        // Quiet editorial footer
        TextView foot = new TextView(this);
        foot.setText("Encrypted on device · Zero bank logins");
        foot.setTextColor(0x6EFAF4E4);
        foot.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
        foot.setTypeface(Typeface.MONOSPACE);
        foot.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams footLp = new LinearLayout.LayoutParams(-2, -2);
        footLp.topMargin = dp(22);
        container.addView(foot, footLp);

        gate.addView(container, new ScrollView.LayoutParams(-1, -1));
        root.addView(gate, new FrameLayout.LayoutParams(-1, -1));
        showGate(null);
    }

    private void toggleSecretVisibility() {
        int sel = secret.getSelectionEnd();
        secretVisible = !secretVisible;
        secret.setInputType(InputType.TYPE_CLASS_TEXT | (secretVisible
            ? InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            : InputType.TYPE_TEXT_VARIATION_PASSWORD));
        secret.setTypeface(Typeface.MONOSPACE);
        if (sel >= 0 && sel <= secret.length()) secret.setSelection(sel);
        toggleSecret.setText(secretVisible ? "Hide" : "Show");
    }

    private void maskSecret() {
        if (!secretVisible) return;
        secretVisible = false;
        secret.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        secret.setTypeface(Typeface.MONOSPACE);
        toggleSecret.setText("Show");
    }

    private void hideKeyboard() {
        InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null && secret != null) imm.hideSoftInputFromWindow(secret.getWindowToken(), 0);
    }

    private void shakeCard() {
        if (gateCard == null) return;
        gateCard.animate().cancel();
        gateCard.animate().translationX(dp(8)).setDuration(55).withEndAction(() ->
            gateCard.animate().translationX(-dp(7)).setDuration(60).withEndAction(() ->
                gateCard.animate().translationX(dp(4)).setDuration(55).withEndAction(() ->
                    gateCard.animate().translationX(0f).setDuration(60).setInterpolator(EASE_OUT).start()
                ).start()
            ).start()
        ).start();
    }

    private void showGate(String errorText) {
        unlocked = false;
        maskSecret();
        gate.animate().cancel();
        gate.setAlpha(1f);
        gate.setScaleX(1f);
        gate.setScaleY(1f);
        gate.setVisibility(View.VISIBLE);
        gate.bringToFront();
        web.setVisibility(View.INVISIBLE);

        boolean known = vault.remembered();
        secretWrap.setVisibility(known ? View.GONE : View.VISIBLE);
        reset.setVisibility(known ? View.VISIBLE : View.GONE);
        loadingRow.setVisibility(View.GONE);

        gateTitle.setText(known ? "Ledger locked" : "Sign in to Khaata");
        gateSubtitle.setText(known
            ? "Verify with biometrics or your device PIN to open your ledger."
            : "Enter your private key once. After that, you’ll unlock with your phone’s screen lock.");

        unlock.setEnabled(true);
        unlock.setAlpha(1f);
        unlock.setText(known ? "Unlock Khaata" : "Continue & set up lock");

        if (errorText != null && !errorText.isEmpty()) {
            errorBanner.setText(errorText);
            errorBanner.setVisibility(View.VISIBLE);
            shakeCard();
        } else {
            errorBanner.setVisibility(View.GONE);
        }
    }

    private void forget() {
        generation++;
        expenses.clearCache();
        alerts.clearOnLogout();
        vault.forget();
        pending = null;
        hasSession = false;
        web.stopLoading();
        web.loadUrl("about:blank");
        CookieManager.getInstance().removeAllCookies(null);
        showGate(null);
        gateCard.setAlpha(0.65f);
        gateCard.setTranslationY(dp(10));
        gateCard.animate().alpha(1f).translationY(0f).setDuration(190).setInterpolator(EASE_OUT).start();
    }

    private void beginUnlock() {
        if (prompting || !active || !unlock.isEnabled()) return;
        android.app.KeyguardManager km = getSystemService(android.app.KeyguardManager.class);
        if (!km.isDeviceSecure()) {
            showGate("Set up a PIN or screen lock in Android Settings first.");
            return;
        }
        if (!vault.remembered()) {
            pending = secret.getText().toString().trim();
            if (pending.isEmpty()) {
                secretInputBox.setBackground(roundRect(COL_PAPER, 10f, COL_VERMILION, 1.5f));
                showGate("Enter your private Khaata sign-in key to continue.");
                secret.requestFocus();
                return;
            }
            hideKeyboard();
            secret.setText("");
            errorBanner.setVisibility(View.GONE);
            try { vault.prepare(); }
            catch (Exception e) {
                pending = null;
                showGate("Couldn’t prepare secure storage. Check your screen lock.");
                return;
            }
        } else {
            errorBanner.setVisibility(View.GONE);
        }
        prompting = true;
        if (Build.VERSION.SDK_INT >= 30) {
            signal = new CancellationSignal();
            new android.hardware.biometrics.BiometricPrompt.Builder(this)
                .setTitle("Unlock Khaata")
                .setSubtitle("Verify to access your private ledger")
                .setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
                    | android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                .build().authenticate(signal, getMainExecutor(), new android.hardware.biometrics.BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationSucceeded(android.hardware.biometrics.BiometricPrompt.AuthenticationResult result) {
                        confirmed(true);
                    }
                    @Override public void onAuthenticationError(int code, CharSequence reason) { confirmed(false); }
                });
        } else {
            Intent check = km.createConfirmDeviceCredentialIntent("Unlock Khaata", "Confirm your screen lock");
            if (check == null) confirmed(false); else startActivityForResult(check, CONFIRM);
        }
    }

    private void confirmed(boolean success) {
        prompting = false;
        signal = null;
        String first = pending;
        pending = null;
        if (isDestroyed() || !success || !active) return;
        try {
            String key = first == null ? vault.unlock() : first;
            expenses.retry();
            alerts.retry();
            if (hasSession) reveal();
            else if (first == null && expenses.snapshot() != null && !online()) { open(); reveal(); }
            else signIn(key, first != null);
        } catch (Exception e) {
            showGate("Unlock failed. Try your PIN or use your Khaata key again.");
        }
    }

    private void reveal() {
        unlocked = true;
        hideKeyboard();
        if (failure.getVisibility() != View.VISIBLE) {
            web.animate().cancel();
            web.setAlpha(0f);
            web.setScaleX(0.988f);
            web.setScaleY(0.988f);
            web.setVisibility(View.VISIBLE);
            web.animate().alpha(1f).scaleX(1f).scaleY(1f)
                .setDuration(200).setInterpolator(EASE_OUT).start();
        }
        gate.animate().cancel();
        gate.animate().alpha(0f).scaleX(1.018f).scaleY(1.018f)
            .setDuration(165).setInterpolator(EASE_OUT)
            .withEndAction(() -> {
                if (unlocked) {
                    gate.setVisibility(View.GONE);
                    gate.setAlpha(1f);
                    gate.setScaleX(1f);
                    gate.setScaleY(1f);
                }
            }).start();
        notifyAlertsUpdated();
        notifySharedPdf();
    }

    private boolean online() {
        android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
        return cm.getActiveNetwork() != null;
    }

    private void signIn(String key, boolean enroll) {
        final int request = ++generation;
        unlock.setEnabled(false);
        unlock.setAlpha(0.55f);
        errorBanner.setVisibility(View.GONE);
        loadingText.setText(enroll ? "Verifying key & securing device…" : "Opening your ledger…");
        loadingRow.setVisibility(View.VISIBLE);
        new Thread(() -> {
            HttpsURLConnection con = null;
            String session = null;
            int status = 0;
            try {
                con = (HttpsURLConnection) new URL(ORIGIN + "/api/login").openConnection();
                con.setInstanceFollowRedirects(false);
                con.setConnectTimeout(10000);
                con.setReadTimeout(12000);
                con.setRequestMethod("POST");
                con.setRequestProperty("Origin", ORIGIN);
                con.setRequestProperty("Content-Type", "application/json");
                con.setRequestProperty("ngrok-skip-browser-warning", "true");
                con.setDoOutput(true);
                byte[] body = new org.json.JSONObject().put("key", key).toString().getBytes("UTF-8");
                try (OutputStream out = con.getOutputStream()) { out.write(body); }
                status = con.getResponseCode();
                session = con.getHeaderField("Set-Cookie");
            } catch (Exception ignored) {} finally { if (con != null) con.disconnect(); }
            final String cookie = session;
            final int result = status;
            runOnUiThread(() -> {
                if (request != generation || !active || isDestroyed()) return;
                if (result != 200 || cookie == null || !cookie.startsWith("__Host-khaata=")) {
                    if (!enroll && (result == 0 || result >= 500) && expenses.snapshot() != null) {
                        open(); reveal(); return;
                    }
                    if (result == 401) vault.forget();
                    showGate(result == 401 ? "Incorrect key. Double-check and try again." : result == 429 ?
                        "Too many attempts. Wait a minute and try again." : "Can’t connect right now. Check your internet and retry.");
                    return;
                }
                if (enroll) {
                    try { vault.remember(key); }
                    catch (Exception e) { showGate("Couldn’t save your key on this device. Please try again."); return; }
                }
                CookieManager.getInstance().setCookie(ORIGIN + "/", cookie, ok -> {
                    if (request != generation || !active || isDestroyed()) return;
                    if (!ok) { showGate("Couldn’t start your session. Please retry."); return; }
                    hasSession = true;
                    open();
                    reveal();
                });
            });
        }).start();
    }

    private void open() {
        failure.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(ORIGIN + "/", Collections.singletonMap("ngrok-skip-browser-warning", "true"));
    }

    private void offline() {
        web.setVisibility(View.GONE);
        progress.setVisibility(View.GONE);
        failure.setAlpha(0f);
        failure.setVisibility(View.VISIBLE);
        failure.animate().alpha(1f).setDuration(180).setInterpolator(EASE_OUT).start();
    }

    private void back() {
        if (!unlocked || failure.getVisibility() == View.VISIBLE) { finish(); return; }
        web.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){d.close();return true;}"
            + "const b=document.querySelector('#modal-root .modal-backdrop:not(.is-closing) [data-action=close]');if(b){b.click();return true;}return false;})()",
            handled -> {
                if (!"true".equals(handled) && !isDestroyed()) {
                    if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
                }
            });
    }
    @Override public void onBackPressed() { back(); }

    private void choose(int code, String mimeType) {
        Intent intent = new Intent(code == SAVE ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        if (code == SAVE) intent.putExtra(Intent.EXTRA_TITLE, "khaata-" + LocalDate.now() + ".json");
        pickerOpenedAt = System.currentTimeMillis();
        startActivityForResult(intent, code);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == OPEN || code == SAVE) pickerOpenedAt = 0L;
        if (code == CONFIRM) { confirmed(result == RESULT_OK); return; }
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (uri != null && !"content".equals(uri.getScheme())) uri = null;
        if (code == OPEN && selection != null) {
            selection.onReceiveValue(uri == null ? null : new Uri[]{uri});
            selection = null;
        } else if (code == SAVE && uri != null) saveBackup(uri);
    }

    private void saveBackup(Uri dest) {
        String cookie = CookieManager.getInstance().getCookie(ORIGIN + "/");
        new Thread(() -> {
            HttpsURLConnection con = null;
            boolean saved = false;
            try {
                con = (HttpsURLConnection) new URL(ORIGIN + "/api/export").openConnection();
                con.setInstanceFollowRedirects(false);
                con.setConnectTimeout(15000);
                con.setReadTimeout(30000);
                con.setUseCaches(false);
                con.setRequestProperty("ngrok-skip-browser-warning", "true");
                if (cookie != null) con.setRequestProperty("Cookie", cookie);
                if (con.getResponseCode() != 200 || !String.valueOf(con.getContentType()).startsWith("application/json"))
                    throw new IOException();
                try (InputStream in = con.getInputStream(); OutputStream out = getContentResolver().openOutputStream(dest, "wt")) {
                    if (out == null) throw new IOException();
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                }
                saved = true;
            } catch (IOException | RuntimeException e) {
                saved = false;
            } finally { if (con != null) con.disconnect(); }
            String msg = saved ? "Backup saved" : "Backup failed. Check your connection and sign-in.";
            runOnUiThread(() -> Toast.makeText(this, msg, Toast.LENGTH_LONG).show());
        }).start();
    }

    @Override public void requestSmsPermission() {
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            requestPermissions(new String[]{android.Manifest.permission.RECEIVE_SMS}, SMS_PERMISSION);
        });
    }

    @Override public void openAppSettings() {
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            Intent intent = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", getPackageName(), null));
            startActivity(intent);
        });
    }

    @Override public void notifyAlertsUpdated() {
        runOnUiThread(() -> {
            if (!isDestroyed() && web != null) {
                web.evaluateJavascript("window.__khaataAlertsUpdated && window.__khaataAlertsUpdated()", null);
            }
        });
    }

    private void notifySyncUpdated() {
        runOnUiThread(() -> {
            if (!isDestroyed() && web != null) {
                web.evaluateJavascript("window.__khaataSyncUpdated && window.__khaataSyncUpdated()", null);
            }
        });
    }

    private void notifySharedPdf() {
        runOnUiThread(() -> {
            if (!isDestroyed() && web != null && unlocked) {
                web.evaluateJavascript("window.__khaataSharedPdf && window.__khaataSharedPdf()", null);
            }
        });
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureSharedPdf(intent);
    }

    private void captureSharedPdf(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        intent.setAction(null);
        if (uri == null || !"content".equals(uri.getScheme())) return;
        new Thread(() -> {
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) return;
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n, total = 0;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > 8 * 1024 * 1024) {
                        runOnUiThread(() -> Toast.makeText(this, "PDF is larger than 8 MB.", Toast.LENGTH_LONG).show());
                        return;
                    }
                    out.write(buf, 0, n);
                }
                byte[] data = out.toByteArray();
                if (data.length < 5 || data[0] != '%' || data[1] != 'P' || data[2] != 'D' || data[3] != 'F') return;
                alerts.setSharedPdfBase64(android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP));
                notifySharedPdf();
            } catch (Exception ignored) {}
        }).start();
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == SMS_PERMISSION) {
            boolean granted = results.length > 0 && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
            if (!granted) {
                Toast.makeText(this, "On Android 13+, open App Info → ⋮ → Allow restricted settings first.", Toast.LENGTH_LONG).show();
            }
            notifyAlertsUpdated();
        }
    }

    @Override protected void onStart() {
        super.onStart();
        active = true;
        if (pickerOpenedAt > 0L && (System.currentTimeMillis() - pickerOpenedAt) >= 60_000L) {
            pickerOpenedAt = 0L;
            secret.setText("");
            showGate(null);
        }
        if (!unlocked && vault.remembered() && !prompting) {
            gate.post(() -> {
                if (active && !unlocked && vault.remembered() && !prompting) beginUnlock();
            });
        }
    }

    @Override protected void onStop() {
        active = false;
        generation++;
        boolean inFilePicker = pickerOpenedAt > 0L && (System.currentTimeMillis() - pickerOpenedAt) < 60_000L;
        if (!prompting && !inFilePicker) {
            secret.setText("");
            showGate(null);
        }
        super.onStop();
    }

    @Override protected void onPause() {
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override protected void onResume() { super.onResume(); web.onResume(); }

    @Override protected void onDestroy() {
        if (signal != null) signal.cancel();
        if (selection != null) selection.onReceiveValue(null);
        ((ViewGroup) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}

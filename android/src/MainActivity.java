package app.khaata.personal;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.URL;
import java.time.LocalDate;
import java.util.Collections;
import javax.net.ssl.HttpsURLConnection;

public final class MainActivity extends Activity implements AlertStore.Host {
    static final String ORIGIN = "https://rephrase-delighted-overall.ngrok-free.dev";
    private static final int OPEN = 1, SAVE = 2, SMS_PERMISSION = 4;
    private WebView web;
    private ExpenseStore expenses;
    private AlertStore alerts;
    private LinearLayout failure;
    private ProgressBar progress;
    private ValueCallback<Uri[]> selection;

    private static boolean trusted(Uri uri) {
        return "https".equals(uri.getScheme()) && ORIGIN.equals("https://" + uri.getEncodedAuthority());
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(19,58,41));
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
        web.setBackgroundColor(Color.rgb(250,244,228));
        root.addView(web);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        root.addView(progress, new FrameLayout.LayoutParams(-1, (int)(4*getResources().getDisplayMetrics().density), Gravity.TOP));
        failure = new LinearLayout(this);
        failure.setOrientation(LinearLayout.VERTICAL);
        failure.setGravity(Gravity.CENTER);
        failure.setPadding(48,48,48,48);
        TextView msg = new TextView(this);
        msg.setText("Can’t reach Khaata. Check your connection and try again.");
        msg.setGravity(Gravity.CENTER);
        msg.setTextSize(19);
        msg.setTextColor(Color.WHITE);
        failure.addView(msg);
        Button retry = new Button(this);
        retry.setText("Try again");
        retry.setOnClickListener(v -> open());
        failure.addView(retry);
        root.addView(failure);
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Identify every subresource request to the ngrok development domain.
        s.setUserAgentString("KhaataAndroid/1.6");
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        expenses=new ExpenseStore(this,this::notifySyncUpdated);
        alerts=new AlertStore(this,this);
        web.addJavascriptInterface(expenses,"KhaataExpenses");
        web.addJavascriptInterface(alerts,"KhaataAlerts");
        web.setWebViewClient(new WebViewClient() {
            // Only packaged pages and scripts ever own the native queue bridge.
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri uri=req.getUrl();
                String path=uri.getPath();
                if (trusted(uri) && path!=null) {
                    if (!req.isForMainFrame() && path.startsWith("/api/")) return null;
                    String file=path.isEmpty() || path.equals("/") ? "index.html" : path.substring(1);
                    if (java.util.Arrays.asList("index.html","styles.css","app.js","schedule.js","favicon.svg","hills.svg").contains(file)) {
                        String mime=file.endsWith(".js")?"text/javascript":file.endsWith(".css")?"text/css":file.endsWith(".svg")?"image/svg+xml":"text/html";
                        try {
                            return new WebResourceResponse(mime,"UTF-8",200,"OK",Collections.singletonMap("Content-Security-Policy",
                                "default-src 'none'; script-src "+ORIGIN+"/app.js "+ORIGIN+"/schedule.js; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'"),getAssets().open(file));
                        } catch(IOException ignored) {}
                    }
                }
                if (!req.isForMainFrame() && "https".equals(uri.getScheme()) &&
                    ("fonts.googleapis.com".equals(uri.getHost()) || "fonts.gstatic.com".equals(uri.getHost()))) return null;
                return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",null,new ByteArrayInputStream(new byte[0]));
            }

            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!req.isForMainFrame() || !trusted(u)) return true;
                if ("/__device/logout".equals(u.getPath())) { forget(); return true; }
                if ("/__device/expired".equals(u.getPath())) {
                    hasSession=false;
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
                progress.setVisibility(percent < 100 && failure.getVisibility()!=View.VISIBLE ? View.VISIBLE : View.GONE);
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

    private static final int CONFIRM = 3;
    private DeviceVault vault;
    private LinearLayout gate;
    private TextView message;
    private EditText secret;
    private Button unlock, reset;
    private String pending;
    private boolean prompting, active, unlocked, hasSession;
    private int generation;
    private long pickerOpenedAt;
    private CancellationSignal signal;

    private void setupGate(FrameLayout root) {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        vault = new DeviceVault(this);
        gate = new LinearLayout(this);
        gate.setBackgroundColor(Color.rgb(19,58,41));
        gate.setGravity(Gravity.CENTER);
        gate.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(32*getResources().getDisplayMetrics().density);
        gate.setPadding(pad,pad,pad,pad);
        TextView title = new TextView(this);
        title.setText("Khaata");
        title.setTextColor(Color.rgb(250,244,228));
        title.setTextSize(40);
        title.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        gate.addView(title);
        message = new TextView(this);
        message.setGravity(Gravity.CENTER);
        message.setTextColor(Color.WHITE);
        message.setTextSize(16);
        message.setPadding(0,pad/2,0,pad);
        gate.addView(message);
        secret = new EditText(this);
        secret.setHint("Private sign-in key");
        secret.setTextColor(Color.BLACK);
        secret.setHintTextColor(Color.DKGRAY);
        secret.setBackgroundColor(Color.rgb(250,244,228));
        secret.setPadding(pad/2,pad/2,pad/2,pad/2);
        secret.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        secret.setSaveEnabled(false);
        secret.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        secret.setSingleLine();
        gate.addView(secret,-1,-2);
        unlock = new Button(this);
        unlock.setOnClickListener(v -> beginUnlock());
        gate.addView(unlock,-1,-2);
        reset = new Button(this);
        reset.setText("Use sign-in key instead");
        reset.setOnClickListener(v -> new android.app.AlertDialog.Builder(this)
            .setMessage("Forget this device? You’ll need your private Khaata key again.")
            .setNegativeButton("Cancel",null).setPositiveButton("Forget", (d,i) -> forget()).show());
        gate.addView(reset);
        root.addView(gate);
        showGate(null);
    }

    private void showGate(String text) {
        unlocked=false;
        gate.setVisibility(View.VISIBLE);
        gate.bringToFront();
        web.setVisibility(View.INVISIBLE);
        boolean known = vault.remembered();
        secret.setVisibility(known ? View.GONE : View.VISIBLE);
        reset.setVisibility(known ? View.VISIBLE : View.GONE);
        unlock.setEnabled(true);
        unlock.setText(known ? "Unlock Khaata" : "Sign in");
        message.setText(text != null ? text : known ? "Unlock with your phone’s screen lock." :
            "Enter your key once, then use your phone’s screen lock.");
    }
    private void forget() {
        generation++;
        expenses.clearCache();
        alerts.clearOnLogout();
        vault.forget();
        pending=null;
        hasSession=false;
        web.stopLoading();
        web.loadUrl("about:blank");
        CookieManager.getInstance().removeAllCookies(null);
        showGate(null);
    }
    private void beginUnlock() {
        if (prompting || !active || !unlock.isEnabled()) return;
        android.app.KeyguardManager km=getSystemService(android.app.KeyguardManager.class);
        if (!km.isDeviceSecure()) {
            showGate("Set up a PIN or screen lock in Android Settings first.");
            return;
        }
        if (!vault.remembered()) {
            pending=secret.getText().toString().trim();
            if (pending.isEmpty()) { secret.setError("Enter your key"); return; }
            secret.setText("");
            try { vault.prepare(); }
            catch(Exception e) { pending=null; showGate("Couldn’t prepare secure storage. Check your screen lock."); return; }
        }
        prompting=true;
        if (Build.VERSION.SDK_INT >= 30) {
            signal=new CancellationSignal();
            new android.hardware.biometrics.BiometricPrompt.Builder(this)
                .setTitle("Unlock Khaata")
                .setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
                    | android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                .build().authenticate(signal,getMainExecutor(),new android.hardware.biometrics.BiometricPrompt.AuthenticationCallback(){
                    @Override public void onAuthenticationSucceeded(android.hardware.biometrics.BiometricPrompt.AuthenticationResult result){
                        confirmed(true);
                    }
                    @Override public void onAuthenticationError(int code, CharSequence reason){ confirmed(false); }
                });
        } else {
            Intent check=km.createConfirmDeviceCredentialIntent("Unlock Khaata","Confirm your screen lock");
            if (check == null) confirmed(false); else startActivityForResult(check,CONFIRM);
        }
    }
    private void confirmed(boolean success) {
        prompting=false;
        signal=null;
        String first=pending;
        pending=null;
        if (isDestroyed() || !success || !active) return;
        try {
            String key=first == null ? vault.unlock() : first;
            expenses.retry();
            alerts.retry();
            if (hasSession) reveal();
            else if (first==null && expenses.snapshot()!=null && !online()) { open(); reveal(); }
            else signIn(key,first!=null);
        } catch (Exception e) {
            showGate("Unlock failed. Try your PIN or use your Khaata key again.");
        }
    }
    private void reveal() {
        unlocked=true;
        gate.setVisibility(View.GONE);
        if (failure.getVisibility()!=View.VISIBLE) {
            web.setAlpha(0f);
            web.setVisibility(View.VISIBLE);
            web.animate().alpha(1f).setDuration(240).start();
        }
        notifyAlertsUpdated();
        notifySharedPdf();
    }
    private boolean online() {
        android.net.ConnectivityManager cm=getSystemService(android.net.ConnectivityManager.class);
        return cm.getActiveNetwork()!=null;
    }
    private void signIn(String key,boolean enroll) {
        final int request=++generation;
        unlock.setEnabled(false);
        message.setText("Opening your ledger…");
        new Thread(() -> {
            HttpsURLConnection con=null;
            String session=null;
            int status=0;
            try {
                con=(HttpsURLConnection)new URL(ORIGIN+"/api/login").openConnection();
                con.setInstanceFollowRedirects(false);
                con.setConnectTimeout(10000);
                con.setReadTimeout(12000);
                con.setRequestMethod("POST");
                con.setRequestProperty("Origin",ORIGIN);
                con.setRequestProperty("Content-Type","application/json");
                con.setRequestProperty("ngrok-skip-browser-warning","true");
                con.setDoOutput(true);
                byte[] body=new org.json.JSONObject().put("key",key).toString().getBytes("UTF-8");
                try(OutputStream out=con.getOutputStream()){out.write(body);}
                status=con.getResponseCode();
                session=con.getHeaderField("Set-Cookie");
            } catch(Exception ignored) {} finally { if(con!=null) con.disconnect(); }
            final String cookie=session;
            final int result=status;
            runOnUiThread(() -> {
                if (request!=generation || !active || isDestroyed()) return;
                if(result!=200 || cookie==null || !cookie.startsWith("__Host-khaata=")) {
                    if (!enroll && (result==0 || result>=500) && expenses.snapshot()!=null) {
                        open(); reveal(); return;
                    }
                    if(result==401) vault.forget();
                    showGate(result==401 ? "Incorrect key. Sign in again." : result==429 ?
                        "Too many attempts. Try again in a minute." : "Can’t connect. Check your internet and retry.");
                    return;
                }
                if(enroll) {
                    try { vault.remember(key); }
                    catch(Exception e){ showGate("Couldn’t save your key. Please try again."); return; }
                }
                CookieManager.getInstance().setCookie(ORIGIN+"/",cookie,ok -> {
                    if (request!=generation || !active || isDestroyed()) return;
                    if (!ok) { showGate("Couldn’t start your session. Please retry."); return; }
                    hasSession=true;
                    open();
                    reveal();
                });
            });
        }).start();
    }

    private void open() {
        failure.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(ORIGIN + "/", Collections.singletonMap("ngrok-skip-browser-warning","true"));
    }
    private void offline() {
        web.setVisibility(View.GONE);
        progress.setVisibility(View.GONE);
        failure.setVisibility(View.VISIBLE);
    }
    private void back() {
        if (!unlocked || failure.getVisibility()==View.VISIBLE) { finish(); return; }
        web.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){d.close();return true;}"
            + "const b=document.querySelector('#modal-root [data-action=close]');if(b){b.click();return true;}return false;})()",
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
        if (code == SAVE) intent.putExtra(Intent.EXTRA_TITLE,"khaata-"+LocalDate.now()+".json");
        pickerOpenedAt = System.currentTimeMillis();
        startActivityForResult(intent,code);
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code,result,data);
        if (code == OPEN || code == SAVE) pickerOpenedAt = 0L;
        if (code==CONFIRM) { confirmed(result==RESULT_OK); return; }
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
                con = (HttpsURLConnection)new URL(ORIGIN+"/api/export").openConnection();
                con.setInstanceFollowRedirects(false);
                con.setConnectTimeout(15000);
                con.setReadTimeout(30000);
                con.setUseCaches(false);
                con.setRequestProperty("ngrok-skip-browser-warning","true");
                if (cookie != null) con.setRequestProperty("Cookie",cookie);
                if (con.getResponseCode()!=200 || !String.valueOf(con.getContentType()).startsWith("application/json"))
                    throw new IOException();
                try (InputStream in=con.getInputStream(); OutputStream out=getContentResolver().openOutputStream(dest,"wt")) {
                    if (out == null) throw new IOException();
                    byte[] buf=new byte[8192];
                    int n;
                    while ((n=in.read(buf))!=-1) out.write(buf,0,n);
                }
                saved=true;
            } catch (IOException | RuntimeException e) {
                saved=false;
            } finally { if (con != null) con.disconnect(); }
            String message=saved ? "Backup saved" : "Backup failed. Check your connection and sign-in.";
            runOnUiThread(() -> Toast.makeText(this,message,Toast.LENGTH_LONG).show());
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
        active=true;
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
        active=false;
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
        if (signal!=null) signal.cancel();
        if (selection != null) selection.onReceiveValue(null);
        ((ViewGroup)web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}

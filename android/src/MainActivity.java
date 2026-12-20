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

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://rephrase-delighted-overall.ngrok-free.dev";
    private static final int OPEN = 1, SAVE = 2;
    private WebView web;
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
        s.setUserAgentString("KhaataAndroid/1.0");
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!req.isForMainFrame() || !trusted(u)) return true;
                if ("/api/export".equals(u.getPath())) {
                    choose(SAVE);
                    return true;
                }
                return false;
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
                choose(OPEN);
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        open();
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
        if (failure.getVisibility()==View.VISIBLE) { finish(); return; }
        web.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){d.close();return true;}"
            + "const b=document.querySelector('#modal-root [data-action=close]');if(b){b.click();return true;}return false;})()",
            handled -> {
                if (!"true".equals(handled) && !isDestroyed()) {
                    if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
                }
            });
    }
    @Override public void onBackPressed() { back(); }

    private void choose(int code) {
        Intent intent = new Intent(code == SAVE ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        if (code == SAVE) intent.putExtra(Intent.EXTRA_TITLE,"khaata-"+LocalDate.now()+".json");
        startActivityForResult(intent,code);
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code,result,data);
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

    @Override protected void onPause() {
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }
    @Override protected void onResume() { super.onResume(); web.onResume(); }
    @Override protected void onDestroy() {
        if (selection != null) selection.onReceiveValue(null);
        ((ViewGroup)web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}

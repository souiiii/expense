package app.khaata.personal;

import android.Manifest;
import android.app.job.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.security.keystore.*;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import org.json.*;

public final class AlertStore {
    static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private static final int JOB = 14322;
    private static final String ALIAS = "KhaataAlertsV1";
    private static final String DEFAULT_TAIL = "1694";

    interface Host {
        void requestSmsPermission();
        void openAppSettings();
        void notifyAlertsUpdated();
    }

    private final Context context;
    private final SharedPreferences prefs;
    private final Host host;
    private String sharedPdfBase64;

    AlertStore(Context c, Host host) {
        this.context = c.getApplicationContext();
        this.prefs = context.getSharedPreferences("alerts-v1", Context.MODE_PRIVATE);
        this.host = host;
    }

    private static synchronized SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return (SecretKey) ks.getKey(ALIAS, null);
        KeyGenerator gen = KeyGenerator.getInstance("AES", "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
        return gen.generateKey();
    }

    private static String seal(String name, String value) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":"
            + Base64.encodeToString(c.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
    }

    private String read(String name) throws Exception {
        String raw = prefs.getString(name, null);
        if (raw == null) return null;
        String[] parts = raw.split(":");
        if (parts.length != 2) return null;
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return new String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    boolean isEnabled() {
        return prefs.getBoolean("enabled", false);
    }

    String accountTail() {
        return prefs.getString("account_tail", DEFAULT_TAIL);
    }

    boolean permissionGranted() {
        return context.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
    }

    boolean hasPending() {
        for (String k : prefs.getAll().keySet()) {
            if (k.startsWith("a-")) return true;
        }
        return false;
    }

    private int queuedCount() {
        int count = 0;
        for (String k : prefs.getAll().keySet()) {
            if (k.startsWith("a-")) count++;
        }
        return count;
    }

    void clearOnLogout() {
        synchronized (this) {
            sharedPdfBase64 = null;
        }
        SharedPreferences.Editor edit = prefs.edit()
            .putBoolean("enabled", false)
            .remove("alert_token")
            .remove("last_error");
        edit.commit();
    }

    synchronized void setSharedPdfBase64(String b64) {
        sharedPdfBase64 = b64;
    }

    @JavascriptInterface public synchronized String consumeSharedPdf() {
        String out = sharedPdfBase64;
        sharedPdfBase64 = null;
        return out == null ? "" : out;
    }

    boolean enqueue(JSONObject payload) {
        if (!isEnabled() || !prefs.contains("alert_token") || payload == null) return false;
        try {
            String extId = payload.optString("externalId", "");
            if (!extId.isEmpty()) {
                for (String k : prefs.getAll().keySet()) {
                    if (!k.startsWith("a-")) continue;
                    String existing = read(k);
                    if (existing != null && extId.equals(new JSONObject(existing).optString("externalId", ""))) {
                        retry();
                        return true;
                    }
                }
            }
            String id = UUID.randomUUID().toString();
            JSONObject wrapper = new JSONObject();
            wrapper.put("id", id);
            wrapper.put("queuedAt", System.currentTimeMillis());
            wrapper.put("payload", payload);
            wrapper.put("externalId", extId);
            if (!prefs.edit().putString("a-" + id, seal("a-" + id, wrapper.toString())).commit()) return false;
        } catch (Exception e) {
            return false;
        }
        retry();
        return true;
    }

    @JavascriptInterface public String status() {
        try {
            JSONObject out = new JSONObject();
            out.put("supported", true);
            out.put("permissionGranted", permissionGranted());
            out.put("enabled", isEnabled());
            out.put("accountTail", accountTail());
            out.put("queuedCount", queuedCount());
            long synced = prefs.getLong("last_synced_at", 0L);
            if (synced > 0L) out.put("lastSyncedAt", synced);
            String err = prefs.getString("last_error", null);
            if (err != null && !err.isEmpty()) out.put("lastError", err);
            return out.toString();
        } catch (Exception e) {
            return "{\"supported\":true,\"enabled\":false}";
        }
    }

    @JavascriptInterface public boolean configure(boolean enabled, String accountTail, String token) {
        try {
            String cleanTail = accountTail == null ? "" : accountTail.replaceAll("\\D", "");
            if (cleanTail.length() > 4) cleanTail = cleanTail.substring(cleanTail.length() - 4);
            SharedPreferences.Editor edit = prefs.edit()
                .putBoolean("enabled", enabled)
                .putString("account_tail", cleanTail)
                .remove("last_error");
            if (enabled && token != null && !token.trim().isEmpty()) {
                edit.putString("alert_token", seal("alert_token", token.trim()));
            }
            boolean ok = edit.commit();
            if (enabled && !permissionGranted() && host != null) {
                host.requestSmsPermission();
            }
            if (enabled && hasPending()) retry();
            return ok;
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface public void syncToken(String token) {
        if (!isEnabled() || token == null || token.trim().isEmpty()) return;
        try {
            prefs.edit()
                .putString("alert_token", seal("alert_token", token.trim()))
                .remove("last_error")
                .commit();
            if (hasPending()) retry();
        } catch (Exception ignored) {}
    }

    @JavascriptInterface public void requestPermission() {
        if (host != null) host.requestSmsPermission();
    }

    @JavascriptInterface public void openAppSettings() {
        if (host != null) host.openAppSettings();
    }

    @JavascriptInterface public void retry() {
        if (!hasPending()) return;
        try {
            JobScheduler scheduler = context.getSystemService(JobScheduler.class);
            if (scheduler != null) {
                scheduler.schedule(new JobInfo.Builder(JOB, new ComponentName(context, AlertSyncJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true)
                    .setBackoffCriteria(30000L, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                    .build());
            }
        } catch (RuntimeException ignored) {}
        worker.execute(this::drain);
    }

    boolean drain() {
        try {
            String token = read("alert_token");
            if (token == null || token.isEmpty()) return false;
            List<JSONObject> ordered = new ArrayList<>();
            for (String k : prefs.getAll().keySet()) {
                if (!k.startsWith("a-")) continue;
                String raw = read(k);
                if (raw == null) continue;
                JSONObject item = new JSONObject(raw);
                item.put("_key", k);
                ordered.add(item);
            }
            ordered.sort(Comparator.comparingLong(r -> r.optLong("queuedAt")));
            boolean anySynced = false;
            try {
                for (JSONObject item : ordered) {
                    String keyName = item.getString("_key");
                    if (!prefs.contains(keyName)) continue;
                    int outcome = send(item.getJSONObject("payload"), token);
                    if (outcome == 200) {
                        prefs.edit()
                            .remove(keyName)
                            .putLong("last_synced_at", System.currentTimeMillis())
                            .remove("last_error")
                            .commit();
                        anySynced = true;
                    } else if (outcome == 401) {
                        prefs.edit().putString("last_error", "Ingest token changed — open Khaata to refresh automatically.").commit();
                        return false;
                    } else if (outcome == 400 || outcome == 422) {
                        prefs.edit()
                            .remove(keyName)
                            .putString("last_error", "Skipped an invalid bank alert payload.")
                            .commit();
                    } else {
                        return true;
                    }
                }
                return false;
            } finally {
                if (anySynced && host != null) host.notifyAlertsUpdated();
            }
        } catch (Exception e) {
            return true;
        }
    }

    private int send(JSONObject payload, String token) {
        HttpsURLConnection con = null;
        try {
            con = (HttpsURLConnection) new URL(MainActivity.ORIGIN + "/api/ingest").openConnection();
            con.setRequestMethod("POST");
            con.setDoOutput(true);
            con.setInstanceFollowRedirects(false);
            con.setConnectTimeout(10000);
            con.setReadTimeout(20000);
            con.setRequestProperty("ngrok-skip-browser-warning", "true");
            con.setRequestProperty("Content-Type", "application/json");
            con.setRequestProperty("X-Ingest-Token", token);
            byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = con.getOutputStream()) {
                out.write(body);
            }
            int status = con.getResponseCode();
            String contentType = String.valueOf(con.getContentType()).toLowerCase(Locale.ROOT);
            InputStream stream = status >= 200 && status < 400 ? con.getInputStream() : con.getErrorStream();
            StringBuilder resp = new StringBuilder();
            if (stream != null) {
                try (BufferedReader in = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = in.readLine()) != null) resp.append(line);
                }
            }
            // Reject captive portals or proxy HTML pages that return HTTP 200 without Khaata's JSON ack.
            if (status == 200) {
                if (!contentType.startsWith("application/json")) return 0;
                JSONObject ack = new JSONObject(resp.toString());
                if (!ack.has("duplicate")) return 0;
            }
            return status;
        } catch (Exception e) {
            return 0;
        } finally {
            if (con != null) con.disconnect();
        }
    }
}

package app.khaata.personal;

import android.app.job.*;
import android.content.*;
import android.security.keystore.*;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import org.json.*;

public final class ExpenseStore {
    static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private static final int JOB = 14321;
    private static final String ALIAS = "KhaataOfflineV1";
    private final Context context;
    private final SharedPreferences prefs;

    ExpenseStore(Context c) {
        context=c.getApplicationContext();
        prefs=context.getSharedPreferences("offline-v1",Context.MODE_PRIVATE);
    }

    // Separate from the user-authenticated sign-in key. Background jobs can
    // submit queued expenses without accessing the user's login credential.
    private static synchronized SecretKey key() throws Exception {
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return (SecretKey)ks.getKey(ALIAS,null);
        KeyGenerator gen=KeyGenerator.getInstance("AES","AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
        return gen.generateKey();
    }
    private static String seal(String name,String value) throws Exception {
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE,key());
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(c.getIV(),2)+":"+Base64.encodeToString(c.doFinal(value.getBytes(StandardCharsets.UTF_8)),2);
    }
    private String read(String name) throws Exception {
        String raw=prefs.getString(name,null);
        if (raw==null) return null;
        String[] parts=raw.split(":");
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(parts[0],2)));
        c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return new String(c.doFinal(Base64.decode(parts[1],2)),StandardCharsets.UTF_8);
    }
    @JavascriptInterface public String snapshot() {
        try { return read("snapshot"); } catch(Exception e) { return null; }
    }
    @JavascriptInterface public boolean cache(String json,String ticket) {
        try {
            JSONObject state=new JSONObject(json);
            String ledger=state.getJSONObject("settings").getString("createdAt");
            SharedPreferences.Editor edit=prefs.edit().putString("snapshot",seal("snapshot",json));
            if (ticket.matches("[a-f0-9]{64}")) edit.putString("ticket",seal("ticket",ticket)).putString("ledger",ledger);
            return edit.commit();
        } catch(Exception e) { return false; }
    }
    @JavascriptInterface public boolean enqueue(String json) {
        try {
            JSONObject row=new JSONObject(json);
            if (!row.getString("ledger").equals(prefs.getString("ledger",null)) || !prefs.contains("ticket")) return false;
            String id=UUID.randomUUID().toString();
            row.put("id",id).put("queuedAt",System.currentTimeMillis());
            if (!prefs.edit().putString("q-"+id,seal("q-"+id,row.toString())).commit()) return false;
        } catch(Exception e) { return false; }
        retry();
        return true;
    }
    boolean hasPending() {
        for(String k:prefs.getAll().keySet()) if(k.startsWith("q-")) return true;
        return false;
    }
    void clearCache() {
        if(!hasPending()) prefs.edit().clear().commit();
    }
    @JavascriptInterface public String pending() {
        try {
            JSONArray list=new JSONArray();
            for(String name:prefs.getAll().keySet()) if(name.startsWith("q-")) {
                String raw=read(name);
                if(raw==null) continue;
                JSONObject row=new JSONObject(raw);
                if (!row.getString("ledger").equals(prefs.getString("ledger",null)))
                    row.put("error","Ledger changed. Review before discarding.");
                list.put(row);
            }
            return list.toString();
        } catch(Exception e) { return null; }
    }
    @JavascriptInterface public void discard(String id) {
        if (id.matches("[a-f0-9-]{36}")) prefs.edit().remove("q-"+id).commit();
    }
    @JavascriptInterface public void retry() {
        if (!hasPending()) return;
        try {
            JobScheduler scheduler=context.getSystemService(JobScheduler.class);
            scheduler.schedule(new JobInfo.Builder(JOB,new ComponentName(context,ExpenseJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true)
                .setBackoffCriteria(30000,JobInfo.BACKOFF_POLICY_EXPONENTIAL).build());
        } catch(RuntimeException ignored) {}
        worker.execute(this::drain);
    }
    boolean drain() {
        try {
            JSONArray rows=new JSONArray(pending());
            List<JSONObject> ordered=new ArrayList<>();
            for(int i=0;i<rows.length();i++) ordered.add(rows.getJSONObject(i));
            ordered.sort(Comparator.comparingLong(r->r.optLong("queuedAt")));
            for(JSONObject row:ordered) {
                String name="q-"+row.getString("id");
                if (row.has("error") || !prefs.contains(name)) continue;
                if (!send(row,name)) return true;
            }
            return false;
        } catch(Exception e) { return true; }
    }
    private boolean send(JSONObject row,String name) throws Exception {
        HttpsURLConnection con=(HttpsURLConnection)new URL(MainActivity.ORIGIN+"/api/expenses/sync").openConnection();
        try {
            con.setRequestMethod("POST");
            con.setDoOutput(true);
            con.setInstanceFollowRedirects(false);
            con.setConnectTimeout(10000);
            con.setReadTimeout(20000);
            con.setRequestProperty("ngrok-skip-browser-warning","true");
            con.setRequestProperty("Content-Type","application/json");
            con.setRequestProperty("X-Expense-Ticket",read("ticket"));
            try(OutputStream out=con.getOutputStream()){out.write(row.toString().getBytes(StandardCharsets.UTF_8));}
            int status=con.getResponseCode();
            if(status!=200 && status!=400 && status!=409) return false;
            try(BufferedReader in=new BufferedReader(new InputStreamReader(status==200 ? con.getInputStream():con.getErrorStream(),StandardCharsets.UTF_8))) {
                JSONObject result=new JSONObject(in.readLine());
                if (status==200 && row.getString("id").equals(result.optString("saved"))) {
                    return prefs.edit().remove(name).commit();
                }
                if ((status==400 || "ID_REUSED".equals(result.optString("code"))) && result.has("error")) {
                    row.put("error",result.getString("error"));
                    return prefs.edit().putString(name,seal(name,row.toString())).commit();
                }
                return false;
            }
        } finally { con.disconnect(); }
    }
}

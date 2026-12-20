package app.khaata.personal;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.*;
import android.util.Base64;
import java.security.KeyStore;
import java.nio.charset.StandardCharsets;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

final class DeviceVault {
    private static final String ALIAS = "KhaataDeviceV1";
    private final SharedPreferences prefs;
    DeviceVault(Context c) { prefs = c.getSharedPreferences("device", Context.MODE_PRIVATE); }
    boolean remembered() { return prefs.contains("encrypted"); }

    private KeyStore store() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }
    void forget() {
        prefs.edit().clear().commit();
        try { store().deleteEntry(ALIAS); } catch (Exception ignored) {}
    }
    void prepare() throws Exception {
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= 30)
            b.setUserAuthenticationParameters(30,KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL);
        else b.setUserAuthenticationValidityDurationSeconds(30);
        gen.init(b.build());
        gen.generateKey();
    }
    void remember(String key) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, store().getKey(ALIAS,null));
        byte[] data = cipher.doFinal(key.getBytes(StandardCharsets.UTF_8));
        if (!prefs.edit().putString("encrypted",Base64.encodeToString(data,Base64.NO_WRAP))
                .putString("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP)).commit())
            throw new java.io.IOException();
    }
    String unlock() throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,store().getKey(ALIAS,null),
            new GCMParameterSpec(128,Base64.decode(prefs.getString("iv",""),Base64.NO_WRAP)));
        return new String(cipher.doFinal(Base64.decode(prefs.getString("encrypted",""),Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }
}

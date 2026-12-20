package app.khaata.personal;

import android.content.*;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import java.util.*;
import org.json.JSONObject;

public final class BankSmsReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
        AlertStore store = new AlertStore(context, null);
        if (!store.isEnabled()) return;

        SmsMessage[] messages = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (messages == null || messages.length == 0) return;

        // Reassemble multi-part SMS segments by originating sender before parsing.
        Map<String, StringBuilder> bodies = new LinkedHashMap<>();
        Map<String, Long> timestamps = new HashMap<>();
        for (SmsMessage msg : messages) {
            if (msg == null) continue;
            String sender = msg.getDisplayOriginatingAddress();
            if (sender == null) sender = msg.getOriginatingAddress();
            if (sender == null) sender = "";
            String part = msg.getMessageBody();
            if (part == null) continue;
            StringBuilder sb = bodies.get(sender);
            if (sb == null) {
                sb = new StringBuilder();
                bodies.put(sender, sb);
                timestamps.put(sender, msg.getTimestampMillis());
            } else {
                long existingTs = timestamps.get(sender);
                long currentTs = msg.getTimestampMillis();
                if (currentTs > 0 && (existingTs <= 0 || currentTs < existingTs)) {
                    timestamps.put(sender, currentTs);
                }
            }
            sb.append(part);
        }

        String expectedTail = store.accountTail();
        for (Map.Entry<String, StringBuilder> entry : bodies.entrySet()) {
            long ts = timestamps.containsKey(entry.getKey()) ? timestamps.get(entry.getKey()) : System.currentTimeMillis();
            JSONObject parsed = BankSmsParser.parse(entry.getKey(), entry.getValue().toString(), ts, expectedTail);
            if (parsed != null) {
                store.enqueue(parsed);
            }
        }
    }
}

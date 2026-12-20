package app.khaata.personal;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.*;
import java.util.Locale;
import java.util.regex.*;
import org.json.JSONObject;

final class BankSmsParser {
    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");

    private static final Pattern CBI_SENDER = Pattern.compile("(?:CENTBK|CBOI|CBIN)", Pattern.CASE_INSENSITIVE);
    private static final Pattern CBI_BODY = Pattern.compile("(?:-CBoI\\b|Central Bank of India)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SBI_MARKER = Pattern.compile("\\bSBI\\b|SBIINB|CBSSBI|State Bank of India", Pattern.CASE_INSENSITIVE);

    private static final Pattern DEBIT_RE = Pattern.compile("\\b(?:debited|withdrawn)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern CREDIT_RE = Pattern.compile("\\bcredited\\b", Pattern.CASE_INSENSITIVE);

    private static final Pattern OTP_OR_SECRET = Pattern.compile(
        "\\b(otp|one[\\s-]?time\\s*password|passcode|mpin|upi\\s*pin|atm\\s*pin|cvv|secret\\s*code|verification\\s*code|login\\s*code|do\\s+not\\s+share)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern MANDATE_NOTICE = Pattern.compile(
        "\\b(upcoming\\s+mandate|mandate\\s+is\\s+set|will\\s+be\\s+(?:dr|debited)|auto[-\\s]?debit\\s+reminder|pre[-\\s]?debit\\s+notif|if\\s+mandate\\s+is\\s+paused|mandate\\s+(?:created|modified|paused|revoked|cancelled))\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern COLLECT_REQUEST = Pattern.compile(
        "\\b(has\\s+requested\\s+(?:rs\\.?|inr|\\u20B9)|collect\\s+request|approve\\s+(?:the\\s+)?request|payment\\s+request)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern FAILED_PAYMENT = Pattern.compile(
        "\\b(failed|declined|unsuccessful|rejected|insufficient\\s+(?:bal|balance|funds)|could\\s+not\\s+be\\s+processed|not\\s+completed|timed\\s*out|unable\\s+to\\s+process)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern REFUND_HINT = Pattern.compile(
        "\\b(refund|refunded|cashback|reversal|reversed|chargeback)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern FAILED_REFUND = Pattern.compile(
        "\\b(refund\\s+failed|reversal\\s+failed)\\b",
        Pattern.CASE_INSENSITIVE);

    private static final Pattern ACCOUNT_RE = Pattern.compile(
        "\\bA/c\\s*(?:No\\.?\\s*)?([0-9Xx*]*\\d{4})\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern AMOUNT_AFTER = Pattern.compile(
        "\\b(?:debited|credited|withdrawn)\\s*(?:by|with|for|of)?\\s*(?:Rs\\.?|INR|\\u20B9)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern AMOUNT_BEFORE = Pattern.compile(
        "(?:Rs\\.?|INR|\\u20B9)\\s*([0-9,]+(?:\\.[0-9]{1,2})?)\\s+(?:has\\s+been\\s+|is\\s+)?(?:debited|credited|withdrawn)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern REF_RE = Pattern.compile(
        "\\b(?:Ref(?:erence|\\.)?(?:\\s*No\\.?)?|UTR(?:\\s*No\\.?)?|RRN)[:\\s.-]*([A-Za-z0-9]{6,32})\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern BAL_RE = Pattern.compile(
        "\\b(?:Total\\s+Bal|Clr\\s+Bal|Avl\\s+Bal|Avail\\s+Bal|Bal)[:\\s]*(?:Rs\\.?|INR|\\u20B9)?\\s*([0-9,]+(?:\\.[0-9]{1,2})?)",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern DATE_RE = Pattern.compile(
        "\\bon\\s+(\\d{8}|\\d{2}[-/]\\d{2}[-/]\\d{2,4})\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern FROM_PARTY = Pattern.compile(
        "\\bfrom\\s+(.+?)(?=\\s+(?:via\\s+Ref|with\\s+Ref|Ref\\s*No|Total\\s+Bal|Clr\\s+Bal|Avl\\s+Bal|-CBoI|\\.\\s*-CBoI|$))",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern TO_PARTY = Pattern.compile(
        "\\b(?:to|towards|at)\\s+(.+?)(?=\\s+(?:via\\s+Ref|with\\s+Ref|Ref\\s*No|Total\\s+Bal|Clr\\s+Bal|Avl\\s+Bal|-CBoI|\\.\\s*-CBoI|$))",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern LONG_DIGITS = Pattern.compile("\\b\\d{13,19}\\b");

    private BankSmsParser() {}

    static JSONObject parse(String sender, String body, long receivedAtMs, String expectedAccountTail) {
        String text = cleanText(body, 600);
        if (text.isEmpty()) return null;

        String senderUpper = sender == null ? "" : sender.toUpperCase(Locale.ROOT);
        boolean senderCbi = CBI_SENDER.matcher(senderUpper).find();
        boolean bodyCbi = CBI_BODY.matcher(text).find();
        if (!senderUpper.isEmpty() && !senderCbi && !bodyCbi) return null;
        if (senderUpper.isEmpty() && !bodyCbi) return null;
        if (SBI_MARKER.matcher(senderUpper + " " + text).find()) return null;

        boolean isDebit = DEBIT_RE.matcher(text).find();
        boolean isCredit = CREDIT_RE.matcher(text).find();
        if (isDebit == isCredit) return null;
        String direction = isDebit ? "out" : "in";

        if (shouldIgnore(text, direction)) return null;

        String extractedTail = null;
        Matcher acct = ACCOUNT_RE.matcher(text);
        if (acct.find()) {
            String rawAcct = acct.group(1);
            if (rawAcct.length() >= 4) extractedTail = rawAcct.substring(rawAcct.length() - 4);
        }
        String filterTail = expectedAccountTail == null ? "" : expectedAccountTail.replaceAll("\\D", "");
        if (filterTail.length() >= 4) filterTail = filterTail.substring(filterTail.length() - 4);
        if (!filterTail.isEmpty() && !filterTail.equals(extractedTail)) return null;

        Matcher amt = AMOUNT_AFTER.matcher(text);
        if (!amt.find()) {
            amt = AMOUNT_BEFORE.matcher(text);
            if (!amt.find()) return null;
        }
        double amount = parseRupees(amt.group(1));
        if (!Double.isFinite(amount) || amount <= 0.0) return null;

        String reference = null;
        Matcher ref = REF_RE.matcher(text);
        if (ref.find()) reference = ref.group(1).replaceAll("[.,]+$", "");

        Double balance = null;
        Matcher bal = BAL_RE.matcher(text);
        if (bal.find()) {
            double parsedBal = parseRupees(bal.group(1));
            if (Double.isFinite(parsedBal) && parsedBal >= 0.0) balance = parsedBal;
        }

        long ts = receivedAtMs > 0 ? receivedAtMs : System.currentTimeMillis();
        LocalDate istToday = LocalDate.now(IST);
        LocalDate fallbackDate = Instant.ofEpochMilli(ts).atZone(IST).toLocalDate();
        if (fallbackDate.isAfter(istToday)) fallbackDate = istToday;
        String date = fallbackDate.toString();
        Matcher dm = DATE_RE.matcher(text);
        if (dm.find()) date = parseSmsDate(dm.group(1), fallbackDate, istToday);

        boolean isUpi = Pattern.compile("\\bUPI\\b", Pattern.CASE_INSENSITIVE).matcher(text).find();
        boolean isImps = Pattern.compile("\\bIMPS\\b", Pattern.CASE_INSENSITIVE).matcher(text).find();
        boolean isNeft = Pattern.compile("\\bNEFT\\b", Pattern.CASE_INSENSITIVE).matcher(text).find();
        boolean isAtm = Pattern.compile("\\bATM\\b", Pattern.CASE_INSENSITIVE).matcher(text).find();

        String party = null;
        Matcher pm = "in".equals(direction) ? FROM_PARTY.matcher(text) : TO_PARTY.matcher(text);
        if (pm.find()) {
            party = cleanText(pm.group(1).replaceAll("[.\\s-]+$", ""), 80);
            if (party.isEmpty()) party = null;
        }

        String description;
        if (party != null) {
            String prefix = isUpi ? "UPI" : isImps ? "IMPS" : isNeft ? "NEFT" : "Bank";
            description = prefix + ("in".equals(direction) ? " from " : " to ") + party;
        } else if (isUpi) {
            description = "in".equals(direction) ? "UPI credit" : "UPI debit";
        } else if (isAtm) {
            description = "ATM withdrawal";
        } else if (isImps) {
            description = "in".equals(direction) ? "IMPS credit" : "IMPS debit";
        } else if (isNeft) {
            description = "in".equals(direction) ? "NEFT credit" : "NEFT debit";
        } else {
            description = "in".equals(direction) ? "Bank credit" : "Bank debit";
        }

        String externalId;
        if (reference != null && !reference.isEmpty()) {
            externalId = "cbi:" + direction + ":" + reference;
        } else {
            long amountPaise = Math.round(amount * 100.0);
            String balPart = balance == null ? "" : String.valueOf(Math.round(balance * 100.0));
            String seed = (extractedTail != null ? extractedTail : "cbi") + "|" + direction + "|"
                + amountPaise + "|" + date + "|" + (ts / 60000L) + "|" + balPart;
            externalId = "cbi:hash:" + sha256Hex(seed).substring(0, 24);
        }

        try {
            JSONObject out = new JSONObject();
            out.put("amount", amount);
            out.put("direction", direction);
            out.put("description", cleanText(description, 120));
            out.put("date", date);
            out.put("externalId", externalId);
            if (reference != null) out.put("reference", reference);
            if (extractedTail != null) out.put("accountTail", extractedTail);
            if (balance != null) out.put("balance", balance);
            out.put("source", "sms");
            out.put("rawSnippet", maskLongDigits(cleanText(text, 220)));
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean shouldIgnore(String text, String direction) {
        if (OTP_OR_SECRET.matcher(text).find()) return true;
        if (MANDATE_NOTICE.matcher(text).find()) return true;
        if (COLLECT_REQUEST.matcher(text).find()) return true;
        if (FAILED_PAYMENT.matcher(text).find()) {
            boolean reversalCredit = "in".equals(direction)
                && REFUND_HINT.matcher(text).find()
                && !FAILED_REFUND.matcher(text).find();
            if (!reversalCredit) return true;
        }
        return false;
    }

    private static double parseRupees(String raw) {
        if (raw == null) return Double.NaN;
        try {
            return Double.parseDouble(raw.replace(",", "").trim());
        } catch (NumberFormatException e) {
            return Double.NaN;
        }
    }

    private static String parseSmsDate(String raw, LocalDate fallback, LocalDate istToday) {
        if (raw == null || raw.isEmpty()) return fallback.toString();
        try {
            int d, m, y;
            if (raw.matches("\\d{8}")) {
                d = Integer.parseInt(raw.substring(0, 2));
                m = Integer.parseInt(raw.substring(2, 4));
                y = Integer.parseInt(raw.substring(4, 8));
            } else {
                String[] parts = raw.split("[-/]");
                if (parts.length != 3) return fallback.toString();
                d = Integer.parseInt(parts[0]);
                m = Integer.parseInt(parts[1]);
                y = Integer.parseInt(parts[2]);
                if (parts[2].length() == 2) y += 2000;
            }
            LocalDate parsed = LocalDate.of(y, m, d);
            if (parsed.isAfter(istToday)) return fallback.toString();
            return parsed.toString();
        } catch (Exception e) {
            return fallback.toString();
        }
    }

    private static String cleanText(String value, int maxLen) {
        if (value == null) return "";
        String collapsed = value.replaceAll("[\\u0000-\\u001f\\u007f]+", " ").replaceAll("\\s+", " ").trim();
        return collapsed.length() > maxLen ? collapsed.substring(0, maxLen) : collapsed;
    }

    private static String maskLongDigits(String text) {
        Matcher m = LONG_DIGITS.matcher(text);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            String digits = m.group();
            m.appendReplacement(sb, "XXXX" + digits.substring(digits.length() - 4));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    private static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(hash.length * 2);
            for (byte b : hash) {
                sb.append(Character.forDigit((b >> 4) & 0xF, 16));
                sb.append(Character.forDigit(b & 0xF, 16));
            }
            return sb.toString();
        } catch (Exception e) {
            return String.valueOf(Math.abs(input.hashCode()));
        }
    }
}

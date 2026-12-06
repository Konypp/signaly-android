package cz.petr.signaly;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;

/** Projde sledované páry, spočítá signály a pošle upozornění na nové. */
public final class Scanner {
    static final String PREFS = "signaly", CHANNEL = "signals", CH_ALARM = "alarms";
    static final int SUMMARY_ID = 7001;
    static final String BYBIT = "https://api.bybit.com";
    private static final Object LOCK = new Object();

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    /** Stáhne URL z api.bybit.com (jen veřejná tržní data). */
    static byte[] get(String path) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(BYBIT + path).openConnection();
        con.setConnectTimeout(15000);
        con.setReadTimeout(20000);
        con.setRequestProperty("User-Agent", "signaly-android/1.0");
        int code = con.getResponseCode();
        InputStream in = code >= 400 ? con.getErrorStream() : con.getInputStream();
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int r;
        while (in != null && (r = in.read(buf)) > 0) bo.write(buf, 0, r);
        con.disconnect();
        return bo.toByteArray();
    }

    static List<Signals.K> klines(String cat, String sym, String tf) throws Exception { return klines(cat, sym, tf, 400); }

    static List<Signals.K> klines(String cat, String sym, String tf, int limit) throws Exception {
        String body = new String(get("/v5/market/kline?category=" + cat + "&symbol=" + sym + "&interval=" + tf + "&limit=" + limit), "UTF-8");
        JSONObject j = new JSONObject(body);
        if (j.optInt("retCode", -1) != 0) throw new Exception(sym + ": " + j.optString("retMsg"));
        JSONArray list = j.getJSONObject("result").getJSONArray("list");
        List<Signals.K> k = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) {
            JSONArray r = list.getJSONArray(i);
            k.add(new Signals.K(Long.parseLong(r.getString(0)) / 1000, Double.parseDouble(r.getString(1)),
                    Double.parseDouble(r.getString(2)), Double.parseDouble(r.getString(3)), Double.parseDouble(r.getString(4))));
        }
        Collections.reverse(k);
        return k;
    }

    public static void run(Context ctx) {
        synchronized (LOCK) {
            SharedPreferences p = prefs(ctx);
            String lastError = "";
            try {
                JSONObject cfg = new JSONObject(p.getString("config", "{}"));
                JSONArray watch = cfg.optJSONArray("watch");
                JSONArray tfs = cfg.optJSONArray("tfs");
                boolean shorts = cfg.optBoolean("shorts", true);
                if (watch == null) watch = new JSONArray();
                if (tfs == null) tfs = new JSONArray().put("D");
                JSONObject seen = new JSONObject(p.getString("seen", "{}"));
                // automatické alarmy na vstupní cenu FVG (limit), platí jako setup: WAIT svíček
                boolean autoAlarm = cfg.optBoolean("autoAlarm", true);
                JSONArray autoAl = new JSONArray(p.getString("autoAlarms", "[]"));
                JSONArray log = new JSONArray(p.getString("log", "[]"));
                boolean first = !p.contains("seen");
                java.util.Map<String, java.util.LinkedHashSet<String>> newPairs = new java.util.LinkedHashMap<>();
                for (String h : new String[]{"s", "m", "l"}) newPairs.put(h, new java.util.LinkedHashSet<>());
                int newCount = 0; // první běh: jen zapamatovat, neposílat staré signály
                long now = System.currentTimeMillis();
                int errors = 0;
                for (int w = 0; w < watch.length(); w++) {
                    JSONObject it = watch.getJSONObject(w);
                    boolean bell = it.optBoolean("alerts", true); // zvoneček jen ztlumí upozornění, skenuje se vždy
                    String cat = it.getString("cat"), sym = it.getString("sym");
                    for (int f = 0; f < tfs.length(); f++) {
                        String tf = tfs.getString(f);
                        if (cat.equals("spot") && horizon(tf).equals("s")) continue; // spot: bez krátkodobých signálů
                        try {
                            for (Signals.Alert a : Signals.analyze(klines(cat, sym, tf))) {
                                if (a.isShort && (cat.equals("spot") || !shorts)) continue;
                                String key = cat + "|" + sym + "|" + tf + "|" + a.id + "|" + a.t;
                                if (seen.has(key)) continue;
                                seen.put(key, now);
                                if (first) continue;
                                String text = sym + " " + tfName(tf) + ": " + (cat.equals("spot") ? spotText(a.title) : a.title);
                                JSONObject e = new JSONObject().put("at", now).put("text", text).put("tested", a.tested)
                                        .put("cat", cat).put("sym", sym).put("tf", tf).put("h", horizon(tf)).put("id", a.id).put("t", a.t).put("muted", !bell);
                                JSONArray nl = new JSONArray().put(e);
                                for (int i = 0; i < Math.min(log.length(), 99); i++) nl.put(log.get(i));
                                log = nl;
                                if (bell) { newPairs.get(horizon(tf)).add(sym); newCount++; }
                                if (bell && autoAlarm && a.id.endsWith("-setup") && !Double.isNaN(a.price)) {
                                    boolean L = a.id.contains("-long-");
                                    long tfSec = tfSeconds(tf);
                                    autoAl.put(new JSONObject().put("id", "auto-" + Integer.toHexString(key.hashCode()) + "-" + now)
                                            .put("cat", cat).put("sym", sym).put("price", a.price).put("dir", L ? "below" : "above")
                                            .put("note", "Auto: vstup FVG " + (cat.equals("spot") ? "nákup" : (L ? "long" : "short")) + " " + tfName(tf))
                                            .put("created", now).put("expires", (a.t + (Signals.WAIT + 1) * tfSec) * 1000L).put("auto", true)
                                            .put("side", L ? "long" : "short").put("tf", tf).put("act", cat.equals("spot") ? (L ? "buy" : "sell") : (L ? "long" : "short")));
                                }
                            }
                        } catch (Exception ex) {
                            errors++;
                            lastError = ex.getMessage();
                        }
                        Thread.sleep(120);
                    }
                }
                // sweep 12h + BOS 1h: upozornění na vstup long na poslední uzavřené 1h svíčce
                if (cfg.optBoolean("sb", true)) {
                    for (int w = 0; w < watch.length(); w++) {
                        JSONObject it = watch.getJSONObject(w);
                        boolean bell = it.optBoolean("alerts", true);
                        String cat = it.getString("cat"), sym = it.getString("sym");
                        try {
                            List<Signals.K> k12 = klines(cat, sym, "720", 200), k1 = klines(cat, sym, "60", 300);
                            k12 = k12.subList(0, k12.size() - 1); k1 = k1.subList(0, k1.size() - 1);
                            List<Signals.SbTrade> tr = Signals.sweepBos(k12, k1);
                            Signals.SbTrade t = tr.isEmpty() ? null : tr.get(tr.size() - 1);
                            if (t != null && t.ei == k1.size() - 1) {
                                String key = cat + "|" + sym + "|60|sb-long-entry|" + t.et;
                                if (!seen.has(key)) {
                                    seen.put(key, now);
                                    if (!first) {
                                        String text = sym + " 1h: " + (cat.equals("spot") ? "KOUPIT" : "LONG") + " po sweepu 12h low (" + Signals.fmt(t.sweepLow) + ") a průrazu 1h struktury nad " + Signals.fmt(t.ref)
                                                + ". Vstup " + Signals.fmt(t.epx) + ", stop " + Signals.fmt(t.stop) + ", cíl " + Signals.fmt(t.target);
                                        JSONObject e = new JSONObject().put("at", now).put("text", text).put("tested", false)
                                                .put("cat", cat).put("sym", sym).put("tf", "60").put("h", "m").put("id", "sb-long-entry").put("t", t.et).put("muted", !bell);
                                        JSONArray nl = new JSONArray().put(e);
                                        for (int i = 0; i < Math.min(log.length(), 99); i++) nl.put(log.get(i));
                                        log = nl;
                                        if (bell) { newPairs.get("m").add(sym); newCount++; }
                                    }
                                }
                            }
                        } catch (Exception ex) { errors++; lastError = ex.getMessage(); }
                        Thread.sleep(120);
                    }
                }
                // vlastní alarmy na cenu: 5min svíčky od okamžiku nastavení
                JSONArray alarms0 = cfg.optJSONArray("alarms");
                JSONObject done = new JSONObject(p.getString("alarmsDone", "{}"));
                // sloučit alarmy z aplikace s automatickými (podle id), vypršelé automatické vynechat
                JSONArray alarms = new JSONArray();
                java.util.HashSet<String> ids = new java.util.HashSet<>();
                for (int a = 0; alarms0 != null && a < alarms0.length(); a++) { JSONObject al = alarms0.getJSONObject(a); ids.add(al.optString("id")); alarms.put(al); }
                JSONArray del = cfg.optJSONArray("autoDel");
                for (int a = 0; del != null && a < del.length(); a++) ids.add(del.optString(a));
                JSONArray autoKeep = new JSONArray();
                for (int a = 0; a < autoAl.length(); a++) {
                    JSONObject al = autoAl.getJSONObject(a);
                    if (now > al.optLong("expires", 0) + 86400000L) continue;
                    autoKeep.put(al);
                    if (!ids.contains(al.optString("id"))) alarms.put(al);
                }
                p.edit().putString("autoAlarms", autoKeep.toString()).apply();
                if (cfg.optBoolean("alarmsOff", false)) alarms = new JSONArray(); // uživatel vypnul všechny alarmy
                for (int a = 0; alarms != null && a < alarms.length(); a++) {
                    JSONObject al = alarms.getJSONObject(a);
                    String id = al.optString("id");
                    if (id.isEmpty() || done.has(id)) continue;
                    if (al.optLong("expires", 0) > 0 && now > al.optLong("expires", 0)) continue;
                    String cat = al.getString("cat"), sym = al.getString("sym");
                    double price = al.getDouble("price");
                    boolean above = "above".equals(al.optString("dir"));
                    long created = al.optLong("created", 0) / 1000 - 300;
                    try {
                        List<Signals.K> k = klines(cat, sym, "5", 48);
                        boolean hit = false;
                        for (Signals.K c : k) if (c.t >= created && (above ? c.h >= price : c.l <= price)) { hit = true; break; }
                        if (!hit) continue;
                        done.put(id, now);
                        String note = al.optString("note", "");
                        String act = al.optString("act", al.optBoolean("auto") ? (cat.equals("spot") ? "buy" : al.optString("side", "long")) : "");
                        String actName = act.equals("buy") ? "NÁKUP " : act.equals("sell") ? "PRODEJ " : act.equals("long") ? "LONG " : act.equals("short") ? "SHORT " : "";
                        String text = actName + sym + ": cena " + (above ? "nad " : "pod ") + Signals.fmt(price) + " (teď " + Signals.fmt(k.get(k.size() - 1).c) + ")"
                                + (note.isEmpty() ? "" : " · " + note);
                        JSONObject e = new JSONObject().put("at", now).put("text", text).put("tested", true)
                                .put("cat", cat).put("sym", sym).put("tf", "D").put("h", "a");
                        JSONArray nl = new JSONArray().put(e);
                        for (int i = 0; i < Math.min(log.length(), 99); i++) nl.put(log.get(i));
                        log = nl;
                        notify(ctx, CH_ALARM, ("alarm" + id).hashCode(), "Alarm " + actName + sym, text, cat, sym, "D", false);
                    } catch (Exception ex) {
                        errors++;
                        lastError = ex.getMessage();
                    }
                    Thread.sleep(120);
                }
                p.edit().putString("alarmsDone", done.toString()).apply();
                // signály: jedno souhrnné upozornění, podrobnosti v aplikaci (záložka Upozornění)
                if (newCount > 0) {
                    int unread = p.getInt("unread", 0) + newCount;
                    p.edit().putInt("unread", unread).apply();
                    StringBuilder sb = new StringBuilder();
                    String[][] names = {{"s", "Scalp"}, {"m", "Mid term"}, {"l", "Long term"}};
                    for (String[] hn : names) {
                        java.util.LinkedHashSet<String> ps = newPairs.get(hn[0]);
                        if (ps.isEmpty()) continue;
                        if (sb.length() > 0) sb.append(" · ");
                        sb.append(hn[1]).append(": ").append(android.text.TextUtils.join(", ", ps));
                    }
                    notify(ctx, CHANNEL, SUMMARY_ID, "Nové signály: " + unread, sb + ". Podrobnosti v aplikaci.", null, null, null, true);
                }
                for (Iterator<String> i = seen.keys(); i.hasNext(); ) {
                    String key = i.next();
                    if (now - seen.optLong(key) > 30L * 86400000L) i.remove();
                }
                p.edit().putString("seen", seen.toString()).putString("log", log.toString())
                        .putLong("lastScan", now).putString("lastError", errors > 0 ? errors + "× " + lastError : "").apply();
            } catch (Exception ex) {
                p.edit().putLong("lastScan", System.currentTimeMillis()).putString("lastError", String.valueOf(ex.getMessage())).apply();
            }
        }
    }

    /** Spot: jen nákup a prodej, bez slov long/short. */
    static String spotText(String t) {
        return t.replace("KOUPIT / LONG", "KOUPIT").replace("PRODAT / zavřít long", "PRODAT")
                .replace("LONG vstup na FVG za", "KOUPENO na FVG za").replace("FVG long uzavřen", "PRODAT: FVG obchod uzavřen")
                .replace("limit buy", "limitní nákup");
    }

    static long tfSeconds(String tf) {
        switch (tf) {
            case "D": return 86400; case "W": return 604800;
            default: try { return Long.parseLong(tf) * 60; } catch (Exception e) { return 86400; }
        }
    }

    /** Horizont obchodu: s = scalp (15m, 1h), m = mid term (4h, 12h), l = long term (1D, 1T). */
    static String horizon(String tf) {
        switch (tf) {
            case "15": case "60": return "s";
            case "240": case "720": return "m";
            default: return "l";
        }
    }

        static String tfName(String tf) {
        switch (tf) {
            case "D": return "1D";
            case "W": return "1T";
            case "720": return "12h";
            case "240": return "4h";
            case "60": return "1h";
            default: return tf + "m";
        }
    }

    static void ensureChannel(Context ctx) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Signály (souhrn)", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("Jedno souhrnné upozornění, že jsou nové signály");
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_ALARM) == null) {
            NotificationChannel ch = new NotificationChannel(CH_ALARM, "Cenové alarmy", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Vlastní alarmy na cenu");
            nm.createNotificationChannel(ch);
        }
    }

    static void clearSummary(Context ctx) {
        prefs(ctx).edit().putInt("unread", 0).apply();
        ctx.getSystemService(NotificationManager.class).cancel(SUMMARY_ID);
    }

    static boolean canNotify(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) return false;
        return ctx.getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    static void notify(Context ctx, String channel, int id, String title, String text, String cat, String sym, String tf, boolean toAlerts) {
        if (!canNotify(ctx)) return;
        ensureChannel(ctx);
        Intent open = new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (toAlerts) open.putExtra("view", "alerts");
        else open.putExtra("cat", cat).putExtra("sym", sym).putExtra("tf", tf);
        PendingIntent pi = PendingIntent.getActivity(ctx, id, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(ctx, channel)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(pi)
                .setAutoCancel(true)
                .build();
        ctx.getSystemService(NotificationManager.class).notify(id, n);
    }
}

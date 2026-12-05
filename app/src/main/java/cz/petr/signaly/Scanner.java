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
    static final String PREFS = "signaly", CHANNEL = "signals";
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
                JSONArray log = new JSONArray(p.getString("log", "[]"));
                boolean first = !p.contains("seen"); // první běh: jen zapamatovat, neposílat staré signály
                long now = System.currentTimeMillis();
                int errors = 0;
                for (int w = 0; w < watch.length(); w++) {
                    JSONObject it = watch.getJSONObject(w);
                    if (!it.optBoolean("alerts", true)) continue;
                    String cat = it.getString("cat"), sym = it.getString("sym");
                    for (int f = 0; f < tfs.length(); f++) {
                        String tf = tfs.getString(f);
                        try {
                            for (Signals.Alert a : Signals.analyze(klines(cat, sym, tf))) {
                                if (a.isShort && (cat.equals("spot") || !shorts)) continue;
                                String key = cat + "|" + sym + "|" + tf + "|" + a.id + "|" + a.t;
                                if (seen.has(key)) continue;
                                seen.put(key, now);
                                if (first) continue;
                                String text = sym + " " + tfName(tf) + ": " + a.title;
                                JSONObject e = new JSONObject().put("at", now).put("text", text).put("tested", a.tested)
                                        .put("cat", cat).put("sym", sym).put("tf", tf);
                                JSONArray nl = new JSONArray().put(e);
                                for (int i = 0; i < Math.min(log.length(), 99); i++) nl.put(log.get(i));
                                log = nl;
                                notify(ctx, key.hashCode(), sym + " · " + a.strat + (a.tested ? "" : " (netestováno)"), text, cat, sym, tf);
                            }
                        } catch (Exception ex) {
                            errors++;
                            lastError = ex.getMessage();
                        }
                        Thread.sleep(120);
                    }
                }
                // vlastní alarmy na cenu: 5min svíčky od okamžiku nastavení
                JSONArray alarms = cfg.optJSONArray("alarms");
                JSONObject done = new JSONObject(p.getString("alarmsDone", "{}"));
                for (int a = 0; alarms != null && a < alarms.length(); a++) {
                    JSONObject al = alarms.getJSONObject(a);
                    String id = al.optString("id");
                    if (id.isEmpty() || done.has(id)) continue;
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
                        String text = sym + ": cena " + (above ? "nad " : "pod ") + Signals.fmt(price) + " (teď " + Signals.fmt(k.get(k.size() - 1).c) + ")"
                                + (note.isEmpty() ? "" : " · " + note);
                        JSONObject e = new JSONObject().put("at", now).put("text", text).put("tested", true)
                                .put("cat", cat).put("sym", sym).put("tf", "D");
                        JSONArray nl = new JSONArray().put(e);
                        for (int i = 0; i < Math.min(log.length(), 99); i++) nl.put(log.get(i));
                        log = nl;
                        notify(ctx, ("alarm" + id).hashCode(), "Alarm " + sym, text, cat, sym, "D");
                    } catch (Exception ex) {
                        errors++;
                        lastError = ex.getMessage();
                    }
                    Thread.sleep(120);
                }
                p.edit().putString("alarmsDone", done.toString()).apply();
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
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Obchodní signály", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Nové signály na sledovaných párech");
            nm.createNotificationChannel(ch);
        }
    }

    static boolean canNotify(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) return false;
        return ctx.getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    static void notify(Context ctx, int id, String title, String text, String cat, String sym, String tf) {
        if (!canNotify(ctx)) return;
        ensureChannel(ctx);
        Intent open = new Intent(ctx, MainActivity.class)
                .putExtra("cat", cat).putExtra("sym", sym).putExtra("tf", tf)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, id, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(ctx, CHANNEL)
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

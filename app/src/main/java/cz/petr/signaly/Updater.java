package cz.petr.signaly;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Kontrola nové verze v GitHub Releases. Najde novější APK, stáhne ho přes DownloadManager
 * a otevře instalaci (Android vyžaduje jedno klepnutí na „Instalovat“).
 * Funguje jen pro veřejný repozitář (telefon se ke GitHubu nepřihlašuje).
 */
public final class Updater {
    static final String REPO = "Konypp/signaly-android";

    static long currentCode(Context ctx) {
        try {
            return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).getLongVersionCode();
        } catch (Exception e) { return 0; }
    }

    static String currentName(Context ctx) {
        try { return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
    }

    /** Vrací JSON: {current, currentName, latest, latestName, url, notes, error}. */
    static JSONObject check(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            out.put("current", currentCode(ctx)).put("currentName", currentName(ctx));
            HttpURLConnection con = (HttpURLConnection) new URL("https://api.github.com/repos/" + REPO + "/releases/latest").openConnection();
            con.setRequestProperty("Accept", "application/vnd.github+json");
            con.setRequestProperty("User-Agent", "signaly-android");
            con.setConnectTimeout(15000);
            con.setReadTimeout(20000);
            int code = con.getResponseCode();
            if (code == 404) { out.put("error", "private"); return out; }
            if (code != 200) { out.put("error", "HTTP " + code); return out; }
            InputStream in = con.getInputStream();
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int r;
            while ((r = in.read(buf)) > 0) bo.write(buf, 0, r);
            con.disconnect();
            JSONObject rel = new JSONObject(bo.toString("UTF-8"));
            String tag = rel.optString("tag_name", "");
            long latest = 0;
            try { latest = Long.parseLong(tag.substring(tag.lastIndexOf('.') + 1)); } catch (Exception ignored) { }
            JSONArray assets = rel.optJSONArray("assets");
            String url = "";
            for (int i = 0; assets != null && i < assets.length(); i++) {
                String u = assets.getJSONObject(i).optString("browser_download_url");
                if (u.endsWith(".apk")) { url = u; break; }
            }
            out.put("latest", latest).put("latestName", tag.replaceFirst("^v", "")).put("url", url).put("notes", rel.optString("body", ""));
        } catch (Exception e) {
            try { out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) { }
        }
        return out;
    }

    /** Stáhne APK a po dokončení otevře instalaci. */
    static void downloadAndInstall(Context ctx, String url, String name) {
        if (!ctx.getPackageManager().canRequestPackageInstalls()) {
            ctx.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return;
        }
        DownloadManager dm = ctx.getSystemService(DownloadManager.class);
        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url))
                .setTitle("Signály " + name)
                .setMimeType("application/vnd.android.package-archive")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                .setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, "signaly-" + name + ".apk");
        final long id = dm.enqueue(req);
        final Context app = ctx.getApplicationContext();
        BroadcastReceiver rcv = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                if (i.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return;
                try { app.unregisterReceiver(this); } catch (Exception ignored) { }
                Uri uri = dm.getUriForDownloadedFile(id);
                if (uri == null) return;
                app.startActivity(new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK));
            }
        };
        IntentFilter f = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(rcv, f, Context.RECEIVER_EXPORTED);
        else app.registerReceiver(rcv, f);
    }

    /** Z kontroly na pozadí: jednou za 6 h, upozornění jen jednou na každou novou verzi. */
    static void backgroundCheck(Context ctx) {
        android.content.SharedPreferences p = Scanner.prefs(ctx);
        long now = System.currentTimeMillis();
        if (now - p.getLong("updChecked", 0) < 6 * 3600 * 1000L) return;
        p.edit().putLong("updChecked", now).apply();
        JSONObject r = check(ctx);
        long latest = r.optLong("latest", 0);
        if (latest > currentCode(ctx) && !r.optString("url").isEmpty() && p.getLong("updNotified", 0) < latest) {
            p.edit().putLong("updNotified", latest).apply();
            Scanner.notify(ctx, Scanner.CHANNEL, 7002, "Nová verze Signálů " + r.optString("latestName"),
                    "Klepni a v záložce Upozornění dej Aktualizovat.", null, null, null, true);
        }
    }
}

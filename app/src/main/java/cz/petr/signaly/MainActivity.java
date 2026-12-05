package cz.petr.signaly;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Zobrazuje webové rozhraní z assets/web. Stránka běží na https://appassets.androidplatform.net,
 * dotazy na /bybit/... vyřizuje aplikace sama (proto prohlížeč neřeší CORS).
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    private WebView web;
    private boolean loaded = false;
    private Intent pendingOpen;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setStatusBarColor(Color.rgb(14, 17, 22));
        getWindow().setNavigationBarColor(Color.rgb(11, 14, 18));
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(14, 17, 22));
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                String path = u.getPath() == null ? "/" : u.getPath();
                Map<String, String> h = new HashMap<>();
                h.put("Cache-Control", "no-store");
                try {
                    if (path.startsWith("/bybit/v5/market/")) {
                        String q = u.getEncodedQuery();
                        byte[] body = Scanner.get(path.substring("/bybit".length()) + (q != null ? "?" + q : ""));
                        return new WebResourceResponse("application/json", "utf-8", 200, "OK", h, new ByteArrayInputStream(body));
                    }
                    if (path.equals("/")) path = "/index.html";
                    InputStream in = getAssets().open("web" + path);
                    return new WebResourceResponse(mime(path), "utf-8", 200, "OK", h, in);
                } catch (Exception e) {
                    String msg = "{\"retCode\":-1,\"retMsg\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
                    return new WebResourceResponse("application/json", "utf-8", 502, "Error", h, new ByteArrayInputStream(msg.getBytes()));
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                if (HOST.equals(req.getUrl().getHost())) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl()));
                return true;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                loaded = true;
                if (pendingOpen != null) { openFrom(pendingOpen); pendingOpen = null; }
            }
        });
        web.loadUrl("https://" + HOST + "/index.html");
        ScanJob.schedule(this);
        if (Build.VERSION.SDK_INT >= 33 && !Scanner.canNotify(this)) requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
        if (getIntent() != null && (getIntent().hasExtra("sym") || getIntent().hasExtra("view"))) pendingOpen = getIntent();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.hasExtra("sym") || intent.hasExtra("view")) { if (loaded) openFrom(intent); else pendingOpen = intent; }
    }

    private void openFrom(Intent i) {
        if (i.hasExtra("view")) { web.evaluateJavascript("window.openAlerts && openAlerts()", null); return; }
        String js = "window.openPair && openPair(" + JSONObject.quote(i.getStringExtra("cat")) + "," + JSONObject.quote(i.getStringExtra("sym"))
                + "," + JSONObject.quote(i.getStringExtra("tf")) + ")";
        web.evaluateJavascript(js, null);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("window.goBack ? goBack() : false", r -> { if (!"true".equals(r)) finish(); });
    }

    private static String mime(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    /** Most pro JavaScript (window.Native). */
    class Bridge {
        @JavascriptInterface
        public void saveConfig(String json) { Scanner.prefs(MainActivity.this).edit().putString("config", json).apply(); }

        @JavascriptInterface
        public String getLog() { return Scanner.prefs(MainActivity.this).getString("log", "[]"); }

        @JavascriptInterface
        public String getStatus() {
            SharedPreferences p = Scanner.prefs(MainActivity.this);
            try {
                return new JSONObject().put("lastScan", p.getLong("lastScan", 0)).put("lastError", p.getString("lastError", ""))
                        .put("notif", Scanner.canNotify(MainActivity.this))
                        .put("alarmsDone", new JSONObject(p.getString("alarmsDone", "{}")))
                        .put("autoAlarms", new org.json.JSONArray(p.getString("autoAlarms", "[]"))).toString();
            } catch (Exception e) { return "{}"; }
        }

        @JavascriptInterface
        public void checkUpdate() {
            new Thread(() -> {
                String r = Updater.check(getApplicationContext()).toString();
                ui.post(() -> web.evaluateJavascript("window.onUpdate && onUpdate(" + r + ")", null));
            }).start();
        }

        @JavascriptInterface
        public void installUpdate(String url, String name) {
            if (url == null || !url.startsWith("https://github.com/" + Updater.REPO + "/releases/download/")) return;
            ui.post(() -> Updater.downloadAndInstall(MainActivity.this, url, name));
        }

        @JavascriptInterface
        public String version() { return Updater.currentName(MainActivity.this); }

        @JavascriptInterface
        public void clearUnread() { Scanner.clearSummary(MainActivity.this); }

        @JavascriptInterface
        public void copyText(String text) {
            android.content.ClipboardManager cm = getSystemService(android.content.ClipboardManager.class);
            cm.setPrimaryClip(android.content.ClipData.newPlainText("Signály záloha", text));
        }

        @JavascriptInterface
        public void scanNow() {
            new Thread(() -> {
                Scanner.run(getApplicationContext());
                ui.post(() -> web.evaluateJavascript("window.onScanDone && onScanDone()", null));
            }).start();
        }

        @JavascriptInterface
        public void requestNotif() {
            ui.post(() -> {
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
                } else if (!Scanner.canNotify(MainActivity.this)) {
                    startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName()));
                }
            });
        }
    }
}

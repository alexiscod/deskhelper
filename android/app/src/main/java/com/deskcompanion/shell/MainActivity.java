package com.deskcompanion.shell;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.net.HttpURLConnection;
import java.net.URL;

/**
 * The shell. Full screen, always on, shows the Desk Companion page served by
 * the PC over USB. When the PC is not reachable it shows a local waiting page
 * and keeps probing until the link comes back.
 */
public class MainActivity extends Activity {

    static final String PAGE_URL = "http://localhost:8080/";
    static final String OFFLINE_URL = "file:///android_asset/offline.html";
    static final long PROBE_MS = 4000;

    private WebView web;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean showingOffline = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0E1420);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(true);

        web.addJavascriptInterface(new Shell(), "Shell");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                // Stay inside the companion page and the local waiting page.
                return !(url.startsWith(PAGE_URL) || url.startsWith("file:///android_asset/"));
            }
        });

        setContentView(web);
        loadPage();
    }

    private void loadPage() {
        showingOffline = false;
        web.loadUrl(PAGE_URL);
    }

    private void showOffline() {
        if (showingOffline) return;
        showingOffline = true;
        web.loadUrl(OFFLINE_URL);
        handler.postDelayed(this::probe, PROBE_MS);
    }

    /** Checks from a background thread whether the PC answers, then reloads. */
    private void probe() {
        if (!showingOffline) return;
        new Thread(() -> {
            boolean up = false;
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(PAGE_URL + "api/status").openConnection();
                c.setConnectTimeout(1500);
                c.setReadTimeout(1500);
                up = c.getResponseCode() == 200;
                c.disconnect();
            } catch (Exception ignored) {
                // not yet
            }
            final boolean ok = up;
            handler.post(() -> {
                if (!showingOffline) return;
                if (ok) loadPage();
                else handler.postDelayed(this::probe, PROBE_MS);
            });
        }).start();
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN);
        }
    }

    /** Back does nothing: the shell is the bottom of the stack. */
    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        // intentionally empty
    }

    /** Exposed to the page as window.Shell. */
    class Shell {
        @JavascriptInterface
        public void openSettings() {
            Intent i = new Intent(Settings.ACTION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        }

        @JavascriptInterface
        public void reload() {
            handler.post(MainActivity.this::loadPage);
        }

        @JavascriptInterface
        public boolean launch(String packageName) {
            Intent i = getPackageManager().getLaunchIntentForPackage(packageName);
            if (i == null) return false;
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return true;
        }

        @JavascriptInterface
        public String version() {
            return "shell/0.1";
        }
    }
}

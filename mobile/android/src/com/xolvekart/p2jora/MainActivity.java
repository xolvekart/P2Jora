package com.xolvekart.p2jora;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

import mobilecore.Mobilecore;

/**
 * P2Jora Android shell: starts the embedded Go LAN core + local UI server
 * (gomobile-bound mobilecore), then shows the Radar Field UI in a WebView.
 * Online rooms run in the WebView against https://p2jora.onrender.com;
 * nearby (LAN) rooms run in the Go core, wire-compatible with desktop.
 */
public class MainActivity extends Activity {
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private WifiManager.MulticastLock multicastLock;
    private PermissionRequest pendingPermission;
    private String startUrl;
    private static final int REQ_FILE = 41;
    private static final int REQ_CAMERA = 42;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Needed so UDP multicast/broadcast discovery is received on Wi-Fi.
        try {
            WifiManager wm = (WifiManager) getApplicationContext()
                    .getSystemService(WIFI_SERVICE);
            if (wm != null) {
                multicastLock = wm.createMulticastLock("p2jora-discovery");
                multicastLock.setReferenceCounted(false);
                multicastLock.acquire();
            }
        } catch (Exception ignored) { }

        String dataDir = getFilesDir().getAbsolutePath();
        String deviceName = Build.MODEL != null ? Build.MODEL : "Android phone";
        long port = Mobilecore.start(dataDir, deviceName);
        if (port <= 0) {
            Toast.makeText(this, "P2Jora core চালু হয়নি", Toast.LENGTH_LONG).show();
            port = 8977;
        }
        startUrl = "http://127.0.0.1:" + port + "/" + joinQuery(getIntent());

        web = new WebView(this);
        web.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        // Local UI is http on 127.0.0.1; online signaling is https.
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);

        web.addJavascriptInterface(new Bridge(), "P2JoraAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                String url = req.getUrl().toString();
                if (url.startsWith("http://127.0.0.1") || url.startsWith("blob:")) {
                    return false;
                }
                // Join links open inside the app UI instead of the browser.
                Uri u = req.getUrl();
                String online = u.getQueryParameter("online");
                String join = u.getQueryParameter("join");
                if (online != null || join != null) {
                    String q = online != null ? "?online=" + Uri.encode(online)
                            : "?join=" + Uri.encode(join);
                    v.loadUrl(startUrl.split("\\?")[0] + q);
                    return true;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                // Route blob: downloads (online received files) to Android,
                // since WebView cannot download blob URLs by itself.
                v.evaluateJavascript(
                    "(function(){if(window.__p2joraDl)return;window.__p2joraDl=1;"
                    + "document.addEventListener('click',function(e){"
                    + "var a=e.target.closest&&e.target.closest('a[download]');"
                    + "if(!a||!a.href.startsWith('blob:'))return;"
                    + "e.preventDefault();"
                    + "fetch(a.href).then(r=>r.blob()).then(b=>{var fr=new FileReader();"
                    + "fr.onload=function(){P2JoraAndroid.saveBase64(a.download||'file',"
                    + "b.type||'application/octet-stream',fr.result.split(',')[1]);};"
                    + "fr.readAsDataURL(b);});},true);})();", null);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb,
                                             FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(i, REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest req) {
                // Camera for QR scan (getUserMedia in the UI).
                for (String r : req.getResources()) {
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                        if (checkSelfPermission(Manifest.permission.CAMERA)
                                == PackageManager.PERMISSION_GRANTED) {
                            req.grant(req.getResources());
                        } else {
                            pendingPermission = req;
                            requestPermissions(
                                    new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                        }
                        return;
                    }
                }
                req.deny();
            }
        });
        web.setDownloadListener((url, ua, cd, mime, len) -> downloadHttp(url, cd, mime));

        setContentView(web);
        web.loadUrl(startUrl);
    }

    private String joinQuery(Intent intent) {
        if (intent == null || intent.getData() == null) return "";
        Uri u = intent.getData();
        String online = u.getQueryParameter("online");
        if (online != null) return "?online=" + Uri.encode(online);
        String join = u.getQueryParameter("join");
        if (join != null) return "?join=" + Uri.encode(join);
        return "";
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String q = joinQuery(intent);
        if (!q.isEmpty() && web != null) {
            web.loadUrl(startUrl.split("\\?")[0] + q);
        }
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_FILE && fileCallback != null) {
            Uri[] uris = null;
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    uris = new Uri[n];
                    for (int i = 0; i < n; i++) {
                        uris[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    uris = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(uris);
            fileCallback = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] grants) {
        super.onRequestPermissionsResult(req, perms, grants);
        if (req == REQ_CAMERA && pendingPermission != null) {
            if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) {
                pendingPermission.grant(pendingPermission.getResources());
            } else {
                pendingPermission.deny();
            }
            pendingPermission = null;
        }
    }

    /** Save bytes into the public Downloads collection (API 29+), else app files. */
    private void saveToDownloads(String name, String mime, byte[] bytes) {
        String safe = name.replaceAll("[/\\\\:*?\"<>|]", "_");
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                cv.put(MediaStore.Downloads.RELATIVE_PATH,
                        Environment.DIRECTORY_DOWNLOADS + "/P2Jora");
                Uri uri = getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri == null) throw new Exception("mediastore null");
                try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                    os.write(bytes);
                }
            } else {
                File dir = new File(getExternalFilesDir(
                        Environment.DIRECTORY_DOWNLOADS), "P2Jora");
                dir.mkdirs();
                try (FileOutputStream os = new FileOutputStream(new File(dir, safe))) {
                    os.write(bytes);
                }
            }
            runOnUiThread(() -> Toast.makeText(this,
                    "Downloads/P2Jora-তে save হয়েছে: " + safe, Toast.LENGTH_LONG).show());
        } catch (Exception e) {
            runOnUiThread(() -> Toast.makeText(this,
                    "Save হয়নি: " + e.getMessage(), Toast.LENGTH_LONG).show());
        }
    }

    /** LAN received files: /api/download/<id> from the local Go server. */
    private void downloadHttp(String url, String contentDisposition, String mime) {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                String name = "file";
                if (contentDisposition != null) {
                    int i = contentDisposition.indexOf("filename=");
                    if (i >= 0) {
                        name = contentDisposition.substring(i + 9)
                                .replace("\"", "").trim();
                    }
                }
                try (InputStream in = c.getInputStream()) {
                    java.io.ByteArrayOutputStream bos =
                            new java.io.ByteArrayOutputStream();
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    saveToDownloads(name, mime != null ? mime
                            : "application/octet-stream", bos.toByteArray());
                }
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this,
                        "Download হয়নি: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }).start();
    }

    public class Bridge {
        @JavascriptInterface
        public void saveBase64(String name, String mime, String b64) {
            new Thread(() -> saveToDownloads(name, mime,
                    Base64.decode(b64, Base64.DEFAULT))).start();
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (multicastLock != null && multicastLock.isHeld()) {
            multicastLock.release();
        }
        Mobilecore.stop();
        super.onDestroy();
    }
}

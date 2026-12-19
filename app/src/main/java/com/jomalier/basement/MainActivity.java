package com.jomalier.basement;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentValues;
import android.os.Build;
import android.os.Environment;
import android.widget.Toast;
import java.io.FileOutputStream;
import java.io.OutputStream;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Parcelable;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;

/** Hosts the Basement inventory web app from the APK, with camera photos and on-device text reading. */
public class MainActivity extends Activity {
    private static final int REQ_FILE = 42;
    private static final String HOME = "https://appassets.androidplatform.net/assets/www/index.html";
    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private File camFile;
    private Uri camUri;
    private TextRecognizer reader;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#151514"));

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setTextZoom(100);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if ("appassets.androidplatform.net".equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });

        // Photo buttons: "Camera" opens the camera directly, "Gallery" lets you pick one or more photos.
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                camFile = null;
                camUri = null;
                boolean images = true;
                String[] acc = params.getAcceptTypes();
                if (acc != null && acc.length > 0 && acc[0] != null && !acc[0].isEmpty()) {
                    images = false;
                    for (String a : acc) if (a != null && a.startsWith("image")) images = true;
                }
                if (!images) {
                    Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("*/*");
                    try { startActivityForResult(Intent.createChooser(pick, "Open inventory file"), REQ_FILE); }
                    catch (Exception e) { fileCb = null; return false; }
                    return true;
                }
                Intent cam = null;
                try {
                    File dir = new File(getCacheDir(), "cam");
                    if (!dir.exists()) dir.mkdirs();
                    camFile = new File(dir, "photo_" + System.currentTimeMillis() + ".jpg");
                    camUri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", camFile);
                    cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    cam.putExtra(MediaStore.EXTRA_OUTPUT, camUri);
                    cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception e) { cam = null; camFile = null; camUri = null; }

                Intent start;
                if (params.isCaptureEnabled() && cam != null) {
                    start = cam;
                } else {
                    Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("image/*");
                    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    start = Intent.createChooser(pick, "Add photos");
                    if (cam != null) start.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Parcelable[]{cam});
                }
                try { startActivityForResult(start, REQ_FILE); }
                catch (Exception e) { fileCb = null; return false; }
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "Android");
        setContentView(web);

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(HOME);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(function(){return window.__back?window.__back():'exit';})()",
                value -> { if (value == null || value.contains("exit")) MainActivity.super.onBackPressed(); });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE || fileCb == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK) {
            ArrayList<Uri> list = new ArrayList<>();
            if (data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) { for (int k = 0; k < clip.getItemCount(); k++) list.add(clip.getItemAt(k).getUri()); }
                else if (data.getData() != null) list.add(data.getData());
            }
            if (list.isEmpty() && camFile != null && camFile.exists() && camFile.length() > 0) list.add(camUri);
            if (!list.isEmpty()) result = list.toArray(new Uri[0]);
        }
        fileCb.onReceiveValue(result);
        fileCb = null;
    }

    private void send(String id, String text, String err) {
        final String js = "window.__ocr&&window.__ocr(" + JSONObject.quote(id) + "," + JSONObject.quote(text == null ? "" : text) + "," + JSONObject.quote(err == null ? "" : err) + ")";
        web.post(() -> web.evaluateJavascript(js, null));
    }

    private class Bridge {
        @JavascriptInterface
        public boolean canRead() { return true; }

        /** Opens the phone's share menu (Gmail, Quick Share, Drive, WhatsApp...) with a file the app made. */
        @JavascriptInterface
        public void shareFile(final String name, final String mime, final String base64) {
            runOnUiThread(() -> {
                try {
                    File dir = new File(getCacheDir(), "share");
                    if (!dir.exists()) dir.mkdirs();
                    File f = new File(dir, name.replaceAll("[^A-Za-z0-9._ -]", "_"));
                    try (FileOutputStream out = new FileOutputStream(f)) { out.write(Base64.decode(base64, Base64.DEFAULT)); }
                    Uri u = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", f);
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType(mime);
                    i.putExtra(Intent.EXTRA_STREAM, u);
                    i.putExtra(Intent.EXTRA_SUBJECT, name);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(i, "Send inventory file"));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Could not share the file", Toast.LENGTH_LONG).show();
                }
            });
        }

        /** Saves a file into the phone's Downloads folder. Returns false if this Android version can't. */
        @JavascriptInterface
        public boolean saveFile(final String name, final String mime, final String base64) {
            if (Build.VERSION.SDK_INT < 29) return false;
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) return false;
                try (OutputStream out = getContentResolver().openOutputStream(u)) { out.write(Base64.decode(base64, Base64.DEFAULT)); }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** Reads the text in a photo on the phone itself (free, works offline). */
        @JavascriptInterface
        public void readText(final String id, final String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bmp == null) { send(id, "", "Could not open the photo."); return; }
                if (reader == null) reader = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS);
                reader.process(InputImage.fromBitmap(bmp, 0))
                        .addOnSuccessListener(t -> send(id, t.getText(), ""))
                        .addOnFailureListener(e -> send(id, "", String.valueOf(e.getMessage())));
            } catch (Exception e) {
                send(id, "", String.valueOf(e.getMessage()));
            }
        }
    }
}

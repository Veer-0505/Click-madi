package com.clickmadi.kiosk;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {

    public static final String DEFAULT_URL = "https://ais-pre-msjr7vec2ondvsqfjvvhp7-359055398684.asia-northeast1.run.app";
    public static final String PREF_NAME = "clickmadi_prefs";
    public static final String KEY_SERVER_URL = "server_url";
    private static final int PERMISSION_REQ_CODE = 1001;

    private WebView mWebView;
    private ProgressBar mProgressBar;
    private LinearLayout mErrorLayout;
    private TextView mErrorText;
    private FrameLayout mRootLayout;
    private long mLastBackPressTime = 0;
    private int mBackPressCount = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // ATM-grade Kiosk window flags: keep screen on, full screen, show when locked, dismiss keyguard
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON |
                WindowManager.LayoutParams.FLAG_FULLSCREEN |
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD |
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON |
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN |
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS);

        applyImmersiveMode();

        buildUi();

        checkCameraPermissions();

        loadKioskApp();
    }

    private void applyImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            View decorView = getWindow().getDecorView();
            int uiOptions = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            decorView.setSystemUiVisibility(uiOptions);
            decorView.setOnSystemUiVisibilityChangeListener(new View.OnSystemUiVisibilityChangeListener() {
                @Override
                public void onSystemUiVisibilityChange(int visibility) {
                    applyImmersiveMode();
                }
            });
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveMode();
            // Try to pin task if supported (Screen Pinning / Lock Task)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                try {
                    startLockTask();
                } catch (Exception e) {
                    // Ignore if not device owner
                }
            }
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int keyCode = event.getKeyCode();
        // Intercept and lock down ATM-grade hardware keys (Home, Recents, Menu, Back, Volume/Power where possible)
        if (keyCode == KeyEvent.KEYCODE_HOME ||
            keyCode == KeyEvent.KEYCODE_APP_SWITCH ||
            keyCode == KeyEvent.KEYCODE_MENU ||
            keyCode == KeyEvent.KEYCODE_SEARCH) {
            return true; // Consume and block escape
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_UP) {
            onBackPressed();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    private void buildUi() {
        mRootLayout = new FrameLayout(this);
        mRootLayout.setBackgroundColor(Color.parseColor("#141311"));
        mRootLayout.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // WebView fitted entirely to screen
        mWebView = new WebView(this);
        mWebView.setBackgroundColor(Color.parseColor("#141311"));
        FrameLayout.LayoutParams webParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT);
        mWebView.setLayoutParams(webParams);

        configureWebView(mWebView);
        mRootLayout.addView(mWebView);

        // Progress bar
        mProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        mProgressBar.setIndeterminate(true);
        FrameLayout.LayoutParams progParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, 8);
        progParams.gravity = Gravity.TOP;
        mProgressBar.setLayoutParams(progParams);
        mProgressBar.setVisibility(View.VISIBLE);
        mRootLayout.addView(mProgressBar);

        // Error / Offline layout
        mErrorLayout = new LinearLayout(this);
        mErrorLayout.setOrientation(LinearLayout.VERTICAL);
        mErrorLayout.setGravity(Gravity.CENTER);
        mErrorLayout.setBackgroundColor(Color.parseColor("#141311"));
        mErrorLayout.setVisibility(View.GONE);
        FrameLayout.LayoutParams errorParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT);
        mErrorLayout.setLayoutParams(errorParams);

        TextView brandTitle = new TextView(this);
        brandTitle.setText("CLICK MADI");
        brandTitle.setTextSize(26);
        brandTitle.setTextColor(Color.parseColor("#D4AF37"));
        brandTitle.setTypeface(null, android.graphics.Typeface.BOLD);
        mErrorLayout.addView(brandTitle);

        TextView subTitle = new TextView(this);
        subTitle.setText("ATM KIOSK MODE ACTIVE");
        subTitle.setTextSize(12);
        subTitle.setTextColor(Color.parseColor("#A1A1AA"));
        subTitle.setPadding(0, 4, 0, 24);
        mErrorLayout.addView(subTitle);

        mErrorText = new TextView(this);
        mErrorText.setText("Unable to connect to Photo Booth server.\nPlease verify your Wi-Fi or local network connection.");
        mErrorText.setTextSize(14);
        mErrorText.setTextColor(Color.parseColor("#E4E4E7"));
        mErrorText.setGravity(Gravity.CENTER);
        mErrorText.setPadding(32, 0, 32, 24);
        mErrorLayout.addView(mErrorText);

        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        btnRow.setGravity(Gravity.CENTER);

        Button retryBtn = new Button(this);
        retryBtn.setText("Retry Connection");
        retryBtn.setBackgroundColor(Color.parseColor("#D4AF37"));
        retryBtn.setTextColor(Color.parseColor("#141311"));
        retryBtn.setPadding(24, 12, 24, 12);
        retryBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                mErrorLayout.setVisibility(View.GONE);
                mProgressBar.setVisibility(View.VISIBLE);
                mWebView.reload();
            }
        });
        btnRow.addView(retryBtn);

        Button settingsBtn = new Button(this);
        settingsBtn.setText("Server Settings");
        settingsBtn.setBackgroundColor(Color.parseColor("#27272A"));
        settingsBtn.setTextColor(Color.parseColor("#E4E4E7"));
        settingsBtn.setPadding(24, 12, 24, 12);
        LinearLayout.LayoutParams btnParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        btnParams.leftMargin = 16;
        settingsBtn.setLayoutParams(btnParams);
        settingsBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                promptServerUrlDialog();
            }
        });
        btnRow.addView(settingsBtn);

        mErrorLayout.addView(btnRow);
        mRootLayout.addView(mErrorLayout);

        setContentView(mRootLayout);
    }

    private void configureWebView(WebView webView) {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAppCacheEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1) {
            settings.setMediaPlaybackRequiresUserGesture(false);
        }

        String defaultUa = settings.getUserAgentString();
        settings.setUserAgentString(defaultUa + " ClickMadiAtmKioskAndroid/2.0");

        webView.addJavascriptInterface(new KioskBridge(), "AndroidKiosk");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100) {
                    mProgressBar.setVisibility(View.GONE);
                } else {
                    mProgressBar.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            request.grant(request.getResources());
                        } catch (Exception e) {
                            e.printStackTrace();
                        }
                    }
                });
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                return super.onConsoleMessage(consoleMessage);
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return false;

                if (url.startsWith("upi://") || url.startsWith("phonepe://") ||
                    url.startsWith("gpay://") || url.startsWith("paytmmp://")) {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        startActivity(intent);
                        return true;
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "No UPI app found on device", Toast.LENGTH_SHORT).show();
                        return true;
                    }
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                mProgressBar.setVisibility(View.GONE);
                mErrorLayout.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                mProgressBar.setVisibility(View.GONE);
                mErrorLayout.setVisibility(View.VISIBLE);
            }
        });
    }

    private void checkCameraPermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (checkSelfPermission(android.Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{
                        android.Manifest.permission.CAMERA,
                        android.Manifest.permission.RECORD_AUDIO
                }, PERMISSION_REQ_CODE);
            }
        }
    }

    private void loadKioskApp() {
        SharedPreferences prefs = getSharedPreferences(PREF_NAME, MODE_PRIVATE);
        String serverUrl = prefs.getString(KEY_SERVER_URL, DEFAULT_URL);
        mWebView.loadUrl(serverUrl);
    }

    private void promptServerUrlDialog() {
        SharedPreferences prefs = getSharedPreferences(PREF_NAME, MODE_PRIVATE);
        String currentUrl = prefs.getString(KEY_SERVER_URL, DEFAULT_URL);

        final EditText input = new EditText(this);
        input.setText(currentUrl);
        input.setSelection(currentUrl.length());
        input.setTextColor(Color.WHITE);
        input.setBackgroundColor(Color.parseColor("#27272A"));
        input.setPadding(20, 20, 20, 20);

        new AlertDialog.Builder(this)
                .setTitle("ATM Server URL")
                .setMessage("Enter the Click Madi Photo Booth URL:")
                .setView(input)
                .setPositiveButton("Save & Reload", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        String newUrl = input.getText().toString().trim();
                        if (!newUrl.isEmpty()) {
                            SharedPreferences.Editor editor = getSharedPreferences(PREF_NAME, MODE_PRIVATE).edit();
                            editor.putString(KEY_SERVER_URL, newUrl);
                            editor.apply();
                            mErrorLayout.setVisibility(View.GONE);
                            mProgressBar.setVisibility(View.VISIBLE);
                            mWebView.loadUrl(newUrl);
                        }
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    @Override
    public void onBackPressed() {
        // ATM Kiosk restriction: Back button is completely locked out.
        // To exit, admin must log in to Admin Portal and click "Exit Kiosk".
        // For emergency recovery, tap 5 times quickly and enter admin PIN.
        long now = System.currentTimeMillis();
        if (now - mLastBackPressTime < 2000) {
            mBackPressCount++;
        } else {
            mBackPressCount = 1;
        }
        mLastBackPressTime = now;

        if (mBackPressCount >= 5) {
            promptEmergencyExitDialog();
            mBackPressCount = 0;
        } else {
            Toast.makeText(this, "ATM Kiosk Mode Locked. Exit via Admin Portal.", Toast.LENGTH_SHORT).show();
        }
    }

    private void promptEmergencyExitDialog() {
        final EditText passInput = new EditText(this);
        passInput.setHint("Enter Admin Passcode");
        passInput.setInputType(android.text.InputType.TYPE_CLASS_NUMBER | android.text.InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        passInput.setTextColor(Color.WHITE);
        passInput.setBackgroundColor(Color.parseColor("#27272A"));
        passInput.setPadding(20, 20, 20, 20);

        new AlertDialog.Builder(this)
                .setTitle("Emergency ATM Unlock")
                .setMessage("Enter admin passcode to exit kiosk mode:")
                .setView(passInput)
                .setPositiveButton("Unlock & Exit", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        String pin = passInput.getText().toString();
                        if ("1234".equals(pin) || "8888".equals(pin)) {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                                try {
                                    stopLockTask();
                                } catch (Exception ignored) {}
                            }
                            finish();
                        } else {
                            Toast.makeText(MainActivity.this, "Incorrect passcode", Toast.LENGTH_SHORT).show();
                        }
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersiveMode();
        if (mWebView != null) {
            mWebView.onResume();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (mWebView != null) {
            mWebView.onPause();
        }
    }

    @Override
    protected void onDestroy() {
        if (mWebView != null) {
            mWebView.destroy();
        }
        super.onDestroy();
    }

    public class KioskBridge {

        @JavascriptInterface
        public void exitKiosk() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, "Admin requested kiosk exit. Unlocking...", Toast.LENGTH_SHORT).show();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        try {
                            stopLockTask();
                        } catch (Exception ignored) {}
                    }
                    finish();
                }
            });
        }

        @JavascriptInterface
        public boolean isNativeApp() {
            return true;
        }

        @JavascriptInterface
        public void keepScreenOn(final boolean keepOn) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (keepOn) {
                        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    } else {
                        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                }
            });
        }

        @JavascriptInterface
        public void reloadApp() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (mWebView != null) {
                        mWebView.reload();
                    }
                }
            });
        }

        @JavascriptInterface
        public void setServerUrl(final String url) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (url != null && !url.trim().isEmpty()) {
                        SharedPreferences.Editor editor = getSharedPreferences(PREF_NAME, MODE_PRIVATE).edit();
                        editor.putString(KEY_SERVER_URL, url.trim());
                        editor.apply();
                        if (mWebView != null) {
                            mWebView.loadUrl(url.trim());
                        }
                    }
                }
            });
        }

        @JavascriptInterface
        public String getVersion() {
            return "2.0.0";
        }
    }
}

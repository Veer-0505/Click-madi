package com.clickmadi.kiosk;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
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

    public static final String DEV_URL = "https://ais-dev-msjr7vec2ondvsqfjvvhp7-359055398684.asia-northeast1.run.app";
    public static final String PRE_URL = "https://ais-pre-msjr7vec2ondvsqfjvvhp7-359055398684.asia-northeast1.run.app";
    public static final String DEFAULT_URL = DEV_URL;
    public static final String PREF_NAME = "clickmadi_prefs";
    public static final String KEY_SERVER_URL = "server_url";
    public static final String KEY_KIOSK_LOCKED = "kiosk_locked";
    private static final int PERMISSION_REQ_CODE = 1001;

    private WebView mWebView;
    private ProgressBar mProgressBar;
    private LinearLayout mErrorLayout;
    private TextView mErrorText;
    private FrameLayout mRootLayout;
    private String mCurrentTargetUrl = DEFAULT_URL;
    private boolean mHasLoadedSuccessfully = false;
    private boolean mKioskLocked = true;
    private boolean mExitingByAdmin = false;
    private boolean mLockTaskPrompted = false;
    private final Handler mImmersiveHandler = new Handler(Looper.getMainLooper());
    private final Runnable mImmersiveWatchdog = new Runnable() {
        @Override
        public void run() {
            if (mKioskLocked && !mExitingByAdmin) {
                applyImmersiveMode();
            }
            mImmersiveHandler.postDelayed(this, 1500);
        }
    };
    private long mLastBackPressTime = 0;
    private int mBackPressCount = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        SharedPreferences prefs = getSharedPreferences(PREF_NAME, MODE_PRIVATE);
        mKioskLocked = prefs.getBoolean(KEY_KIOSK_LOCKED, true);

        // Keep screen on and extend into display cutout for true edge-to-edge kiosk fit
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON |
                WindowManager.LayoutParams.FLAG_FULLSCREEN |
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS |
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD |
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        applyImmersiveMode();

        buildUi();

        checkCameraPermissions();

        loadKioskApp();

        if (mKioskLocked) {
            tryStartLockTask(false);
        }
    }

    private void applyImmersiveMode() {
        Window window = getWindow();
        View decorView = window.getDecorView();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
            decorView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    if (mKioskLocked && !mExitingByAdmin) {
                        boolean statusVisible = insets.isVisible(WindowInsets.Type.statusBars());
                        boolean navVisible = insets.isVisible(WindowInsets.Type.navigationBars());
                        if (statusVisible || navVisible) {
                            WindowInsetsController ctrl = getWindow().getInsetsController();
                            if (ctrl != null) {
                                ctrl.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                            }
                        }
                    }
                    return insets;
                }
            });
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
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
                    if (mKioskLocked && !mExitingByAdmin) {
                        mImmersiveHandler.postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                applyImmersiveMode();
                            }
                        }, 150);
                    }
                }
            });
        }
    }

    private void tryStartLockTask(boolean forcePrompt) {
        if (!forcePrompt && mLockTaskPrompted) {
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
                if (am != null && am.getLockTaskModeState() != ActivityManager.LOCK_TASK_MODE_NONE) {
                    return;
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                mLockTaskPrompted = true;
                startLockTask();
            }
        } catch (Exception ignored) {
            // Device may not allow automatic Lock Task without Device Owner or user confirmation
        }
    }

    private void tryStopLockTask() {
        mLockTaskPrompted = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                stopLockTask();
            }
        } catch (Exception ignored) {
            // Ignore if not currently in lock task mode
        }
    }

    private void setKioskLockedState(boolean locked) {
        mKioskLocked = locked;
        SharedPreferences.Editor editor = getSharedPreferences(PREF_NAME, MODE_PRIVATE).edit();
        editor.putBoolean(KEY_KIOSK_LOCKED, locked);
        editor.apply();
        if (locked) {
            mExitingByAdmin = false;
            applyImmersiveMode();
            tryStartLockTask(true);
        } else {
            tryStopLockTask();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && mKioskLocked && !mExitingByAdmin) {
            applyImmersiveMode();
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int keyCode = event.getKeyCode();
        if (mKioskLocked && !mExitingByAdmin) {
            if (keyCode == KeyEvent.KEYCODE_HOME
                    || keyCode == KeyEvent.KEYCODE_APP_SWITCH
                    || keyCode == KeyEvent.KEYCODE_MENU
                    || keyCode == KeyEvent.KEYCODE_SEARCH
                    || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                return true;
            }
            if (keyCode == KeyEvent.KEYCODE_BACK) {
                if (event.getAction() == KeyEvent.ACTION_UP) {
                    onBackPressed();
                }
                return true;
            }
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

        // Progress bar along top edge
        mProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        mProgressBar.setIndeterminate(true);
        FrameLayout.LayoutParams progParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, 8);
        progParams.gravity = Gravity.TOP;
        mProgressBar.setLayoutParams(progParams);
        mProgressBar.setVisibility(View.VISIBLE);
        mRootLayout.addView(mProgressBar);

        // Error / Connection Helper Layout (only shown on true main frame failure)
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
        subTitle.setText("PHOTO BOOTH KIOSK");
        subTitle.setTextSize(12);
        subTitle.setTextColor(Color.parseColor("#A1A1AA"));
        subTitle.setPadding(0, 4, 0, 24);
        mErrorLayout.addView(subTitle);

        mErrorText = new TextView(this);
        mErrorText.setText("Connecting to Photo Booth Server...");
        mErrorText.setTextSize(14);
        mErrorText.setTextColor(Color.parseColor("#E4E4E7"));
        mErrorText.setGravity(Gravity.CENTER);
        mErrorText.setPadding(32, 0, 32, 24);
        mErrorLayout.addView(mErrorText);

        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.VERTICAL);
        btnRow.setGravity(Gravity.CENTER);

        Button retryBtn = new Button(this);
        retryBtn.setText("Retry Connection");
        retryBtn.setBackgroundColor(Color.parseColor("#D4AF37"));
        retryBtn.setTextColor(Color.parseColor("#141311"));
        retryBtn.setPadding(32, 12, 32, 12);
        retryBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                mErrorLayout.setVisibility(View.GONE);
                mProgressBar.setVisibility(View.VISIBLE);
                mWebView.loadUrl(mCurrentTargetUrl);
            }
        });
        btnRow.addView(retryBtn);

        LinearLayout secondaryRow = new LinearLayout(this);
        secondaryRow.setOrientation(LinearLayout.HORIZONTAL);
        secondaryRow.setGravity(Gravity.CENTER);
        secondaryRow.setPadding(0, 16, 0, 0);

        Button switchUrlBtn = new Button(this);
        switchUrlBtn.setText("Switch Dev/Pre URL");
        switchUrlBtn.setBackgroundColor(Color.parseColor("#27272A"));
        switchUrlBtn.setTextColor(Color.parseColor("#E4E4E7"));
        switchUrlBtn.setPadding(20, 10, 20, 10);
        switchUrlBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (mCurrentTargetUrl.contains("ais-dev")) {
                    mCurrentTargetUrl = PRE_URL;
                } else {
                    mCurrentTargetUrl = DEV_URL;
                }
                SharedPreferences.Editor editor = getSharedPreferences(PREF_NAME, MODE_PRIVATE).edit();
                editor.putString(KEY_SERVER_URL, mCurrentTargetUrl);
                editor.apply();
                mErrorLayout.setVisibility(View.GONE);
                mProgressBar.setVisibility(View.VISIBLE);
                mWebView.loadUrl(mCurrentTargetUrl);
            }
        });
        secondaryRow.addView(switchUrlBtn);

        Button customUrlBtn = new Button(this);
        customUrlBtn.setText("Custom URL");
        customUrlBtn.setBackgroundColor(Color.parseColor("#27272A"));
        customUrlBtn.setTextColor(Color.parseColor("#E4E4E7"));
        customUrlBtn.setPadding(20, 10, 20, 10);
        LinearLayout.LayoutParams btnParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        btnParams.leftMargin = 12;
        customUrlBtn.setLayoutParams(btnParams);
        customUrlBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                promptServerUrlDialog();
            }
        });
        secondaryRow.addView(customUrlBtn);

        btnRow.addView(secondaryRow);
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
        settings.setAllowContentAccess(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);

        // Allow media capture without manual user gestures
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1) {
            settings.setMediaPlaybackRequiresUserGesture(false);
        }

        // Mixed content support
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        // Enable cookies and third-party cookies for session management
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cookieManager.setAcceptThirdPartyCookies(webView, true);
        }

        String defaultUa = settings.getUserAgentString();
        settings.setUserAgentString(defaultUa + " ClickMadiKioskAndroid/2.3");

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

                // Handle UPI payment links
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
                // Allow all redirects and web navigation inside kiosk webview
                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                mProgressBar.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                mProgressBar.setVisibility(View.GONE);
                mHasLoadedSuccessfully = true;
                mErrorLayout.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                // Proceed on SSL to avoid blocking kiosk deployment
                handler.proceed();
            }

            // Modern Android 6.0+ error handler (avoids false-positive subresource errors)
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    // CRITICAL: Ignore non-main-frame errors (e.g. WebSocket, favicons, fonts)
                    if (!request.isForMainFrame()) {
                        return;
                    }
                }
                handleMainFrameError(view);
            }

            // Legacy error handler
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (failingUrl != null && (failingUrl.equals(mCurrentTargetUrl) || failingUrl.equals(mCurrentTargetUrl + "/"))) {
                    handleMainFrameError(view);
                }
            }

            private void handleMainFrameError(WebView view) {
                if (mHasLoadedSuccessfully) {
                    // Do not show full-screen error if already loaded
                    return;
                }
                mProgressBar.setVisibility(View.GONE);
                // If the primary URL failed on initial startup, automatically attempt alternate URL before giving up
                if (mCurrentTargetUrl.equals(DEV_URL)) {
                    mCurrentTargetUrl = PRE_URL;
                    mWebView.loadUrl(PRE_URL);
                    return;
                }
                mErrorText.setText("Unable to connect to: " + mCurrentTargetUrl + "\nVerify internet connection or switch server URL below.");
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
        mCurrentTargetUrl = prefs.getString(KEY_SERVER_URL, DEFAULT_URL);
        mWebView.loadUrl(mCurrentTargetUrl);
    }

    private void promptServerUrlDialog() {
        final EditText input = new EditText(this);
        input.setText(mCurrentTargetUrl);
        input.setSelection(mCurrentTargetUrl.length());
        input.setTextColor(Color.WHITE);
        input.setBackgroundColor(Color.parseColor("#27272A"));
        input.setPadding(20, 20, 20, 20);

        new AlertDialog.Builder(this)
                .setTitle("Photo Booth Server URL")
                .setMessage("Enter Click Madi Server URL:")
                .setView(input)
                .setPositiveButton("Save & Connect", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        String newUrl = input.getText().toString().trim();
                        if (!newUrl.isEmpty()) {
                            mCurrentTargetUrl = newUrl;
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
                .setTitle("Exit Kiosk")
                .setMessage("Enter admin passcode to exit kiosk mode:")
                .setView(passInput)
                .setPositiveButton("Exit", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        String pin = passInput.getText().toString();
                        if ("1234".equals(pin) || "8888".equals(pin)) {
                            closeAppCompletely("Closing Click Madi Kiosk...");
                        } else {
                            Toast.makeText(MainActivity.this, "Incorrect passcode", Toast.LENGTH_SHORT).show();
                        }
                    }
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void closeAppCompletely(final String message) {
        mExitingByAdmin = true;
        mKioskLocked = false;
        mImmersiveHandler.removeCallbacks(mImmersiveWatchdog);
        tryStopLockTask();

        // Reset lock preference to true so tapping the app icon later launches back into kiosk mode
        SharedPreferences.Editor editor = getSharedPreferences(PREF_NAME, MODE_PRIVATE).edit();
        editor.putBoolean(KEY_KIOSK_LOCKED, true);
        editor.apply();

        // Restore normal system window flags
        try {
            Window window = getWindow();
            window.clearFlags(
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON |
                    WindowManager.LayoutParams.FLAG_FULLSCREEN |
                    WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS);
        } catch (Exception ignored) {
            // ignore
        }

        if (message != null && !message.isEmpty()) {
            Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
        }

        // Send user straight back to the Android Home screen
        try {
            Intent homeIntent = new Intent(Intent.ACTION_MAIN);
            homeIntent.addCategory(Intent.CATEGORY_HOME);
            homeIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            startActivity(homeIntent);
        } catch (Exception ignored) {
            // ignore if launcher intent unavailable
        }

        // Clean up WebView and remove task completely from Recents
        try {
            if (mWebView != null) {
                mWebView.stopLoading();
                mWebView.loadUrl("about:blank");
            }
        } catch (Exception ignored) {
            // ignore
        }

        try {
            moveTaskToBack(true);
        } catch (Exception ignored) {
            // ignore
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                finishAndRemoveTask();
            } else {
                finishAffinity();
            }
        } catch (Exception ignored) {
            finish();
        }

        // Force-terminate process shortly after Home intent & finishAndRemoveTask settle
        mImmersiveHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                try {
                    android.os.Process.killProcess(android.os.Process.myPid());
                } catch (Exception ignored) {
                    // ignore
                }
                System.exit(0);
            }
        }, 300);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (mKioskLocked && !mExitingByAdmin) {
            applyImmersiveMode();
            tryStartLockTask(false);
        }
        mImmersiveHandler.removeCallbacks(mImmersiveWatchdog);
        mImmersiveHandler.postDelayed(mImmersiveWatchdog, 1000);
        if (mWebView != null) {
            mWebView.onResume();
        }
    }

    @Override
    protected void onPause() {
        mImmersiveHandler.removeCallbacks(mImmersiveWatchdog);
        super.onPause();
        if (mWebView != null) {
            mWebView.onPause();
        }
    }

    @Override
    protected void onDestroy() {
        mImmersiveHandler.removeCallbacks(mImmersiveWatchdog);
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
                    closeAppCompletely("Admin closed kiosk. Exiting app...");
                }
            });
        }

        @JavascriptInterface
        public void setKioskLock(final boolean locked) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    setKioskLockedState(locked);
                }
            });
        }

        @JavascriptInterface
        public boolean isKioskLocked() {
            return mKioskLocked;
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
                        mCurrentTargetUrl = url.trim();
                        SharedPreferences.Editor editor = getSharedPreferences(PREF_NAME, MODE_PRIVATE).edit();
                        editor.putString(KEY_SERVER_URL, mCurrentTargetUrl);
                        editor.apply();
                        if (mWebView != null) {
                            mWebView.loadUrl(mCurrentTargetUrl);
                        }
                    }
                }
            });
        }

        @JavascriptInterface
        public String getVersion() {
            return "2.3.0";
        }
    }
}

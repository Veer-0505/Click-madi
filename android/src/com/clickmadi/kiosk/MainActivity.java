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
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.pdf.PdfDocument;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.print.pdf.PrintedPdfDocument;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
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
        settings.setUserAgentString(defaultUa + " ClickMadiKioskAndroid/2.4");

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
            return "2.4.0";
        }

        @JavascriptInterface
        public boolean hasPrintSupport() {
            return true;
        }

        @JavascriptInterface
        public void printImage(final String imageSource, final String jobName, final int copies, final String format) {
            final int safeCopies = Math.max(1, Math.min(6, copies));
            final String safeName = (jobName != null && !jobName.trim().isEmpty()) ? jobName.trim() : "ClickMadiPrint";
            final String safeFormat = "newspaper".equalsIgnoreCase(format) ? "newspaper" : "strips";

            new Thread(new Runnable() {
                @Override
                public void run() {
                    final Bitmap bitmap = loadBitmapFromSource(imageSource);
                    if (bitmap == null) {
                        notifyPrintResult(false, "android_print_manager", "Could not decode photo for printing.");
                        return;
                    }
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                startNativePrintJob(bitmap, safeName, safeCopies, safeFormat);
                                notifyPrintResult(true, "android_print_manager", "Opened Android print dialog.");
                            } catch (Exception e) {
                                notifyPrintResult(false, "android_print_manager", "Print dialog error: " + e.getMessage());
                            }
                        }
                    });
                }
            }).start();
        }

        @JavascriptInterface
        public void printIpp(final String printerIp, final String imageSource, final int copies, final String format, final boolean fallbackToDialog) {
            final int safeCopies = Math.max(1, Math.min(6, copies));
            final String safeFormat = "newspaper".equalsIgnoreCase(format) ? "newspaper" : "strips";

            new Thread(new Runnable() {
                @Override
                public void run() {
                    final byte[] rawBytes = loadBytesFromSource(imageSource);
                    if (rawBytes == null || rawBytes.length == 0) {
                        notifyPrintResult(false, "android_ipp", "Could not load photo bytes.");
                        return;
                    }

                    String host = (printerIp == null) ? "" : printerIp.trim();
                    host = host.replaceAll("^https?://", "");
                    int slash = host.indexOf('/');
                    if (slash >= 0) host = host.substring(0, slash);
                    int colon = host.indexOf(':');
                    if (colon >= 0) host = host.substring(0, colon);
                    host = host.trim();

                    boolean sentOk = false;
                    String errMsg = "Printer IP missing or unreachable.";

                    if (!host.isEmpty()) {
                        try {
                            String ippUri = "ipp://" + host + ":631/ipp/print";
                            String httpUrl = "http://" + host + ":631/ipp/print";
                            byte[] jpegBytes = ensureJpegBytes(rawBytes);

                            String[] mediaProfiles = new String[]{"na_index-4x6_4x6in", "jpn_hagaki_100x148mm", ""};
                            int lastStatusCode = -1;
                            URL url = new URL(httpUrl);

                            for (int p = 0; p < mediaProfiles.length; p++) {
                                String media = mediaProfiles[p];
                                boolean useMinimal = media.isEmpty();
                                byte[] ippBody = buildIppPrintJobPayload(ippUri, "ClickMadiPrint", useMinimal ? 1 : safeCopies, jpegBytes, media);

                                HttpURLConnection conn = openWifiBoundConnection(url);
                                conn.setConnectTimeout(4500);
                                conn.setReadTimeout(12000);
                                conn.setRequestMethod("POST");
                                conn.setDoOutput(true);
                                conn.setRequestProperty("Content-Type", "application/ipp");
                                conn.setFixedLengthStreamingMode(ippBody.length);

                                OutputStream os = conn.getOutputStream();
                                os.write(ippBody);
                                os.flush();
                                os.close();

                                int code = conn.getResponseCode();
                                InputStream respIn = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
                                ByteArrayOutputStream respOut = new ByteArrayOutputStream();
                                if (respIn != null) {
                                    byte[] tmp = new byte[512];
                                    int rn;
                                    while ((rn = respIn.read(tmp)) >= 0) {
                                        respOut.write(tmp, 0, rn);
                                    }
                                    respIn.close();
                                }
                                conn.disconnect();

                                if (code >= 200 && code < 300) {
                                    byte[] respBytes = respOut.toByteArray();
                                    if (respBytes.length >= 4) {
                                        lastStatusCode = ((respBytes[2] & 0xFF) << 8) | (respBytes[3] & 0xFF);
                                    } else {
                                        lastStatusCode = 0;
                                    }
                                    if (lastStatusCode >= 0 && lastStatusCode <= 0x0002) {
                                        sentOk = true;
                                        if (useMinimal && safeCopies > 1) {
                                            for (int c = 1; c < safeCopies; c++) {
                                                HttpURLConnection extra = openWifiBoundConnection(url);
                                                extra.setConnectTimeout(4500);
                                                extra.setReadTimeout(12000);
                                                extra.setRequestMethod("POST");
                                                extra.setDoOutput(true);
                                                extra.setRequestProperty("Content-Type", "application/ipp");
                                                extra.setFixedLengthStreamingMode(ippBody.length);
                                                OutputStream eos = extra.getOutputStream();
                                                eos.write(ippBody);
                                                eos.flush();
                                                eos.close();
                                                extra.getResponseCode();
                                                extra.disconnect();
                                            }
                                        }
                                        break;
                                    } else {
                                        errMsg = "Printer rejected IPP job (0x" + Integer.toHexString(lastStatusCode) + ")";
                                    }
                                } else {
                                    errMsg = "Printer returned HTTP " + code;
                                }
                            }
                        } catch (Exception e) {
                            errMsg = e.getMessage() != null ? e.getMessage() : "IPP connection failed";
                        }
                    }

                    if (sentOk) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                Toast.makeText(MainActivity.this, "Sent " + safeCopies + " print" + (safeCopies == 1 ? "" : "s") + " to printer", Toast.LENGTH_SHORT).show();
                            }
                        });
                        notifyPrintResult(true, "android_ipp", "Sent directly to LAN printer.");
                    } else if (fallbackToDialog) {
                        final Bitmap bitmap = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.length);
                        if (bitmap != null) {
                            final String finalErr = errMsg;
                            runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    Toast.makeText(MainActivity.this, "Direct Wi-Fi print unavailable — opening Android Print", Toast.LENGTH_SHORT).show();
                                    try {
                                        startNativePrintJob(bitmap, "ClickMadiPrint", safeCopies, safeFormat);
                                        notifyPrintResult(true, "android_print_manager", "Fell back to Android print dialog (" + finalErr + ").");
                                    } catch (Exception e) {
                                        notifyPrintResult(false, "android_print_manager", "Print fallback failed: " + e.getMessage());
                                    }
                                }
                            });
                        } else {
                            notifyPrintResult(false, "android_ipp", errMsg);
                        }
                    } else {
                        notifyPrintResult(false, "android_ipp", errMsg);
                    }
                }
            }).start();
        }
    }

    private void notifyPrintResult(final boolean ok, final String method, final String message) {
        final String safeMsg = (message == null ? "" : message)
                .replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", " ")
                .replace("\r", " ");
        final String js = "window.__onAndroidPrintResult && window.__onAndroidPrintResult({ok:"
                + (ok ? "true" : "false")
                + ",method:'" + method + "',message:'" + safeMsg + "'});";
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (mWebView != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                        mWebView.evaluateJavascript(js, null);
                    } else {
                        mWebView.loadUrl("javascript:" + js);
                    }
                }
            }
        });
    }

    private byte[] loadBytesFromSource(String imageSource) {
        if (imageSource == null || imageSource.trim().isEmpty()) {
            return null;
        }
        String src = imageSource.trim();
        try {
            if (src.startsWith("data:")) {
                int comma = src.indexOf(',');
                if (comma < 0) return null;
                return Base64.decode(src.substring(comma + 1), Base64.DEFAULT);
            }
            String fullUrl = src;
            if (src.startsWith("/")) {
                String base = mCurrentTargetUrl;
                if (base.endsWith("/")) base = base.substring(0, base.length() - 1);
                fullUrl = base + src;
            }
            HttpURLConnection conn = (HttpURLConnection) new URL(fullUrl).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(12000);
            String cookies = CookieManager.getInstance().getCookie(fullUrl);
            if (cookies != null && !cookies.isEmpty()) {
                conn.setRequestProperty("Cookie", cookies);
            }
            InputStream in = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) >= 0) {
                out.write(buf, 0, n);
            }
            in.close();
            conn.disconnect();
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    private Bitmap loadBitmapFromSource(String imageSource) {
        byte[] bytes = loadBytesFromSource(imageSource);
        if (bytes == null || bytes.length == 0) return null;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
    }

    private byte[] ensureJpegBytes(byte[] raw) {
        // If already JPEG (FF D8), keep original bytes for maximum speed and quality
        if (raw.length >= 2 && (raw[0] & 0xFF) == 0xFF && (raw[1] & 0xFF) == 0xD8) {
            return raw;
        }
        Bitmap bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length);
        if (bmp == null) return raw;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, 92, out);
        return out.toByteArray();
    }

    private byte[] buildIppAttr(int tag, String name, String value) {
        byte[] n = name.getBytes(StandardCharsets.UTF_8);
        byte[] v = value.getBytes(StandardCharsets.UTF_8);
        ByteBuffer buf = ByteBuffer.allocate(1 + 2 + n.length + 2 + v.length);
        buf.put((byte) tag);
        buf.putShort((short) n.length);
        buf.put(n);
        buf.putShort((short) v.length);
        buf.put(v);
        return buf.array();
    }

    private byte[] buildIppInt(int tag, String name, int val) {
        byte[] n = name.getBytes(StandardCharsets.UTF_8);
        ByteBuffer buf = ByteBuffer.allocate(1 + 2 + n.length + 2 + 4);
        buf.put((byte) tag);
        buf.putShort((short) n.length);
        buf.put(n);
        buf.putShort((short) 4);
        buf.putInt(val);
        return buf.array();
    }

    private HttpURLConnection openWifiBoundConnection(URL url) throws IOException {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    android.net.Network[] networks = cm.getAllNetworks();
                    for (android.net.Network net : networks) {
                        android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                        if (caps != null && caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)) {
                            return (HttpURLConnection) net.openConnection(url);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            // Fall through to default connection
        }
        return (HttpURLConnection) url.openConnection();
    }

    private byte[] buildIppPrintJobPayload(String printerUri, String jobName, int copies, byte[] jpegBytes, String media) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(jpegBytes.length + 512);
        // IPP 2.0, Print-Job (0x0002), Request ID 1, operation-attributes-tag (0x01)
        out.write(new byte[]{0x02, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x01});
        out.write(buildIppAttr(0x47, "attributes-charset", "utf-8"));
        out.write(buildIppAttr(0x48, "attributes-natural-language", "en"));
        out.write(buildIppAttr(0x45, "printer-uri", printerUri));
        out.write(buildIppAttr(0x42, "requesting-user-name", "ClickMadiKiosk"));
        out.write(buildIppAttr(0x42, "job-name", jobName));
        out.write(buildIppAttr(0x49, "document-format", "image/jpeg"));
        if (media != null && !media.isEmpty()) {
            // job-attributes-tag (0x02)
            out.write(0x02);
            out.write(buildIppInt(0x21, "copies", copies));
            out.write(buildIppAttr(0x44, "media", media));
        }
        // end-of-attributes-tag (0x03)
        out.write(0x03);
        out.write(jpegBytes);
        return out.toByteArray();
    }

    private void startNativePrintJob(final Bitmap bitmap, final String jobName, final int copies, final String format) {
        PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
        if (printManager == null) {
            throw new IllegalStateException("Android PrintManager unavailable on this device.");
        }

        PrintAttributes.MediaSize mediaSize = "newspaper".equals(format)
                ? new PrintAttributes.MediaSize("NA_5X7", "5x7 in", 5000, 7000)
                : PrintAttributes.MediaSize.NA_INDEX_4X6;

        PrintAttributes attributes = new PrintAttributes.Builder()
                .setMediaSize(mediaSize)
                .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                .build();

        PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
            private PrintedPdfDocument pdfDocument;
            private int totalPages = copies;

            @Override
            public void onLayout(PrintAttributes oldAttributes,
                                 PrintAttributes newAttributes,
                                 CancellationSignal cancellationSignal,
                                 LayoutResultCallback callback,
                                 Bundle extras) {
                pdfDocument = new PrintedPdfDocument(MainActivity.this, newAttributes);
                if (cancellationSignal.isCanceled()) {
                    callback.onLayoutCancelled();
                    return;
                }
                PrintDocumentInfo info = new PrintDocumentInfo.Builder(jobName + ".pdf")
                        .setContentType(PrintDocumentInfo.CONTENT_TYPE_PHOTO)
                        .setPageCount(totalPages)
                        .build();
                callback.onLayoutFinished(info, true);
            }

            @Override
            public void onWrite(PageRange[] pages,
                                ParcelFileDescriptor destination,
                                CancellationSignal cancellationSignal,
                                WriteResultCallback callback) {
                if (pdfDocument == null) {
                    callback.onWriteFailed("PDF document not initialized");
                    return;
                }
                Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
                for (int i = 0; i < totalPages; i++) {
                    if (cancellationSignal.isCanceled()) {
                        callback.onWriteCancelled();
                        pdfDocument.close();
                        pdfDocument = null;
                        return;
                    }
                    PdfDocument.Page page = pdfDocument.startPage(i);
                    Canvas canvas = page.getCanvas();
                    canvas.drawColor(Color.WHITE);
                    int pageW = canvas.getWidth();
                    int pageH = canvas.getHeight();
                    int bmpW = bitmap.getWidth();
                    int bmpH = bitmap.getHeight();
                    float scale = Math.min((float) pageW / bmpW, (float) pageH / bmpH);
                    int drawW = Math.round(bmpW * scale);
                    int drawH = Math.round(bmpH * scale);
                    int left = (pageW - drawW) / 2;
                    int top = (pageH - drawH) / 2;
                    canvas.drawBitmap(bitmap, null, new Rect(left, top, left + drawW, top + drawH), paint);
                    pdfDocument.finishPage(page);
                }

                try {
                    pdfDocument.writeTo(new FileOutputStream(destination.getFileDescriptor()));
                    callback.onWriteFinished(new PageRange[]{PageRange.ALL_PAGES});
                } catch (IOException e) {
                    callback.onWriteFailed(e.getMessage());
                } finally {
                    pdfDocument.close();
                    pdfDocument = null;
                }
            }
        };

        printManager.print(jobName, adapter, attributes);
    }
}

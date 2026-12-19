import { useState } from 'react';
import { Download, Monitor, ShieldCheck, Smartphone, Tablet, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../lib/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  showGuideWhenUnavailable?: boolean;
}

export function PWAInstallButton({
  compact = false,
  showGuideWhenUnavailable = true,
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showModal, setShowModal] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(false);

  // If already running inside installed standalone app or native APK, hide button
  const isRunningInApp =
    isInstalled ||
    (typeof window !== 'undefined' &&
      Boolean((window as unknown as { AndroidKiosk?: { isNativeApp?: () => boolean } }).AndroidKiosk?.isNativeApp?.()));

  if (isRunningInApp) {
    return null;
  }

  const handleDownloadClick = () => {
    setDownloadStarted(true);
    setTimeout(() => setDownloadStarted(false), 5000);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setShowModal(true)}
        className={
          compact
            ? 'min-h-[40px] px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shadow-md transition-all active:scale-95'
            : 'min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap shadow-md transition-all active:scale-95'
        }
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{isIOS ? 'Install on iPad' : 'Download APK / Install'}</span>
      </button>

      {showModal && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setShowModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-[#181614] border border-[#38332B] p-5 sm:p-6 space-y-4 text-left shadow-2xl my-auto text-[#F5F2EB]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 border-b border-[#2C2822] pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-400">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-[#F5F2EB]">
                    Install Click Madi Kiosk App
                  </h3>
                  <p className="text-xs text-[#A8A196]">
                    Dedicated Android APK &amp; iPad Home Screen Setup
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="min-h-[36px] min-w-[36px] rounded-lg bg-[#26231E] hover:bg-[#322E27] flex items-center justify-center text-[#D7D0C3] transition-colors"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Primary Option: Android APK Download */}
            <div className="rounded-xl bg-gradient-to-br from-[#242019] to-[#1C1A16] border-2 border-amber-400/50 p-4 space-y-3 shadow-lg">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded text-[10px] font-black tracking-wider uppercase bg-amber-400 text-[#141311]">
                    Recommended
                  </span>
                  <span className="font-bold text-sm text-[#F5F2EB]">
                    Android APK File (.apk)
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[11px] text-emerald-400 font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Signed &amp; Ready</span>
                </div>
              </div>

              <p className="text-xs text-[#C8C0B2] leading-relaxed">
                Download the native Android APK package directly to your Android tablet or phone. Built with full-screen kiosk lock, camera auto-permissions, and admin-only exit.
              </p>

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <a
                  href="/api/download/apk"
                  download="ClickMadi-Kiosk.apk"
                  onClick={handleDownloadClick}
                  className="flex-1 min-h-[46px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 active:bg-amber-500 text-[#141311] font-bold text-sm flex items-center justify-center gap-2 shadow-md transition-all text-center"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>
                    {downloadStarted ? 'Downloading APK...' : 'Download ClickMadi-Kiosk.apk'}
                  </span>
                </a>
              </div>

              <div className="p-3 rounded-lg bg-[#141311]/80 border border-[#2D2821] text-[11px] text-[#A8A196] space-y-1">
                <div className="font-bold text-amber-400 text-xs">How to install on Android:</div>
                <ol className="list-decimal list-inside space-y-1 text-[#C4BDB0]">
                  <li>Tap the yellow <strong>Download APK</strong> button above.</li>
                  <li>When downloaded, open the file from your tablet&apos;s notification shade or <strong>Downloads</strong> folder.</li>
                  <li>Tap <strong>Install</strong> (if Android asks to allow unknown apps, toggle &ldquo;Allow from this source&rdquo;).</li>
                  <li>Launch <strong>Click Madi</strong> — it runs in fixed full-screen kiosk mode!</li>
                </ol>
              </div>
            </div>

            {/* Windows 10/11 Separate Desktop App */}
            <div className="rounded-xl bg-[#201D18] border border-emerald-400/35 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Monitor className="w-4 h-4 text-emerald-300 shrink-0" />
                  <span className="font-bold text-sm text-[#F5F2EB]">
                    Windows 10 / 11 Separate Desktop App
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-400/15 text-emerald-300 border border-emerald-400/30">
                  1-Click Print
                </span>
              </div>
              <p className="text-xs text-[#C8C0B2] leading-relaxed">
                Download the clean Windows Kiosk package (<strong>ClickMadi-Windows-App.zip</strong>) for full-screen touch mode, auto-enabled webcam, and 1-click silent printing to your Windows Default Printer.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <a
                  href="/api/download/windows-kiosk"
                  download="ClickMadi-Windows-App.zip"
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-[#141311] font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Download Windows App (.zip)</span>
                </a>
                {isInstallable && (
                  <button
                    type="button"
                    onClick={() => {
                      void install();
                      setShowModal(false);
                    }}
                    className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#2B2720] hover:bg-[#38332B] border border-emerald-400/40 text-emerald-200 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>Install Browser App</span>
                  </button>
                )}
              </div>
              <ol className="text-[11px] text-[#B8B1A3] list-decimal list-inside space-y-0.5 pt-1">
                <li>Click <strong>Download Windows App (.zip)</strong> above and right-click → <strong>Extract All</strong>.</li>
                <li>Plug in your USB/Wi-Fi printer and set it as your <strong>Windows Default Printer</strong> (4×6 or A4).</li>
                <li>Double-click <strong>Click Madi Kiosk.cmd</strong> — tapping <strong>Save &amp; Print</strong> prints silently in 1 click!</li>
              </ol>
            </div>

            {/* Option 2: Browser Web App / WebAPK */}
            {isInstallable && (
              <div className="p-3.5 rounded-xl bg-[#221F1B] border border-[#322E27] space-y-2">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                    <Tablet className="w-3.5 h-3.5" />
                    <span>Instant Install via Browser (WebAPK)</span>
                  </div>
                </div>
                <p className="text-xs text-[#A8A196]">
                  Installs directly to your home screen using Chrome&apos;s WebAPK engine without downloading a separate file.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    void install();
                    setShowModal(false);
                  }}
                  className="w-full min-h-[40px] px-3.5 rounded-lg bg-[#2E2A23] hover:bg-[#3B362E] text-xs font-bold text-[#F5F2EB] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  <span>Add to Home Screen (Chrome)</span>
                </button>
              </div>
            )}

            {/* Option 3: iOS / iPad Safari Guide */}
            {isIOS && (
              <div className="p-3.5 rounded-xl bg-[#221F1B] border border-[#322E27] space-y-2">
                <div className="font-bold text-xs uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                  <Tablet className="w-3.5 h-3.5" />
                  <span>iPad / iPhone (Apple Safari)</span>
                </div>
                <p className="text-xs text-[#A8A196]">
                  iOS / iPadOS does not support .apk files. To make it a full-screen app on iPad:
                </p>
                <ol className="text-xs text-[#C4BDB0] list-decimal list-inside space-y-1">
                  <li>In Safari, tap the <strong>Share</strong> button (box with upward arrow).</li>
                  <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                  <li>Tap <strong>Add</strong> to launch Click Madi without Safari browser bars.</li>
                </ol>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowModal(false)}
              className="w-full min-h-[42px] rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold text-[#D7D0C3] transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-[#141311] shadow-xl">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Reconnecting to booth server...</span>
    </div>
  );
}

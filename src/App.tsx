import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import QRCode from 'qrcode';
import { Lock, Maximize2, Volume2, VolumeX } from 'lucide-react';
import {
  DEFAULT_KIOSK_SETTINGS,
  DEFAULT_PHOTO_EDITS,
  getSessionPriceAndSheets,
  type KioskSession,
  type PaymentRecord,
  type PhotoEditAdjustments,
  type PhotoFilterPreset,
  type PhotoStyle,
  type PrintFormat,
  type PrintLayoutId,
  type PrintPaperSize,
  type PublicKioskConfig,
  type RemoteCommand,
  type StripQuantity,
  type StripTheme,
} from './lib/kioskTypes';
import { transitionFlow, type FlowState } from './lib/stateMachine';
import { composePrintDataUrl, printImageDirectly } from './lib/printComposer';
import { generateBoomerangGifDataUrl } from './lib/gifEncoder';
import { playSuccessChime, playTapSound } from './lib/sound';
import { LiveVideoPublisher } from './lib/liveVideoClient';
import { AppLoginScreen } from './components/AppLoginScreen';
import { CameraCapture } from './components/CameraCapture';
import {
  AttractScreen,
  FormatScreen,
  OutOfServiceScreen,
  PaymentScreen,
  PreviewScreen,
  PrintingScreen,
  QuantityScreen,
  ThanksScreen,
} from './components/KioskScreens';
import { OperatorModal } from './components/OperatorModal';
import { OfflineIndicator } from './components/PWAInstallButton';
import { RemoteAdminPortal } from './components/RemoteAdminPortal';
import { testConnection } from './lib/firebase';
import {
  cloudSettingsToPatch,
  ensureCloudBoothInitialized,
  logActivityToFirestore,
  logPrintJobToFirestore,
  logSessionToFirestore,
  saveCloudBoothSettings,
  subscribeToCloudBoothSettings,
} from './lib/cloudSettings';

async function compressPreviewForTelemetry(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxWidth = 480;
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.65));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export default function App() {
  const [routePath, setRoutePath] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );

  useEffect(() => {
    void testConnection();
    void ensureCloudBoothInitialized(DEFAULT_KIOSK_SETTINGS);
    const onPopState = () => setRoutePath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((path: string) => {
    window.history.pushState({}, '', path);
    setRoutePath(path);
  }, []);

  if (routePath.startsWith('/admin')) {
    return (
      <>
        <RemoteAdminPortal />
        <OfflineIndicator />
      </>
    );
  }

  return (
    <>
      <KioskApp onOpenRemoteAdmin={() => navigate('/admin')} />
      <OfflineIndicator />
    </>
  );
}

const ACTIVE_FLOW_STORAGE_KEY = 'click_madi_active_session';
const BOOTH_ID_STORAGE_KEY = 'clickmadi_booth_id';

function getOrCreateBoothId(): string {
  try {
    const existing = localStorage.getItem(BOOTH_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{3,40}$/.test(existing)) return existing;
    const created = `booth-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(BOOTH_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return 'booth-1';
  }
}

interface StoredActiveFlow {
  sessionId: string;
  format: PrintFormat;
  quantity: StripQuantity;
  style: PhotoStyle;
  screen: 'PAYMENT' | 'CAPTURE' | 'PREVIEW';
  retakeUsed: boolean;
  savedAt: number;
}

function saveStoredFlow(data: StoredActiveFlow): void {
  try {
    sessionStorage.setItem(ACTIVE_FLOW_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore storage quota errors
  }
}

function clearStoredFlow(): void {
  try {
    sessionStorage.removeItem(ACTIVE_FLOW_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function readStoredFlow(): StoredActiveFlow | null {
  try {
    const raw = sessionStorage.getItem(ACTIVE_FLOW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredActiveFlow>;
    if (
      !parsed.sessionId ||
      !parsed.format ||
      !parsed.screen ||
      typeof parsed.savedAt !== 'number' ||
      Date.now() - parsed.savedAt > 30 * 60 * 1000
    ) {
      clearStoredFlow();
      return null;
    }
    return parsed as StoredActiveFlow;
  } catch {
    return null;
  }
}

function KioskApp({ onOpenRemoteAdmin }: { onOpenRemoteAdmin: () => void }) {
  const [appAuth, setAppAuth] = useState<{
    checked: boolean;
    authenticated: boolean;
    needsSetup: boolean;
    envManaged: boolean;
    brandName: string;
  }>({
    checked: false,
    authenticated: false,
    needsSetup: false,
    envManaged: false,
    brandName: DEFAULT_KIOSK_SETTINGS.brandName,
  });

  const [config, setConfig] = useState<PublicKioskConfig>(() => {
    const { operatorPin: _pin, ...rest } = DEFAULT_KIOSK_SETTINGS;
    return { ...rest, hasPin: true, razorpayConfigured: false };
  });

  const [flow, setFlow] = useState<FlowState>({
    screen: 'ATTRACT',
    format: null,
    sessionStatus: null,
    retakeUsed: false,
    privateMode: true,
  });

  const [quantity, setQuantity] = useState<StripQuantity>(6);
  const [style, setStyle] = useState<PhotoStyle>('colour');
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [activeSession, setActiveSession] = useState<KioskSession | null>(null);
  const [capturedPoses, setCapturedPoses] = useState<string[]>([]);
  const [captureFilter, setCaptureFilter] = useState<PhotoFilterPreset>('original');
  const [selectedLayout, setSelectedLayout] = useState<PrintLayoutId>('classic_strips');
  const [selectedTheme, setSelectedTheme] = useState<StripTheme | null>(null);
  const [photoEdits, setPhotoEdits] = useState<PhotoEditAdjustments>(DEFAULT_PHOTO_EDITS);
  const [composingPreview, setComposingPreview] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [paymentQrDataUrl, setPaymentQrDataUrl] = useState<string>('');
  const [paymentQrImageUrl, setPaymentQrImageUrl] = useState<string | undefined>(undefined);
  const [activePaymentGateway, setActivePaymentGateway] = useState<string | null>(null);
  const [paymentLinkUrl, setPaymentLinkUrl] = useState<string | null>(null);
  const [paymentExpiresAtMs, setPaymentExpiresAtMs] = useState<number | null>(null);
  const [paymentExpired, setPaymentExpired] = useState<boolean>(false);
  const [checkingPayment, setCheckingPayment] = useState<boolean>(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [initializingFormat, setInitializingFormat] = useState<PrintFormat | null>(null);
  const [initializingQty, setInitializingQty] = useState<StripQuantity | null>(null);
  const [galleryQrDataUrl, setGalleryQrDataUrl] = useState<string>('');
  const [galleryUrl, setGalleryUrl] = useState<string>('');
  const [boomerangDataUrl, setBoomerangDataUrl] = useState<string | null>(null);
  const [printImageSrc, setPrintImageSrc] = useState<string | null>(null);
  const [printCopies, setPrintCopies] = useState<number>(1);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const [printPaperSize, setPrintPaperSize] = useState<PrintPaperSize>(() => {
    try {
      return localStorage.getItem('clickmadi_paper_size') === 'a4' ? 'a4' : '4x6';
    } catch {
      return '4x6';
    }
  });
  const boothIdRef = useRef<string>(getOrCreateBoothId());

  const [poseIndex, setPoseIndex] = useState<number>(0);
  const [snapTriggerSeq, setSnapTriggerSeq] = useState<number>(0);
  const [cameraStatus, setCameraStatus] = useState<'live' | 'simulated' | 'idle' | 'error'>('idle');
  const [idleCountdown, setIdleCountdown] = useState<number>(22);
  const [paymentCountdown, setPaymentCountdown] = useState<number>(180);
  const [thanksCountdown, setThanksCountdown] = useState<number>(20);

  const [operatorOpen, setOperatorOpen] = useState(false);
  const [kioskClosedByAdmin, setKioskClosedByAdmin] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenBlocked, setFullscreenBlocked] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const initializingRef = useRef<boolean>(false);
  const paymentCheckInFlightRef = useRef<boolean>(false);
  const printCleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleChangePaperSize = useCallback((size: PrintPaperSize) => {
    setPrintPaperSize(size);
    try {
      localStorage.setItem('clickmadi_paper_size', size);
    } catch {
      // ignore
    }
    void logActivityToFirestore(
      'paper_size_changed',
      `Printer paper format changed to ${size === 'a4' ? 'A4' : '4×6'}`
    );
  }, []);

  useEffect(() => {
    if (!appAuth.authenticated) return;
    const unsubscribe = subscribeToCloudBoothSettings((cloud) => {
      const patch = cloudSettingsToPatch(cloud);
      setConfig((prev) => ({
        ...prev,
        ...patch,
        prices: {
          ...prev.prices,
          ...(patch.prices || {}),
        },
      }));
      setSoundEnabled(cloud.soundEnabled);
    });
    return () => unsubscribe();
  }, [appAuth.authenticated]);

  useEffect(() => {
    const onAfterPrint = () => {
      if (printCleanupTimerRef.current) {
        clearTimeout(printCleanupTimerRef.current);
        printCleanupTimerRef.current = null;
      }
      setPrintImageSrc(null);
    };
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('afterprint', onAfterPrint);
      if (printCleanupTimerRef.current) clearTimeout(printCleanupTimerRef.current);
    };
  }, []);

  const flowRef = useRef(flow);
  const activeSessionRef = useRef(activeSession);
  const previewDataUrlRef = useRef(previewDataUrl);
  useEffect(() => {
    flowRef.current = flow;
  }, [flow]);
  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);
  useEffect(() => {
    previewDataUrlRef.current = previewDataUrl;
  }, [previewDataUrl]);

  const checkAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/app/auth-status');
      if (res.ok) {
        const data = (await res.json()) as {
          authenticated: boolean;
          needsSetup: boolean;
          envManaged: boolean;
          brandName?: string;
        };
        setAppAuth({
          checked: true,
          authenticated: Boolean(data.authenticated),
          needsSetup: Boolean(data.needsSetup),
          envManaged: Boolean(data.envManaged),
          brandName: data.brandName || DEFAULT_KIOSK_SETTINGS.brandName,
        });
        return;
      }
    } catch {
      // ignore transient auth check error
    }
    setAppAuth((prev) => ({ ...prev, checked: true }));
  }, []);

  useEffect(() => {
    void checkAuthStatus();
  }, [checkAuthStatus]);

  useEffect(() => {
    if (!appAuth.authenticated) return;

    const params = new URLSearchParams(window.location.search);
    const resumeFromQuery = params.get('resumeSession');
    if (resumeFromQuery) {
      params.delete('resumeSession');
      const remaining = params.toString();
      const cleanUrl = remaining ? `${window.location.pathname}?${remaining}` : window.location.pathname;
      window.history.replaceState({}, '', cleanUrl);
    }

    const stored = readStoredFlow();
    const resumeSessionId = resumeFromQuery || stored?.sessionId || null;

    let cancelled = false;
    (async () => {
      let loadedConfig: PublicKioskConfig | null = null;
      try {
        const res = await fetch('/api/config');
        if (res.status === 401) {
          if (!cancelled) setAppAuth((prev) => ({ ...prev, authenticated: false }));
          return;
        }
        if (res.ok) {
          loadedConfig = (await res.json()) as PublicKioskConfig;
          if (!cancelled) {
            setConfig(loadedConfig);
            setSoundEnabled(loadedConfig.soundEnabled);
            setFlow((prev) =>
              prev.screen === 'ATTRACT' ? { ...prev, privateMode: loadedConfig!.privateMode } : prev
            );
          }
        }
      } catch {
        // ignore config load failure
      }

      if (!resumeSessionId || cancelled) return;

      try {
        const statusRes = await fetch(`/api/sessions/${encodeURIComponent(resumeSessionId)}/payment-status`);
        if (statusRes.status === 401) {
          if (!cancelled) setAppAuth((prev) => ({ ...prev, authenticated: false }));
          return;
        }
        if (!statusRes.ok) {
          clearStoredFlow();
          return;
        }
        const statusData = (await statusRes.json()) as {
          status?: string;
          paid?: boolean;
          expired?: boolean;
          session?: KioskSession;
          payment?: PaymentRecord | null;
        };
        const srvSession = statusData.session;
        if (!srvSession || cancelled) return;

        const restoredQty: StripQuantity =
          srvSession.format === 'newspaper'
            ? 6
            : srvSession.quantity === 12 || srvSession.quantity === 18
              ? srvSession.quantity
              : 6;
        const restoredStyle: PhotoStyle = srvSession.style || 'colour';

        if (statusData.paid) {
          setActiveSession(srvSession);
          setQuantity(restoredQty);
          setStyle(restoredStyle);
          setGalleryUrl(`${window.location.origin}/g/${srvSession.galleryToken}`);
          setPaymentExpired(false);
          setPaymentError(null);
          setFlow({
            screen: 'CAPTURE',
            format: srvSession.format,
            sessionStatus: 'paid',
            retakeUsed: Boolean(srvSession.retakeUsed),
            privateMode: loadedConfig?.privateMode ?? false,
          });
          return;
        }

        const canResumePayment =
          srvSession.status === 'awaiting_payment' ||
          (Boolean(resumeFromQuery) && srvSession.status === 'expired');

        if (canResumePayment && statusData.payment) {
          const pay = statusData.payment;
          setActiveSession(srvSession);
          setQuantity(restoredQty);
          setStyle(restoredStyle);
          setGalleryUrl(`${window.location.origin}/g/${srvSession.galleryToken}`);
          setActivePaymentGateway(pay.gateway);
          setPaymentQrImageUrl(pay.gateway === 'mock' ? undefined : pay.qrImageUrl);
          setPaymentLinkUrl(
            pay.gateway !== 'mock' && pay.qrPayload && /^https?:\/\//i.test(pay.qrPayload)
              ? pay.qrPayload
              : null
          );
          const expMs = pay.expiresAt ? new Date(pay.expiresAt).getTime() : null;
          setPaymentExpiresAtMs(expMs);
          setPaymentExpired(
            pay.gateway !== 'mock' &&
              (Boolean(statusData.expired) || Boolean(expMs && expMs <= Date.now()))
          );
          if (pay.gateway !== 'mock' && pay.qrPayload) {
            const qr = await QRCode.toDataURL(pay.qrPayload, { margin: 2, width: 360 });
            if (!cancelled) setPaymentQrDataUrl(qr);
          } else if (!cancelled) {
            setPaymentQrDataUrl('');
          }
          if (!cancelled) {
            setFlow({
              screen: 'PAYMENT',
              format: srvSession.format,
              sessionStatus: srvSession.status,
              retakeUsed: false,
              privateMode: loadedConfig?.privateMode ?? false,
            });
          }
          return;
        }

        clearStoredFlow();
      } catch {
        // ignore transient resume error
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [appAuth.authenticated]);

  useEffect(() => {
    if (
      activeSession?.id &&
      flow.format &&
      (flow.screen === 'PAYMENT' || flow.screen === 'CAPTURE' || flow.screen === 'PREVIEW')
    ) {
      saveStoredFlow({
        sessionId: activeSession.id,
        format: flow.format,
        quantity,
        style: flow.format === 'newspaper' ? 'sepia' : style,
        screen: flow.screen,
        retakeUsed: flow.retakeUsed,
        savedAt: Date.now(),
      });
    } else if (flow.screen === 'ATTRACT' || flow.screen === 'THANKS') {
      clearStoredFlow();
    }
  }, [activeSession?.id, flow.format, flow.retakeUsed, flow.screen, quantity, style]);

  const enterKioskScreenLock = useCallback(async (syncNative = false) => {
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      }
      setFullscreenBlocked(false);
    } catch {
      setFullscreenBlocked(true);
    }
    try {
      const navAny = navigator as unknown as {
        keyboard?: { lock?: (keys?: string[]) => Promise<void> };
      };
      await navAny.keyboard?.lock?.(['Escape', 'F11', 'F12']);
    } catch {
      // ignore if keyboard lock unsupported
    }
    try {
      if ('wakeLock' in navigator && !wakeLockRef.current) {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
        setWakeLockActive(true);
        wakeLockRef.current.addEventListener('release', () => {
          setWakeLockActive(false);
        });
      }
    } catch {
      // ignore if wakeLock unsupported
    }
    if (syncNative) {
      try {
        const winAny = window as unknown as {
          AndroidKiosk?: { setKioskLock?: (locked: boolean) => void };
          WindowsKiosk?: { setKioskLock?: (locked: boolean) => void };
        };
        winAny.AndroidKiosk?.setKioskLock?.(true);
        winAny.WindowsKiosk?.setKioskLock?.(true);
      } catch {
        // ignore if native bridge unavailable
      }
    }
  }, []);

  const exitKioskScreenLock = useCallback(async () => {
    try {
      const navAny = navigator as unknown as {
        keyboard?: { unlock?: () => void };
      };
      navAny.keyboard?.unlock?.();
    } catch {
      // ignore
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
        setWakeLockActive(false);
      }
    } catch {
      // ignore
    }
    try {
      const winAny = window as unknown as {
        AndroidKiosk?: { exitKiosk?: () => void };
        WindowsKiosk?: { exitKiosk?: () => void };
      };
      if (typeof winAny.AndroidKiosk?.exitKiosk === 'function') {
        winAny.AndroidKiosk.exitKiosk();
        return;
      }
      if (typeof winAny.WindowsKiosk?.exitKiosk === 'function') {
        winAny.WindowsKiosk.exitKiosk();
        return;
      }
    } catch {
      // ignore
    }
    setKioskClosedByAdmin(true);
    try {
      window.close();
    } catch {
      // ignore if browser blocks window.close()
    }
  }, []);

  const isStandaloneApp =
    typeof window !== 'undefined' &&
    (Boolean((window.navigator as { standalone?: boolean }).standalone) ||
      Boolean(window.matchMedia?.('(display-mode: fullscreen)').matches) ||
      Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
      Boolean((window as unknown as { AndroidKiosk?: { isNativeApp?: () => boolean } }).AndroidKiosk?.isNativeApp?.()) ||
      Boolean((window as unknown as { WindowsKiosk?: { isNativeApp?: () => boolean } }).WindowsKiosk?.isNativeApp?.()));
  const isEffectiveFullscreen = isFullscreen || isStandaloneApp;

  useEffect(() => {
    const onFs = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (active) {
        setFullscreenBlocked(false);
        const navAny = navigator as unknown as {
          keyboard?: { lock?: (keys?: string[]) => Promise<void> };
        };
        void navAny.keyboard?.lock?.(['Escape', 'F11']).catch(() => {});
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Fixed Kiosk Screen Guards: trap browser Back navigation, right-click, tab close, and escape keys while kioskLocked is active
  useEffect(() => {
    if (!appAuth.authenticated || !config.kioskLocked) return;

    window.history.pushState({ kiosk: true }, '', window.location.href);
    window.history.pushState({ kiosk: true }, '', window.location.href);
    const onPopState = (e: PopStateEvent) => {
      e.preventDefault();
      window.history.pushState({ kiosk: true }, '', window.location.href);
      window.history.pushState({ kiosk: true }, '', window.location.href);
    };
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';

      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const isBlockedShortcut =
        e.key === 'F11' ||
        e.key === 'F12' ||
        e.key === 'F5' ||
        (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) ||
        (mod && (key === 'w' || key === 'r' || key === 'l' || key === 't' || key === 'q')) ||
        (mod && e.shiftKey && (key === 'i' || key === 'j' || key === 'c')) ||
        (!inInput && e.key === 'Escape');

      if (isBlockedShortcut) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (e.key === 'Escape' || key === 'escape') {
          void enterKioskScreenLock();
        }
      }
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [appAuth.authenticated, config.kioskLocked]);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        setFullscreenBlocked(false);
      } else if (!config.kioskLocked) {
        await document.exitFullscreen();
      }
    } catch {
      setFullscreenBlocked(true);
    }
  }, [config.kioskLocked]);

  const toggleWakeLock = useCallback(async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
        setWakeLockActive(false);
        return;
      }
      if ('wakeLock' in navigator) {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
        setWakeLockActive(true);
        wakeLockRef.current.addEventListener('release', () => {
          setWakeLockActive(false);
        });
      }
    } catch {
      setWakeLockActive(false);
    }
  }, []);

  const handleEnterKioskMode = useCallback(async () => {
    await enterKioskScreenLock(true);
    try {
      const res = await fetch('/api/admin/kiosk-mode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({ action: 'enter' }),
      });
      if (res.ok) {
        const data = (await res.json()) as { config?: PublicKioskConfig };
        if (data.config) setConfig(data.config);
      }
    } catch {
      // keep local fullscreen lock
    }
    setConfig((prev) => ({ ...prev, kioskLocked: true }));
  }, [enterKioskScreenLock]);

  const resetAll = useCallback(() => {
    initializingRef.current = false;
    clearStoredFlow();
    setInitializingFormat(null);
    setInitializingQty(null);
    setFlow({
      screen: 'ATTRACT',
      format: null,
      sessionStatus: null,
      retakeUsed: false,
      privateMode: config.privateMode,
    });
    setActiveSession(null);
    setCapturedPoses([]);
    setCaptureFilter('original');
    setSelectedLayout('classic_strips');
    setSelectedTheme(null);
    setPhotoEdits(DEFAULT_PHOTO_EDITS);
    setComposingPreview(false);
    setPreviewDataUrl(null);
    setPreviewError(null);
    setPaymentQrDataUrl('');
    setPaymentQrImageUrl(undefined);
    setActivePaymentGateway(null);
    setPaymentLinkUrl(null);
    setPaymentExpiresAtMs(null);
    setPaymentExpired(false);
    setCheckingPayment(false);
    setPaymentError(null);
    setGalleryQrDataUrl('');
    setGalleryUrl('');
    setBoomerangDataUrl(null);
    setPoseIndex(0);
    setCameraStatus('idle');
  }, [config.privateMode]);

  const sendTelemetry = useCallback(
    (
      liveFrameDataUrl?: string | null,
      camStatus?: 'live' | 'simulated' | 'idle' | 'error',
      camError?: string | null
    ) => {
      if (!appAuth.authenticated) return;
      const f = flowRef.current;
      const activePoseTotal =
        f.screen === 'CAPTURE' ? (f.format === 'newspaper' ? 1 : config.poseCount) : 0;
      const pendingAmountInr =
        f.screen === 'PAYMENT'
          ? getSessionPriceAndSheets(
              f.format || 'strips',
              quantity,
              config.prices,
              f.privateMode
            ).priceInr
          : null;

      fetch('/api/kiosk/telemetry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({
          boothId: boothIdRef.current,
          screen: config.outOfService ? 'OUT_OF_SERVICE' : f.screen,
          activeSessionId: activeSessionRef.current?.id || null,
          pendingAmountInr,
          format: f.format,
          quantity: f.format === 'strips' ? quantity : f.format === 'newspaper' ? 1 : null,
          style: f.format === 'newspaper' ? 'sepia' : f.format ? style : null,
          poseIndex,
          poseTotal: activePoseTotal,
          cameraStatus: camStatus || cameraStatus,
          cameraError: camError !== undefined ? camError : undefined,
          cameraMonitorActive: Boolean(config.remoteWatchCamera),
          retakeUsed: f.retakeUsed,
          liveFrameDataUrl: liveFrameDataUrl !== undefined ? liveFrameDataUrl : undefined,
        }),
      })
        .then(async (res) => {
          if (res.status === 401) {
            setAppAuth((prev) => ({ ...prev, authenticated: false }));
            return;
          }
          if (res.ok) {
            const payload = (await res.json().catch(() => null)) as {
              config?: PublicKioskConfig;
            } | null;
            if (payload?.config) {
              setConfig((prev) => {
                const next = payload.config!;
                if (
                  prev.outOfService === next.outOfService &&
                  prev.remoteWatchCamera === next.remoteWatchCamera &&
                  prev.privateMode === next.privateMode &&
                  prev.paymentGateway === next.paymentGateway &&
                  prev.upiVpa === next.upiVpa &&
                  prev.razorpayConfigured === next.razorpayConfigured &&
                  prev.announcement === next.announcement &&
                  prev.simulatedCamera === next.simulatedCamera &&
                  prev.cameraFacing === next.cameraFacing &&
                  prev.mirrorPreview === next.mirrorPreview &&
                  prev.soundEnabled === next.soundEnabled &&
                  prev.autoPrintDialog === next.autoPrintDialog &&
                  prev.printerProfile === next.printerProfile &&
                  prev.selphyPrinterIp === next.selphyPrinterIp &&
                  prev.studioFillLight === next.studioFillLight &&
                  prev.stripTheme === next.stripTheme &&
                  prev.newspaperSubheadline === next.newspaperSubheadline &&
                  prev.outOfServiceMessage === next.outOfServiceMessage &&
                  prev.kioskLocked === next.kioskLocked &&
                  prev.voicePromptsEnabled === next.voicePromptsEnabled &&
                  prev.eventLogoEnabled === next.eventLogoEnabled &&
                  prev.hasEventLogo === next.hasEventLogo &&
                  prev.eventLogoUpdatedAt === next.eventLogoUpdatedAt &&
                  prev.lowPaperThreshold === next.lowPaperThreshold &&
                  prev.gstPercent === next.gstPercent &&
                  prev.gstin === next.gstin
                ) {
                  return prev;
                }
                setSoundEnabled(next.soundEnabled);
                return next;
              });
            }
          }
        })
        .catch(() => {});
    },
    [
      appAuth.authenticated,
      cameraStatus,
      config.outOfService,
      config.poseCount,
      config.prices,
      config.remoteWatchCamera,
      poseIndex,
      quantity,
      style,
    ]
  );

  // Send telemetry immediately on state changes + 6s heartbeat
  useEffect(() => {
    if (!appAuth.authenticated) return;
    sendTelemetry(
      flow.screen === 'ATTRACT' && !config.remoteWatchCamera ? null : undefined
    );
    const heartbeat = setInterval(() => sendTelemetry(), 6000);
    return () => clearInterval(heartbeat);
  }, [
    appAuth.authenticated,
    flow.screen,
    flow.format,
    flow.retakeUsed,
    poseIndex,
    config.outOfService,
    config.remoteWatchCamera,
    sendTelemetry,
  ]);

  // Persistent real-time binary WebSocket video publisher (auto-throttles to 0 fps when no admin is watching)
  const videoPublisherRef = useRef<LiveVideoPublisher | null>(null);
  useEffect(() => {
    if (!appAuth.authenticated) {
      videoPublisherRef.current?.destroy();
      videoPublisherRef.current = null;
      return;
    }

    const publisher = new LiveVideoPublisher({
      initialQuality: 'smooth',
      onControl: (msg) => {
        if (msg.action === 'flip_camera') {
          setConfig((prev) => ({
            ...prev,
            cameraFacing: prev.cameraFacing === 'environment' ? 'user' : 'environment',
          }));
        } else if (msg.action === 'toggle_mirror') {
          setConfig((prev) => ({ ...prev, mirrorPreview: !prev.mirrorPreview }));
        } else if (msg.action === 'toggle_fill_light') {
          setConfig((prev) => ({ ...prev, studioFillLight: !prev.studioFillLight }));
        }
      },
    });
    videoPublisherRef.current = publisher;
    publisher.start();

    return () => {
      publisher.destroy();
      if (videoPublisherRef.current === publisher) {
        videoPublisherRef.current = null;
      }
    };
  }, [appAuth.authenticated]);

  const sendTelemetryRef = useRef(sendTelemetry);
  useEffect(() => {
    sendTelemetryRef.current = sendTelemetry;
  }, [sendTelemetry]);

  const standbyMonitorActive =
    appAuth.authenticated &&
    Boolean(config.remoteWatchCamera) &&
    flow.screen !== 'CAPTURE' &&
    flow.screen !== 'PREVIEW';

  // Standby Live Camera Monitor piped straight into the WebSocket live video publisher (no 1s HTTP JPEG polling)
  useEffect(() => {
    if (!standbyMonitorActive) {
      if (flowRef.current.screen !== 'CAPTURE') {
        videoPublisherRef.current?.setSource({
          element: null,
          status: 'idle',
          facing: config.cameraFacing,
          mirror: config.mirrorPreview,
          error: null,
        });
      }
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId: number | null = null;
    let hiddenVideo: HTMLVideoElement | null = null;

    if (config.simulatedCamera || !navigator.mediaDevices?.getUserMedia) {
      const reason = !navigator.mediaDevices?.getUserMedia
        ? 'Live camera requires HTTPS or localhost on booth'
        : null;
      const simCanvas = document.createElement('canvas');
      simCanvas.width = 640;
      simCanvas.height = 480;
      const ctx = simCanvas.getContext('2d');
      let frame = 0;

      const drawSim = () => {
        if (cancelled || !ctx) return;
        frame += 1;
        const w = simCanvas.width;
        const h = simCanvas.height;
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, '#2A2520');
        grad.addColorStop(0.5, '#1B1916');
        grad.addColorStop(1, '#12110F');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        const pulse = Math.sin(frame * 0.04) * 28;
        const rad = ctx.createRadialGradient(w * 0.5 + pulse, h * 0.42, 16, w * 0.5, h * 0.45, w * 0.36);
        rad.addColorStop(0, 'rgba(245, 158, 11, 0.24)');
        rad.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.fillStyle = rad;
        ctx.fillRect(0, 0, w, h);

        ctx.strokeStyle = 'rgba(245, 242, 235, 0.24)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(w / 2, h * 0.39, 64, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#F5F2EB';
        ctx.font = '600 18px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('STANDBY TEST CAMERA LIVE', w / 2, h - 54);
        ctx.fillStyle = '#9D9587';
        ctx.font = '500 14px "JetBrains Mono", monospace';
        ctx.fillText(new Date().toLocaleTimeString(), w / 2, h - 28);

        rafId = requestAnimationFrame(drawSim);
      };

      drawSim();
      videoPublisherRef.current?.setSource({
        element: simCanvas,
        status: 'simulated',
        facing: config.cameraFacing,
        mirror: false,
        error: reason,
      });
      setCameraStatus('simulated');
      sendTelemetryRef.current(null, 'simulated', reason);

      return () => {
        cancelled = true;
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }

    const startMonitor = async () => {
      try {
        const isWin = /Windows/i.test(navigator.userAgent || '');
        let savedCamId = '';
        try {
          savedCamId = localStorage.getItem('clickmadi_camera_device_id') || '';
        } catch {
          // ignore
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: savedCamId
              ? {
                  deviceId: { ideal: savedCamId },
                  width: { ideal: 960 },
                  height: { ideal: 720 },
                  frameRate: { ideal: 24, max: 30 },
                }
              : isWin
                ? {
                    width: { ideal: 960 },
                    height: { ideal: 720 },
                    frameRate: { ideal: 24, max: 30 },
                  }
                : {
                    facingMode: { ideal: config.cameraFacing },
                    width: { ideal: 960 },
                    height: { ideal: 720 },
                    frameRate: { ideal: 24, max: 30 },
                  },
            audio: false,
          });
        } catch (err) {
          const name = err instanceof DOMException || err instanceof Error ? err.name : '';
          if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
            throw err;
          }
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const video = document.createElement('video');
        hiddenVideo = video;
        video.muted = true;
        video.autoplay = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('autoplay', '');
        video.style.cssText =
          'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;';
        document.body.appendChild(video);
        video.srcObject = stream;
        void video.play().catch(() => {});

        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearInterval(poller);
            clearTimeout(timeout);
            video.removeEventListener('loadeddata', onReady);
            video.removeEventListener('loadedmetadata', onReady);
            resolve();
          };
          const onReady = () => {
            if (video.videoWidth > 0) finish();
          };
          const poller = setInterval(() => {
            if (video.videoWidth > 0 && video.readyState >= 2) finish();
          }, 60);
          const timeout = setTimeout(finish, 3500);
          video.addEventListener('loadeddata', onReady);
          video.addEventListener('loadedmetadata', onReady);
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          video.remove();
          return;
        }

        videoPublisherRef.current?.setSource({
          element: video,
          status: 'live',
          facing: config.cameraFacing,
          mirror: config.mirrorPreview,
          error: null,
        });
        setCameraStatus('live');
        sendTelemetryRef.current(null, 'live', null);
      } catch (err) {
        if (!cancelled) {
          const name = err instanceof DOMException || err instanceof Error ? err.name : '';
          const msg =
            name === 'NotAllowedError' || name === 'PermissionDeniedError'
              ? 'Camera permission is blocked on the booth browser. Allow camera on the booth or switch to Test Cam.'
              : name === 'NotFoundError' || name === 'DevicesNotFoundError'
                ? 'No physical camera found on booth device. Switch to Test Cam to test remotely.'
                : name === 'NotReadableError' || name === 'TrackStartError'
                  ? 'Booth camera is busy in another app or tab.'
                  : 'Booth camera could not start for standby preview.';
          videoPublisherRef.current?.setSource({
            element: null,
            status: 'error',
            facing: config.cameraFacing,
            mirror: config.mirrorPreview,
            error: msg,
          });
          setCameraStatus('error');
          sendTelemetryRef.current(null, 'error', msg);
        }
      }
    };

    void startMonitor();

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (hiddenVideo) {
        try {
          hiddenVideo.srcObject = null;
          hiddenVideo.remove();
        } catch {
          // ignore
        }
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      if (flowRef.current.screen !== 'CAPTURE') {
        videoPublisherRef.current?.setSource({
          element: null,
          status: 'idle',
          facing: config.cameraFacing,
          mirror: config.mirrorPreview,
          error: null,
        });
      }
    };
  }, [standbyMonitorActive, config.cameraFacing, config.mirrorPreview, config.simulatedCamera]);

  const handlePrintRef = useRef<() => void>(() => {});
  const handleRetakeRef = useRef<() => void>(() => {});
  const handleStartCustomSessionRef = useRef<(payload?: Record<string, unknown>) => void>(() => {});

  // Real-time SSE connection for remote operator commands & live config updates
  useEffect(() => {
    if (!appAuth.authenticated) return;
    const es = new EventSource('/api/realtime/kiosk');

    es.addEventListener('config', (evt) => {
      try {
        const updated = JSON.parse((evt as MessageEvent).data) as PublicKioskConfig;
        setConfig(updated);
        setSoundEnabled(updated.soundEnabled);
        setFlow((prev) => ({ ...prev, privateMode: updated.privateMode }));
      } catch {
        // ignore
      }
    });

    es.addEventListener('command', (evt) => {
      try {
        const cmd = JSON.parse((evt as MessageEvent).data) as RemoteCommand;
        if (
          typeof cmd.payload?.targetBoothId === 'string' &&
          cmd.payload.targetBoothId !== boothIdRef.current
        ) {
          return;
        }
        if (cmd.type === 'LOCK_BOOTH') {
          resetAll();
          setAppAuth((prev) => ({ ...prev, authenticated: false }));
          return;
        } else if (cmd.type === 'RESET_TO_ATTRACT') {
          resetAll();
        } else if (cmd.type === 'START_FREE_SESSION') {
          setFlow({
            screen: 'FORMAT',
            format: null,
            sessionStatus: null,
            retakeUsed: false,
            privateMode: true,
          });
        } else if (cmd.type === 'START_CUSTOM_SESSION') {
          handleStartCustomSessionRef.current(cmd.payload);
        } else if (cmd.type === 'TRIGGER_SNAP') {
          if (flowRef.current.screen === 'CAPTURE') {
            setSnapTriggerSeq((n) => n + 1);
          }
        } else if (cmd.type === 'CONFIRM_PAYMENT') {
          const targetSid =
            typeof cmd.payload?.sessionId === 'string' ? cmd.payload.sessionId : '';
          if (!targetSid || targetSid === activeSessionRef.current?.id) {
            setPaymentExpired(false);
            setFlow((prev) =>
              prev.screen === 'PAYMENT' ? transitionFlow(prev, { type: 'PAYMENT_CONFIRMED' }) : prev
            );
          }
        } else if (cmd.type === 'TRIGGER_RETAKE') {
          if (flowRef.current.screen === 'PREVIEW') {
            handleRetakeRef.current();
          }
        } else if (cmd.type === 'FORCE_PRINT') {
          if (flowRef.current.screen === 'PREVIEW') {
            handlePrintRef.current();
          }
        } else if (cmd.type === 'SET_ANNOUNCEMENT') {
          const text = typeof cmd.payload?.announcement === 'string' ? cmd.payload.announcement : '';
          setConfig((prev) => ({ ...prev, announcement: text }));
        } else if (cmd.type === 'ENTER_KIOSK') {
          setKioskClosedByAdmin(false);
          setConfig((prev) => ({ ...prev, kioskLocked: true }));
          setFullscreenBlocked(false);
          try {
            const androidKiosk = (
              window as unknown as { AndroidKiosk?: { setKioskLock?: (locked: boolean) => void } }
            ).AndroidKiosk;
            androidKiosk?.setKioskLock?.(true);
          } catch {
            // ignore
          }
          void enterKioskScreenLock();
        } else if (cmd.type === 'EXIT_KIOSK') {
          resetAll();
          setOperatorOpen(false);
          setConfig((prev) => ({ ...prev, kioskLocked: false }));
          void exitKioskScreenLock();
        } else if (cmd.type === 'TOGGLE_CAMERA_MONITOR') {
          setConfig((prev) => ({
            ...prev,
            remoteWatchCamera:
              typeof cmd.payload?.enabled === 'boolean'
                ? cmd.payload.enabled
                : !prev.remoteWatchCamera,
          }));
        } else if (cmd.type === 'RELOAD_CONFIG') {
          fetch('/api/config')
            .then((r) => {
              if (r.status === 401) {
                setAppAuth((prev) => ({ ...prev, authenticated: false }));
                return null;
              }
              return r.ok ? r.json() : null;
            })
            .then((d: PublicKioskConfig | null) => d && setConfig(d))
            .catch(() => {});
        }
      } catch {
        // ignore
      }
    });

    es.onerror = () => {
      void checkAuthStatus();
    };

    return () => es.close();
  }, [
    appAuth.authenticated,
    checkAuthStatus,
    enterKioskScreenLock,
    exitKioskScreenLock,
    resetAll,
  ]);

  // Idle timer (paused while generating a Razorpay session so latency never drops selection)
  useEffect(() => {
    if (
      operatorOpen ||
      config.outOfService ||
      initializingFormat ||
      initializingQty ||
      (flow.screen !== 'FORMAT' && flow.screen !== 'QUANTITY')
    ) {
      return;
    }
    setIdleCountdown(config.idleSeconds);
    const interval = setInterval(() => {
      setIdleCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          resetAll();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [
    flow.screen,
    config.idleSeconds,
    config.outOfService,
    initializingFormat,
    initializingQty,
    operatorOpen,
    resetAll,
  ]);

  const checkActivePaymentStatus = useCallback(async (manual = false) => {
    const s = activeSessionRef.current;
    if (!s || flowRef.current.screen !== 'PAYMENT') return;
    if (paymentCheckInFlightRef.current && !manual) return;
    paymentCheckInFlightRef.current = true;
    if (manual) setCheckingPayment(true);
    try {
      const url = `/api/sessions/${encodeURIComponent(s.id)}/payment-status${manual ? '?force=1' : ''}`;
      const res = await fetch(url, { credentials: 'same-origin' });
      if (res.ok) {
        const data = (await res.json()) as { paid?: boolean; expired?: boolean };
        if (data.paid) {
          setPaymentExpired(false);
          setFlow((prev) =>
            prev.screen === 'PAYMENT' ? transitionFlow(prev, { type: 'PAYMENT_CONFIRMED' }) : prev
          );
        } else if (data.expired) {
          setPaymentExpired(true);
        }
      }
    } catch {
      // ignore transient network check error
    } finally {
      paymentCheckInFlightRef.current = false;
      if (manual) setCheckingPayment(false);
    }
  }, []);

  // Payment countdown + fast non-overlapping server polling + immediate focus/visibility/online re-check
  useEffect(() => {
    if (flow.screen !== 'PAYMENT' || operatorOpen) return;
    const deadlineMs = paymentExpiresAtMs ?? Date.now() + config.paymentTimeoutSeconds * 1000;

    const syncCountdown = () => {
      const remaining = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      setPaymentCountdown(remaining);
      if (remaining === 0) {
        setPaymentExpired(true);
      }
    };

    syncCountdown();
    void checkActivePaymentStatus(false);

    const countdownTimer = setInterval(syncCountdown, 1000);
    const pollTimer = setInterval(() => {
      void checkActivePaymentStatus(false);
    }, 1800);

    const onReturnCheck = () => {
      if (document.visibilityState === 'visible') {
        syncCountdown();
        void checkActivePaymentStatus(false);
      }
    };

    window.addEventListener('focus', onReturnCheck);
    window.addEventListener('online', onReturnCheck);
    document.addEventListener('visibilitychange', onReturnCheck);

    return () => {
      clearInterval(countdownTimer);
      clearInterval(pollTimer);
      window.removeEventListener('focus', onReturnCheck);
      window.removeEventListener('online', onReturnCheck);
      document.removeEventListener('visibilitychange', onReturnCheck);
    };
  }, [
    flow.screen,
    config.paymentTimeoutSeconds,
    paymentExpiresAtMs,
    operatorOpen,
    checkActivePaymentStatus,
  ]);

  // Keep user on expired screen for 60s before returning to Attract so they can tap Check or Retry
  useEffect(() => {
    if (flow.screen !== 'PAYMENT' || !paymentExpired || operatorOpen) return;
    const graceReset = setTimeout(() => {
      resetAll();
    }, 60000);
    return () => clearTimeout(graceReset);
  }, [flow.screen, paymentExpired, operatorOpen, resetAll]);

  useEffect(() => {
    if (flow.screen !== 'THANKS' || operatorOpen) return;
    setThanksCountdown(config.thanksSeconds);
    const interval = setInterval(() => {
      setThanksCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          resetAll();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [flow.screen, config.thanksSeconds, operatorOpen, resetAll]);

  const createBackendSessionAndPayment = useCallback(
    async (format: PrintFormat, qty: StripQuantity, selectedStyle: PhotoStyle, freeOverride = false) => {
      setPaymentError(null);
      setPaymentQrDataUrl('');
      setPaymentQrImageUrl(undefined);
      setActivePaymentGateway(null);
      setPaymentLinkUrl(null);
      setPaymentExpired(false);
      setPaymentExpiresAtMs(Date.now() + config.paymentTimeoutSeconds * 1000);

      try {
        const res = await fetch('/api/sessions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ClickMadi',
          },
          body: JSON.stringify({
            format,
            quantity: format === 'newspaper' ? 1 : qty,
            style: format === 'newspaper' ? 'sepia' : selectedStyle,
            forceFree: freeOverride,
            boothId: boothIdRef.current,
          }),
        });
        if (res.status === 401) {
          setAppAuth((prev) => ({ ...prev, authenticated: false }));
          return null;
        }
        if (!res.ok) return null;
        const session = (await res.json()) as KioskSession;
        setActiveSession(session);
        void logSessionToFirestore(session);
        void logActivityToFirestore(
          'session_created',
          `New ${format} session created (₹${session.priceInr})`,
          session.id
        );
        const url = `${window.location.origin}/g/${session.galleryToken}`;
        setGalleryUrl(url);

        if (!config.privateMode && !freeOverride && session.priceInr > 0) {
          const payRes = await fetch(`/api/sessions/${session.id}/payment`, {
            method: 'POST',
            headers: { 'X-Requested-With': 'ClickMadi' },
          });
          const payData = (await payRes.json()) as {
            payment?: PaymentRecord;
            alreadyPaid?: boolean;
            error?: string;
          };
          if (!payRes.ok || (!payData.payment && !payData.alreadyPaid)) {
            setPaymentError(payData.error || 'Could not initialize payment');
          } else if (payData.payment) {
            setActivePaymentGateway(payData.payment.gateway);
            if (payData.payment.expiresAt) {
              setPaymentExpiresAtMs(new Date(payData.payment.expiresAt).getTime());
            }
            if (payData.payment.gateway !== 'mock') {
              if (payData.payment.qrImageUrl) {
                setPaymentQrImageUrl(payData.payment.qrImageUrl);
              }
              if (payData.payment.qrPayload) {
                if (/^https?:\/\//i.test(payData.payment.qrPayload)) {
                  setPaymentLinkUrl(payData.payment.qrPayload);
                }
                const qr = await QRCode.toDataURL(payData.payment.qrPayload, {
                  margin: 2,
                  width: 360,
                });
                setPaymentQrDataUrl(qr);
              }
            }
          }
        }
        return session;
      } catch {
        return null;
      }
    },
    [config.paymentTimeoutSeconds, config.privateMode]
  );

  const handleStartCustomSession = useCallback(
    async (payload?: Record<string, unknown>) => {
      const fmt: PrintFormat = payload?.format === 'newspaper' ? 'newspaper' : 'strips';
      const qty: StripQuantity =
        fmt === 'newspaper'
          ? 6
          : payload?.quantity === 12 || payload?.quantity === 18
            ? payload.quantity
            : 6;
      const sty: PhotoStyle =
        fmt === 'newspaper'
          ? 'sepia'
          : payload?.style === 'bw'
            ? 'bw'
            : 'colour';
      const isFree = payload?.free !== false;

      setOperatorOpen(false);
      setQuantity(qty);
      setStyle(sty);
      setPoseIndex(0);
      setPreviewDataUrl(null);
      setPreviewError(null);

      await createBackendSessionAndPayment(fmt, qty, sty, isFree);
      setFlow({
        screen: isFree || config.privateMode ? 'CAPTURE' : 'PAYMENT',
        format: fmt,
        sessionStatus: isFree || config.privateMode ? 'paid' : 'awaiting_payment',
        retakeUsed: false,
        privateMode: isFree || config.privateMode,
      });
    },
    [config.privateMode, createBackendSessionAndPayment]
  );

  useEffect(() => {
    handleStartCustomSessionRef.current = (payload) => {
      void handleStartCustomSession(payload);
    };
  }, [handleStartCustomSession]);

  const handleStart = () => {
    playTapSound(soundEnabled);
    setFlow((prev) =>
      transitionFlow({ ...prev, privateMode: config.privateMode }, { type: 'START' })
    );
  };

  const handleSelectFormat = async (format: PrintFormat) => {
    if (initializingRef.current) return;
    playTapSound(soundEnabled);
    if (format === 'newspaper') {
      initializingRef.current = true;
      setInitializingFormat('newspaper');
      setStyle('sepia');
      try {
        await createBackendSessionAndPayment('newspaper', 6, 'sepia', flow.privateMode);
        setFlow((prev) =>
          prev.screen === 'FORMAT' ? transitionFlow(prev, { type: 'SELECT_FORMAT', format }) : prev
        );
      } finally {
        initializingRef.current = false;
        setInitializingFormat(null);
      }
      return;
    }
    setFlow((prev) => transitionFlow(prev, { type: 'SELECT_FORMAT', format }));
  };

  const handleSelectQuantity = async (qty: StripQuantity) => {
    if (initializingRef.current) return;
    initializingRef.current = true;
    setInitializingQty(qty);
    playTapSound(soundEnabled);
    setQuantity(qty);
    setStyle('colour');
    try {
      await createBackendSessionAndPayment('strips', qty, 'colour', flow.privateMode);
      setFlow((prev) =>
        prev.screen === 'QUANTITY' ? transitionFlow(prev, { type: 'SELECT_QUANTITY' }) : prev
      );
    } finally {
      initializingRef.current = false;
      setInitializingQty(null);
    }
  };

  const handleRetryPayment = async () => {
    if (initializingRef.current) return;
    initializingRef.current = true;
    playTapSound(soundEnabled);
    try {
      await createBackendSessionAndPayment(
        flow.format || 'strips',
        quantity,
        flow.format === 'newspaper' ? 'sepia' : style,
        flow.privateMode
      );
    } finally {
      initializingRef.current = false;
    }
  };

  const handleConfirmPayment = async () => {
    playTapSound(soundEnabled);
    setPaymentError(null);
    if (activeSession) {
      try {
        const res = await fetch(`/api/sessions/${activeSession.id}/confirm-payment`, {
          method: 'POST',
          headers: { 'X-Requested-With': 'ClickMadi' },
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          setPaymentError(err.error || 'Could not confirm sandbox payment');
          return;
        }
      } catch {
        setPaymentError('Network error while confirming sandbox payment');
        return;
      }
      if (activeSession) {
        void logSessionToFirestore({
          ...activeSession,
          status: 'paid',
        });
        void logActivityToFirestore(
          'payment_confirmed',
          `Payment confirmed for session ${activeSession.id.slice(0, 8)}`,
          activeSession.id
        );
      }
    }
    setPaymentExpired(false);
    setFlow((prev) => transitionFlow(prev, { type: 'PAYMENT_CONFIRMED' }));
  };

  const handleApplyCoupon = async (
    code: string
  ): Promise<{ ok: boolean; message?: string; error?: string }> => {
    const session = activeSessionRef.current;
    if (!session) return { ok: false, error: 'Start a session first.' };
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/apply-coupon`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({ code }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        freeUnlocked?: boolean;
        discountInr?: number;
        finalInr?: number;
        couponCode?: string;
        session?: KioskSession;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || 'Invalid promo code.' };
      }
      if (data.session) setActiveSession(data.session);
      if (data.freeUnlocked) {
        setPaymentExpired(false);
        setFlow((prev) => transitionFlow(prev, { type: 'PAYMENT_CONFIRMED' }));
        return { ok: true, message: 'Code unlocked a free session!' };
      }
      // Regenerate payment order for the new discounted amount
      const payRes = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/payment`, {
        method: 'POST',
        headers: { 'X-Requested-With': 'ClickMadi' },
      });
      if (payRes.ok) {
        const payData = (await payRes.json()) as { payment?: PaymentRecord };
        if (payData.payment) {
          setActivePaymentGateway(payData.payment.gateway);
          setPaymentQrImageUrl(payData.payment.gateway === 'mock' ? undefined : payData.payment.qrImageUrl);
          if (payData.payment.expiresAt) {
            setPaymentExpiresAtMs(new Date(payData.payment.expiresAt).getTime());
          }
          if (payData.payment.gateway !== 'mock' && payData.payment.qrPayload) {
            const qr = await QRCode.toDataURL(payData.payment.qrPayload, { margin: 2, width: 360 });
            setPaymentQrDataUrl(qr);
          } else {
            setPaymentQrDataUrl('');
          }
        }
      }
      return {
        ok: true,
        message: `Saved ₹${data.discountInr || 0}! New total: ₹${data.finalInr ?? session.priceInr}`,
      };
    } catch {
      return { ok: false, error: 'Network error applying promo code.' };
    }
  };

  const handleCaptureComplete = useCallback(
    (poses: string[]) => {
      const format = flow.format || 'strips';
      const initialFilter: PhotoFilterPreset =
        captureFilter !== 'original'
          ? captureFilter
          : format === 'newspaper'
            ? 'sepia'
            : style === 'bw'
              ? 'bw'
              : 'original';

      setCapturedPoses(poses);
      setSelectedLayout(format === 'newspaper' ? 'newspaper_4x6' : 'classic_strips');
      setSelectedTheme(null);
      setPhotoEdits({ ...DEFAULT_PHOTO_EDITS, filter: initialFilter });
      setPreviewDataUrl(null);
      setPreviewError(null);
      setCameraStatus('idle');
      if (activeSessionRef.current) {
        void logSessionToFirestore({
          ...activeSessionRef.current,
          status: 'capturing',
        });
        void logActivityToFirestore(
          'poses_captured',
          `Captured ${poses.length} poses for ${format}`,
          activeSessionRef.current.id
        );
      }
      setFlow((prev) => transitionFlow(prev, { type: 'CAPTURE_COMPLETE' }));
    },
    [captureFilter, flow.format, style]
  );

  // Compose & re-compose live preview whenever captured poses or editor adjustments change
  useEffect(() => {
    if (flow.screen !== 'PREVIEW' || capturedPoses.length === 0) return;

    let cancelled = false;
    const isInitial = !previewDataUrlRef.current;
    setComposingPreview(true);
    setPreviewError(null);

    const timer = setTimeout(() => {
      const format = flow.format || 'strips';
      const targetUrl =
        galleryUrl || `${window.location.origin}/g/${activeSession?.galleryToken || 'preview'}`;

      const eventLogoUrl =
        config.hasEventLogo && config.eventLogoEnabled
          ? `/api/event-logo?v=${encodeURIComponent(config.eventLogoUpdatedAt || '1')}`
          : null;

      composePrintDataUrl({
        format,
        layout: selectedLayout,
        style: selectedLayout === 'newspaper_4x6' || format === 'newspaper' ? 'sepia' : style,
        poses: capturedPoses,
        edits: photoEdits,
        brandName: config.brandName,
        brandFooter: config.brandFooter,
        stripTheme: selectedTheme || config.stripTheme,
        newspaperMasthead: config.newspaperMasthead,
        newspaperHeadline: config.newspaperHeadline,
        newspaperSubheadline: config.newspaperSubheadline,
        newspaperSize: config.newspaperSize,
        galleryUrl: targetUrl,
        eventLogoUrl,
      })
        .then(async (composed) => {
          if (cancelled) return;
          setPreviewDataUrl(composed);
          setComposingPreview(false);
          const thumb = await compressPreviewForTelemetry(composed);
          if (!cancelled) {
            sendTelemetry(thumb ?? undefined, 'idle');
          }
        })
        .catch(() => {
          if (cancelled) return;
          setComposingPreview(false);
          setPreviewError('Could not render photo preview. Tap Retake Once or Reset.');
          sendTelemetry(undefined, 'error');
        });
    }, isInitial ? 0 : 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    flow.screen,
    flow.format,
    capturedPoses,
    selectedLayout,
    selectedTheme,
    photoEdits,
    style,
    galleryUrl,
    activeSession?.galleryToken,
    config.brandName,
    config.brandFooter,
    config.stripTheme,
    config.newspaperMasthead,
    config.newspaperHeadline,
    config.newspaperSubheadline,
    config.newspaperSize,
    config.hasEventLogo,
    config.eventLogoEnabled,
    config.eventLogoUpdatedAt,
    sendTelemetry,
  ]);

  const handleRetake = useCallback(async () => {
    playTapSound(soundEnabled);
    if (activeSession) {
      await fetch(`/api/sessions/${activeSession.id}/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({
          type: 'retake_triggered',
          status: 'capturing',
          retakeUsed: true,
        }),
      }).catch(() => {});
    }
    setCapturedPoses([]);
    setSelectedLayout(flow.format === 'newspaper' ? 'newspaper_4x6' : 'classic_strips');
    setSelectedTheme(null);
    setPhotoEdits(DEFAULT_PHOTO_EDITS);
    setComposingPreview(false);
    setPreviewDataUrl(null);
    setPreviewError(null);
    setPoseIndex(0);
    setFlow((prev) => transitionFlow(prev, { type: 'RETAKE' }));
  }, [activeSession, soundEnabled]);

  const compressBtsDataUrl = useCallback((dataUrl: string): Promise<string> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 1280;
          let width = img.naturalWidth || img.width;
          let height = img.naturalHeight || img.height;
          if (!width || !height) {
            resolve(dataUrl);
            return;
          }
          if (width > maxDim || height > maxDim) {
            const scale = maxDim / Math.max(width, height);
            width = Math.round(width * scale);
            height = Math.round(height * scale);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL('image/jpeg', 0.82);
          resolve(compressed.startsWith('data:image/') ? compressed : dataUrl);
        } catch {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }, []);

  const triggerPrintImage = useCallback(
    (imageSrc: string, copies = 1) => {
      const safeCopies = Math.max(1, Math.min(6, Math.round(copies) || 1));
      setPrintNotice(null);

      // Windows browser / touch screen print target synchronous DOM flush
      flushSync(() => {
        setPrintCopies(safeCopies);
        setPrintImageSrc(imageSrc);
      });

      if (printCleanupTimerRef.current) {
        clearTimeout(printCleanupTimerRef.current);
      }
      printCleanupTimerRef.current = setTimeout(() => {
        setPrintImageSrc(null);
      }, 45000);

      if (activeSessionRef.current?.id) {
        void logPrintJobToFirestore(activeSessionRef.current.id, flowRef.current.format || 'strips', safeCopies);
      }

      // Pop up the Windows printer selection dialog directly
      try {
        printImageDirectly(imageSrc, printPaperSize, safeCopies);
        setPrintNotice(
          `Print option opened for ${safeCopies} ${printPaperSize === 'a4' ? 'A4' : '4×6'} sheet${safeCopies > 1 ? 's' : ''}. Select your printer and click Print.`
        );
      } catch (err) {
        console.warn('print error:', err);
        setPrintNotice('Could not open print dialog. Use Save to download PNG.');
      }
    },
    [printPaperSize]
  );

  const handlePrint = useCallback(async () => {
    playTapSound(soundEnabled);
    const activePreview = previewDataUrl || capturedPoses[0];
    const { sheetsCount: plannedSheets } = getSessionPriceAndSheets(
      flow.format || 'strips',
      quantity,
      config.prices,
      flow.privateMode
    );
    const copiesToPrint = flow.format === 'newspaper' ? 1 : Math.max(1, plannedSheets);

    // Synchronously open Windows printer selection dialog on user click
    if (activePreview && config.autoPrintDialog !== false) {
      triggerPrintImage(activePreview, copiesToPrint);
    }

    setFlow((prev) => transitionFlow(prev, { type: 'PRINT_SUCCESS' }));
    playSuccessChime(soundEnabled);

    if (activeSession) {
      void logSessionToFirestore({
        ...activeSession,
        status: 'printed',
      });
    }

    // Immediately show QR code if session already exists so guest doesn't wait
    let finalUrl = galleryUrl;
    if (activeSession?.galleryToken) {
      finalUrl = `${window.location.origin}/g/${activeSession.galleryToken}`;
      setGalleryUrl(finalUrl);
      QRCode.toDataURL(finalUrl, { margin: 1, width: 320 })
        .then((qr) => setGalleryQrDataUrl(qr))
        .catch(() => {});
    }

    if (!activePreview) return;

    let sessionToUpload = activeSession;
    if (!sessionToUpload) {
      sessionToUpload = await createBackendSessionAndPayment(
        flow.format || 'strips',
        quantity,
        style,
        true
      );
      if (sessionToUpload?.galleryToken) {
        finalUrl = `${window.location.origin}/g/${sessionToUpload.galleryToken}`;
        setGalleryUrl(finalUrl);
        QRCode.toDataURL(finalUrl, { margin: 1, width: 320 })
          .then((qr) => setGalleryQrDataUrl(qr))
          .catch(() => {});
      }
    }

    if (sessionToUpload) {
      const btsPhotos =
        capturedPoses.length > 0
          ? await Promise.all(capturedPoses.slice(0, 8).map((pose) => compressBtsDataUrl(pose)))
          : [];
      let boomerangGif: string | null = null;
      if (capturedPoses.length >= 2) {
        try {
          boomerangGif = await generateBoomerangGifDataUrl(capturedPoses.slice(0, 6), {
            width: 360,
            height: 270,
            delayMs: 280,
            caption: photoEdits.caption || undefined,
          });
          if (boomerangGif) setBoomerangDataUrl(boomerangGif);
        } catch {
          boomerangGif = null;
        }
      }
      const payloadBody = JSON.stringify({
        dataUrl: activePreview,
        btsPhotos,
        boomerangGif: boomerangGif || undefined,
      });
      const retryDelays = [0, 450, 1100];
      for (const delay of retryDelays) {
        if (delay > 0) {
          await new Promise((r) => setTimeout(r, delay));
        }
        try {
          const res = await fetch(`/api/sessions/${sessionToUpload.id}/final`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'ClickMadi',
            },
            credentials: 'same-origin',
            body: payloadBody,
          });
          if (res.ok) {
            const data = (await res.json()) as {
              mediaRemaining: number;
              galleryUrl?: string;
              token?: string;
            };
            const resolvedUrl = `${window.location.origin}/g/${data.token || sessionToUpload.galleryToken}`;
            finalUrl = resolvedUrl;
            setGalleryUrl(resolvedUrl);
            setConfig((prev) => ({ ...prev, mediaRemaining: data.mediaRemaining }));
            break;
          }
          if (res.status >= 400 && res.status < 500) {
            break;
          }
        } catch {
          // retry on transient network error
        }
      }
    }

    if (finalUrl) {
      try {
        const qr = await QRCode.toDataURL(finalUrl, { margin: 1, width: 320 });
        setGalleryQrDataUrl(qr);
      } catch {
        // ignore QR generation failure
      }
    }
  }, [
    activeSession,
    capturedPoses,
    compressBtsDataUrl,
    config.autoPrintDialog,
    config.prices,
    createBackendSessionAndPayment,
    flow.format,
    flow.privateMode,
    galleryUrl,
    photoEdits.caption,
    previewDataUrl,
    quantity,
    soundEnabled,
    style,
    triggerPrintImage,
  ]);

  useEffect(() => {
    handlePrintRef.current = handlePrint;
  }, [handlePrint]);
  useEffect(() => {
    handleRetakeRef.current = handleRetake;
  }, [handleRetake]);

  const handleBack = () => {
    if (initializingRef.current) return;
    playTapSound(soundEnabled);
    if (flow.screen === 'PAYMENT' && activeSession) {
      fetch(`/api/sessions/${activeSession.id}/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({ type: 'payment_cancelled', status: 'cancelled' }),
      }).catch(() => {});
      clearStoredFlow();
      setActiveSession(null);
      setPaymentLinkUrl(null);
      setPaymentExpiresAtMs(null);
      setPaymentExpired(false);
    }
    setFlow((prev) => transitionFlow(prev, { type: 'BACK' }));
  };

  const handleLockBooth = useCallback(async () => {
    setOperatorOpen(false);
    await fetch('/api/app/logout', {
      method: 'POST',
      headers: { 'X-Requested-With': 'ClickMadi' },
    }).catch(() => {});
    resetAll();
    setAppAuth((prev) => ({ ...prev, authenticated: false }));
  }, [resetAll]);

  const { priceInr, sheetsCount } = useMemo(() => {
    return getSessionPriceAndSheets(
      flow.format || 'strips',
      quantity,
      config.prices,
      flow.privateMode
    );
  }, [flow.format, flow.privateMode, quantity, config.prices]);

  const stepLabel = useMemo(() => {
    if (config.outOfService) return 'Paused';
    switch (flow.screen) {
      case 'FORMAT':
        return 'Step 1 · Choose Format';
      case 'QUANTITY':
        return 'Step 2 · Photo Pack';
      case 'PAYMENT':
        return 'Step 3 · Payment';
      case 'CAPTURE':
        return 'Camera Live';
      case 'PREVIEW':
        return 'Edit & Review';
      case 'PRINTING':
        return 'Saving Photo';
      case 'THANKS':
        return 'Complete';
      default:
        return '';
    }
  }, [config.outOfService, flow.screen]);

  const progressPercent = useMemo(() => {
    switch (flow.screen) {
      case 'FORMAT':
        return 20;
      case 'QUANTITY':
        return 42;
      case 'PAYMENT':
        return 62;
      case 'CAPTURE':
        return 78;
      case 'PREVIEW':
        return 88;
      case 'PRINTING':
        return 95;
      case 'THANKS':
        return 100;
      default:
        return 0;
    }
  }, [flow.screen]);

  const activePoseCount = flow.format === 'newspaper' ? 1 : config.poseCount;

  if (!appAuth.checked) {
    return (
      <div className="h-[100dvh] w-screen studio-canvas text-[#A89F91] flex items-center justify-center text-lg">
        Checking private booth session...
      </div>
    );
  }

  if (!appAuth.authenticated) {
    return (
      <AppLoginScreen
        brandName={appAuth.brandName}
        needsSetup={appAuth.needsSetup}
        envManaged={appAuth.envManaged}
        onAuthenticated={() =>
          setAppAuth((prev) => ({ ...prev, authenticated: true, needsSetup: false }))
        }
        onOpenRemoteAdmin={onOpenRemoteAdmin}
      />
    );
  }

  return (
    <>
      <div
        onPointerDownCapture={() => {
          const skipLockOnResultScreen =
            flow.screen === 'PREVIEW' ||
            flow.screen === 'PRINTING' ||
            flow.screen === 'THANKS';
          if (
            !skipLockOnResultScreen &&
            config.kioskLocked &&
            document.fullscreenEnabled &&
            !document.fullscreenElement
          ) {
            void enterKioskScreenLock(false);
          }
        }}
        onClickCapture={() => {
          const skipLockOnResultScreen =
            flow.screen === 'PREVIEW' ||
            flow.screen === 'PRINTING' ||
            flow.screen === 'THANKS';
          if (
            !skipLockOnResultScreen &&
            config.kioskLocked &&
            document.fullscreenEnabled &&
            !document.fullscreenElement
          ) {
            void enterKioskScreenLock(false);
          }
        }}
        className="no-print fixed inset-0 h-[100dvh] w-screen flex flex-col overflow-hidden z-40 studio-canvas text-[#F5F2EB]"
      >
        {/* Subtle progress rail along the top edge during active sessions */}
        {progressPercent > 0 && !config.outOfService && (
          <div className="h-[3px] w-full bg-[#24201A] shrink-0">
            <div
              className="h-full bg-amber-400 transition-all duration-300 ease-out"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        )}

        <header className="flex items-center justify-between gap-6 px-6 sm:px-10 py-3.5 border-b border-[#25211B]/80 shrink-0">
          <div className="flex items-center gap-3.5 min-w-0">
            <span className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#F5F2EB] whitespace-nowrap shrink-0">
              {config.brandName}
            </span>
            {stepLabel && (
              <>
                <span className="text-[#4B443A]" aria-hidden="true">
                  /
                </span>
                <span className="text-sm sm:text-base font-medium text-[#B8B1A3] truncate">
                  {stepLabel}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {(flow.screen === 'FORMAT' || flow.screen === 'QUANTITY') &&
              !config.outOfService &&
              idleCountdown <= 8 && (
                <span className="font-mono text-sm sm:text-base text-amber-400 tabular-nums mr-1.5 whitespace-nowrap">
                  Resetting in {idleCountdown}s
                </span>
              )}

            {!config.kioskLocked && (
              <button
                type="button"
                onClick={() => void handleEnterKioskMode()}
                className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <Maximize2 className="w-4 h-4" />
                <span>Lock to Screen</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSoundEnabled((s) => !s)}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-[#1A1815] hover:bg-[#26221D] border border-[#2E2A24] text-[#D7D0C3] flex items-center justify-center transition-colors"
              aria-label={soundEnabled ? 'Mute sound' : 'Enable sound'}
              title={soundEnabled ? 'Mute sound' : 'Enable sound'}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setOperatorOpen(true)}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-[#1A1815] hover:bg-[#26221D] border border-[#2E2A24] text-[#8E8679] hover:text-[#F5F2EB] flex items-center justify-center transition-colors"
              aria-label="Operator Console"
              title="Operator Console"
            >
              <Lock className="w-4 h-4" />
            </button>
          </div>
        </header>

        {config.announcement && config.announcement.trim().length > 0 && !config.outOfService && (
          <div className="mx-6 sm:mx-10 mt-3 px-4 py-2 rounded-xl bg-amber-400/12 border border-amber-400/35 text-amber-200 text-sm sm:text-base font-medium text-center shrink-0">
            {config.announcement}
          </div>
        )}

        <main key={config.outOfService ? 'OOS' : flow.screen} className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain touch-pan-y animate-screen-enter">
          {config.outOfService ? (
            <OutOfServiceScreen message={config.outOfServiceMessage} />
          ) : (
            <>
              {flow.screen === 'ATTRACT' && (
                <AttractScreen config={config} onStart={handleStart} />
              )}

              {flow.screen === 'FORMAT' && (
                <FormatScreen
                  privateMode={flow.privateMode}
                  prices={config.prices}
                  newspaperSize={config.newspaperSize}
                  poseCount={config.poseCount}
                  initializingFormat={initializingFormat}
                  onSelect={handleSelectFormat}
                  onBack={handleBack}
                />
              )}

              {flow.screen === 'QUANTITY' && (
                <QuantityScreen
                  privateMode={flow.privateMode}
                  prices={config.prices}
                  initializingQty={initializingQty}
                  onSelect={handleSelectQuantity}
                  onBack={handleBack}
                />
              )}

              {flow.screen === 'PAYMENT' && (
                <PaymentScreen
                  priceInr={activeSession?.priceInr ?? priceInr}
                  gateway={activePaymentGateway || config.paymentGateway}
                  qrDataUrl={paymentQrDataUrl}
                  qrImageUrl={paymentQrImageUrl}
                  paymentLinkUrl={paymentLinkUrl}
                  paymentError={paymentError}
                  paymentExpired={paymentExpired}
                  checkingPayment={checkingPayment}
                  secondsLeft={paymentCountdown}
                  appliedCouponCode={activeSession?.couponCode || null}
                  discountInr={activeSession?.discountInr || 0}
                  onApplyCoupon={handleApplyCoupon}
                  onConfirmTestPayment={handleConfirmPayment}
                  onCheckPayment={() => void checkActivePaymentStatus(true)}
                  onRetryPayment={() => void handleRetryPayment()}
                  onCancelToStart={resetAll}
                  onBack={handleBack}
                />
              )}

              {flow.screen === 'CAPTURE' && (
                <CameraCapture
                  poseCount={activePoseCount}
                  countdownSeconds={config.countdownSeconds}
                  mirrorPreview={config.mirrorPreview}
                  cameraFacing={config.cameraFacing}
                  simulatedCamera={config.simulatedCamera}
                  soundEnabled={soundEnabled}
                  voicePromptsEnabled={config.voicePromptsEnabled ?? true}
                  photoStyle={flow.format === 'newspaper' ? 'sepia' : style}
                  selectedFilter={
                    captureFilter !== 'original'
                      ? captureFilter
                      : flow.format === 'newspaper'
                        ? 'sepia'
                        : style === 'bw'
                          ? 'bw'
                          : 'original'
                  }
                  onSelectFilter={setCaptureFilter}
                  studioFillLight={config.studioFillLight}
                  isRetake={flow.retakeUsed}
                  snapTriggerSeq={snapTriggerSeq}
                  onLiveFrame={(frame, status) => {
                    setCameraStatus(status);
                    sendTelemetry(
                      frame || undefined,
                      status,
                      status === 'error'
                        ? 'Camera failed or permission blocked on booth browser.'
                        : null
                    );
                  }}
                  onVideoSourceChange={(source) => {
                    videoPublisherRef.current?.setSource({
                      element: source.element,
                      status: source.status,
                      facing: source.facing,
                      mirror: source.mirror,
                      error:
                        source.status === 'error'
                          ? 'Camera failed or permission blocked on booth browser.'
                          : null,
                    });
                  }}
                  onPoseProgress={(idx) => setPoseIndex(idx)}
                  onComplete={handleCaptureComplete}
                  onCancel={resetAll}
                />
              )}

              {flow.screen === 'PREVIEW' && (
                <PreviewScreen
                  previewDataUrl={previewDataUrl}
                  previewError={previewError}
                  composing={composingPreview}
                  retakeUsed={flow.retakeUsed}
                  format={flow.format || 'strips'}
                  sheetsCount={flow.format === 'newspaper' ? 1 : sheetsCount}
                  autoPrintEnabled={config.autoPrintDialog !== false}
                  paperSize={printPaperSize}
                  printNotice={printNotice}
                  edits={photoEdits}
                  selectedLayout={selectedLayout}
                  selectedTheme={selectedTheme || config.stripTheme}
                  onSelectLayout={setSelectedLayout}
                  onSelectTheme={setSelectedTheme}
                  onChangeEdits={setPhotoEdits}
                  onChangePaperSize={handleChangePaperSize}
                  onSaveAndShare={() => void handlePrint()}
                  onRetake={handleRetake}
                />
              )}

              {flow.screen === 'PRINTING' && (
                <PrintingScreen
                  autoPrintEnabled={config.autoPrintDialog !== false}
                  printNotice={printNotice}
                  onPrintAgain={
                    previewDataUrl || capturedPoses[0]
                      ? () =>
                          void triggerPrintImage(
                            (previewDataUrl || capturedPoses[0])!,
                            flow.format === 'newspaper' ? 1 : sheetsCount
                          )
                      : undefined
                  }
                />
              )}

              {flow.screen === 'THANKS' && (
                <ThanksScreen
                  qrDataUrl={galleryQrDataUrl}
                  galleryUrl={galleryUrl}
                  previewDataUrl={previewDataUrl || capturedPoses[0] || null}
                  btsPhotos={capturedPoses}
                  boomerangDataUrl={boomerangDataUrl}
                  secondsLeft={thanksCountdown}
                  retentionHours={config.galleryRetentionHours}
                  printNotice={printNotice}
                  onPrintNow={
                    previewDataUrl || capturedPoses[0]
                      ? () =>
                          void triggerPrintImage(
                            (previewDataUrl || capturedPoses[0])!,
                            flow.format === 'newspaper' ? 1 : sheetsCount
                          )
                      : undefined
                  }
                  onDone={resetAll}
                />
              )}
            </>
          )}
        </main>
      </div>

      {operatorOpen && (
        <OperatorModal
          config={config}
          isFullscreen={isFullscreen}
          wakeLockActive={wakeLockActive}
          onToggleFullscreen={toggleFullscreen}
          onToggleWakeLock={toggleWakeLock}
          onPrintImage={(src) => void triggerPrintImage(src, 1)}
          onOpenRemoteAdmin={() => {
            setOperatorOpen(false);
            onOpenRemoteAdmin();
          }}
          onEnterKiosk={() => void handleEnterKioskMode()}
          onLockBooth={() => void handleLockBooth()}
          onConfigUpdated={(next) => {
            setConfig(next);
            setSoundEnabled(next.soundEnabled);
            setFlow((prev) => ({ ...prev, privateMode: next.privateMode }));
          }}
          onClose={() => setOperatorOpen(false)}
        />
      )}

      {printImageSrc && (
        <>
          <style>
            {`@media print { @page { size: ${
              printPaperSize === 'a4' ? 'A4 portrait' : '4in 6in'
            }; margin: ${printPaperSize === 'a4' ? '6mm' : '0'}; } }`}
          </style>
          <div className="hidden print-only-stack">
            {Array.from({ length: printCopies }).map((_, i) => (
              <img
                key={i}
                src={printImageSrc}
                alt={`Studio Print Sheet ${i + 1}`}
                className="print-only-sheet"
              />
            ))}
          </div>
        </>
      )}

      {/* Booth Closed Overlay (shown in browser/PWA when Admin clicks Exit Kiosk) */}
      {kioskClosedByAdmin && (
        <div className="no-print fixed inset-0 z-[95] bg-[#141311] flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-[#1C1A17] border border-[#342F27] rounded-2xl p-6 sm:p-8 space-y-5 shadow-2xl text-center">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-red-500/15 border border-red-400/40 flex items-center justify-center text-red-300">
              <Lock className="w-7 h-7" />
            </div>
            <div className="space-y-2">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-[#F5F2EB]">
                Booth Closed
              </h2>
              <p className="text-sm sm:text-base text-[#B8B1A3] leading-relaxed">
                Admin exited kiosk mode and closed the photo booth. You can close this window or reopen the booth below.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <button
                type="button"
                onClick={() => {
                  setKioskClosedByAdmin(false);
                  void handleEnterKioskMode();
                }}
                className="w-full min-h-[56px] rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-extrabold text-lg transition-colors"
              >
                Reopen Booth in Kiosk Mode
              </button>
              <button
                type="button"
                onClick={() => {
                  onOpenRemoteAdmin();
                }}
                className="w-full min-h-[48px] rounded-xl bg-[#26231E] hover:bg-[#322E27] border border-[#3A342B] text-[#F5F2EB] font-semibold text-sm transition-colors"
              >
                Open Admin Portal
              </button>
            </div>
          </div>
        </div>
      )}

    </>
  );
}

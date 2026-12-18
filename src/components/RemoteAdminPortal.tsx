import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Banknote,
  BarChart3,
  Bell,
  BellOff,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FlipHorizontal,
  LogOut,
  Maximize2,
  Megaphone,
  Monitor,
  PauseCircle,
  Pencil,
  PlayCircle,
  Power,
  Printer,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Sun,
  SwitchCamera,
  Tag,
  Trash2,
  Upload,
  Video,
  Volume2,
  VolumeX,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type {
  AnalyticsReport,
  BoothDevice,
  CouponCode,
  CouponDiscountType,
  KioskScreen,
  KioskSession,
  KioskSettings,
  LiveKioskTelemetry,
  PaymentGatewayMode,
  PaymentRecord,
  PhotoStyle,
  PrintFormat,
  PrintJobRecord,
  PublicKioskConfig,
  RemoteCommandType,
  StripQuantity,
  StripTheme,
} from '../lib/kioskTypes';
import { playSuccessChime, playTapSound } from '../lib/sound';
import {
  buildLiveVideoWsUrl,
  VIDEO_QUALITY_PRESETS,
  type LiveVideoStatusMessage,
  type VideoQualityPreset,
} from '../lib/liveVideoClient';
import { PWAInstallButton } from './PWAInstallButton';

interface ActivityItem {
  id: string;
  type: string;
  message: string;
  sessionId?: string;
  createdAt: string;
}

interface AdminOverview {
  telemetry: LiveKioskTelemetry;
  config: PublicKioskConfig;
  sessions: KioskSession[];
  payments: PaymentRecord[];
  activity: ActivityItem[];
  coupons?: CouponCode[];
  printJobs?: PrintJobRecord[];
  booths?: BoothDevice[];
  analytics?: AnalyticsReport;
  summary: {
    totalSessions: number;
    todayCount: number;
    totalSheetsPrinted: number;
    todayRevenueInr: number;
    totalRevenueInr: number;
    pendingRefundsCount: number;
    mediaRemaining: number;
    mediaCapacity: number;
  };
}

type AdminSection = 'monitor' | 'payments' | 'sessions' | 'analytics' | 'settings';

const FLOW_STEPS: { id: KioskScreen; label: string }[] = [
  { id: 'ATTRACT', label: 'Start' },
  { id: 'FORMAT', label: 'Format' },
  { id: 'QUANTITY', label: 'Qty' },
  { id: 'PAYMENT', label: 'Pay' },
  { id: 'CAPTURE', label: 'Cam' },
  { id: 'PREVIEW', label: 'Review' },
  { id: 'PRINTING', label: 'Print' },
  { id: 'THANKS', label: 'QR' },
];

function escapeCsvCell(value: unknown): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

function getLocalDateKey(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function downloadCsv(filename: string, headers: string[], rows: unknown[][]): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function RemoteAdminPortal() {
  const [authStatus, setAuthStatus] = useState<{
    checked: boolean;
    authenticated: boolean;
    needsSetup: boolean;
    envManaged: boolean;
  }>({ checked: false, authenticated: false, needsSetup: false, envManaged: false });

  const [token, setToken] = useState<string | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  const [section, setSection] = useState<AdminSection>('monitor');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [telemetry, setTelemetry] = useState<LiveKioskTelemetry | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [draft, setDraft] = useState<Partial<KioskSettings>>({});
  const draftInitializedRef = useRef(false);
  const draftDirtyRef = useRef(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [paymentFilter, setPaymentFilter] = useState<string>('all');
  const [galleryFilter, setGalleryFilter] = useState<'all' | 'strips' | 'newspaper' | 'printed'>('all');
  const [refundNotes, setRefundNotes] = useState<Record<string, string>>({});
  const [commandFeedback, setCommandFeedback] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const [soundAlerts, setSoundAlerts] = useState(true);
  const prevScreenRef = useRef<KioskScreen | null>(null);

  const [announcementInput, setAnnouncementInput] = useState('');
  const [pauseMessageInput, setPauseMessageInput] = useState('');
  const announcementDirtyRef = useRef(false);
  const pauseMessageDirtyRef = useRef(false);
  const sectionRef = useRef<AdminSection>(section);
  const soundAlertsRef = useRef<boolean>(soundAlerts);
  useEffect(() => {
    sectionRef.current = section;
  }, [section]);
  useEffect(() => {
    soundAlertsRef.current = soundAlerts;
  }, [soundAlerts]);
  const [vipFormat, setVipFormat] = useState<PrintFormat>('strips');
  const [vipQuantity, setVipQuantity] = useState<StripQuantity>(6);
  const [vipStyle, setVipStyle] = useState<PhotoStyle>('colour');
  const [vipFree, setVipFree] = useState(true);
  const [lightboxSession, setLightboxSession] = useState<KioskSession | null>(null);

  const [rzpTestResult, setRzpTestResult] = useState<{
    loading: boolean;
    ok?: boolean;
    message?: string;
  }>({ loading: false });
  const [confirmClearScope, setConfirmClearScope] = useState<'test_and_expired' | 'all' | null>(null);
  const [clearLoading, setClearLoading] = useState(false);
  const [feedbackIsError, setFeedbackIsError] = useState(false);
  const feedbackTimerRef = useRef<number | null>(null);

  // Event branding logo upload state
  const [logoUploading, setLogoUploading] = useState(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  // Promo codes / coupons state
  const [couponCodeInput, setCouponCodeInput] = useState('');
  const [couponTypeInput, setCouponTypeInput] = useState<CouponDiscountType>('percent');
  const [couponValueInput, setCouponValueInput] = useState<number>(20);
  const [couponMaxUsesInput, setCouponMaxUsesInput] = useState<string>('');
  const [couponNoteInput, setCouponNoteInput] = useState('');
  const [couponSaving, setCouponSaving] = useState(false);

  // Printer safeguards state
  const [printerCheckLoading, setPrinterCheckLoading] = useState(false);
  const [printerCheckResult, setPrinterCheckResult] = useState<{
    status: string;
    message: string;
    checkedAt?: string;
  } | null>(null);

  // Multi-booth targeting & rename state
  const [selectedBoothId, setSelectedBoothId] = useState<string | null>(null);
  const [editingBoothId, setEditingBoothId] = useState<string | null>(null);
  const [boothLabelInput, setBoothLabelInput] = useState('');

  // Real-time binary WebSocket live video viewer state
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fullscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveVideoWsRef = useRef<WebSocket | null>(null);
  const videoPausedRef = useRef(false);
  const videoStatsRef = useRef({ frames: 0, bytes: 0, lastReport: performance.now(), lastFrameAt: 0 });
  const decodingRef = useRef(false);
  const [liveVideoConnected, setLiveVideoConnected] = useState(false);
  const [liveVideoActive, setLiveVideoActive] = useState(false);
  const [liveVideoPaused, setLiveVideoPaused] = useState(false);
  const [liveVideoFullscreen, setLiveVideoFullscreen] = useState(false);
  const [liveVideoQuality, setLiveVideoQuality] = useState<VideoQualityPreset>('smooth');
  const [liveVideoFps, setLiveVideoFps] = useState(0);
  const [liveVideoKbps, setLiveVideoKbps] = useState(0);
  const [liveVideoResolution, setLiveVideoResolution] = useState<{ w: number; h: number }>({
    w: 640,
    h: 480,
  });
  const [liveVideoStatus, setLiveVideoStatus] = useState<LiveVideoStatusMessage | null>(null);
  const [videoReconnectNonce, setVideoReconnectNonce] = useState(0);

  const showToast = useCallback((message: string, isError = false, durationMs = 3500) => {
    setFeedbackIsError(isError);
    setCommandFeedback(message);
    if (feedbackTimerRef.current) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setCommandFeedback(null);
      setFeedbackIsError(false);
    }, durationMs);
  }, []);

  const isSignedIn = authStatus.authenticated || Boolean(token);

  const getAdminHeaders = useCallback(
    (includeJson = false): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Requested-With': 'ClickMadi',
      };
      if (includeJson) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;
      return headers;
    },
    [token]
  );

  const updateDraft = useCallback(
    (updater: Partial<KioskSettings> | ((prev: Partial<KioskSettings>) => Partial<KioskSettings>)) => {
      draftDirtyRef.current = true;
      setDraft((prev) => (typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }));
    },
    []
  );

  useEffect(() => {
    fetch('/api/admin/auth-status')
      .then((r) => r.json())
      .then((data: { authenticated?: boolean; needsSetup: boolean; envManaged: boolean }) => {
        setAuthStatus({
          checked: true,
          authenticated: Boolean(data.authenticated),
          needsSetup: Boolean(data.needsSetup),
          envManaged: Boolean(data.envManaged),
        });
      })
      .catch(() => {
        setAuthStatus({
          checked: true,
          authenticated: false,
          needsSetup: false,
          envManaged: false,
        });
      });
  }, []);

  const handleSessionExpired = useCallback(() => {
    setToken(null);
    setAuthStatus((prev) => ({ ...prev, authenticated: false }));
  }, []);

  const loadOverview = useCallback(
    async (syncDraft = false) => {
      try {
        const tzOffset = new Date().getTimezoneOffset();
        const res = await fetch(`/api/admin/overview?tzOffset=${encodeURIComponent(String(tzOffset))}`, {
          headers: getAdminHeaders(),
          credentials: 'same-origin',
        });
        if (res.status === 401) {
          handleSessionExpired();
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as AdminOverview;
          setOverview(data);
          setTelemetry(data.telemetry);
          setActivity(data.activity);
          if (!announcementDirtyRef.current) {
            setAnnouncementInput(data.config.announcement || '');
          }
          if (!pauseMessageDirtyRef.current) {
            setPauseMessageInput(data.config.outOfServiceMessage || '');
          }
          if (syncDraft || !draftInitializedRef.current || !draftDirtyRef.current) {
            setDraft(data.config);
            draftInitializedRef.current = true;
            draftDirtyRef.current = false;
          } else {
            // Gateway switches persist immediately; always reflect authoritative server gateway
            setDraft((prev) =>
              prev.paymentGateway === data.config.paymentGateway
                ? prev
                : { ...prev, paymentGateway: data.config.paymentGateway }
            );
          }
        }
      } catch {
        // ignore transient poll error
      }
    },
    [getAdminHeaders, handleSessionExpired]
  );

  // Trigger optional sound alerts on remote phone when guest hits PAYMENT or pays
  useEffect(() => {
    if (!telemetry) return;
    if (soundAlerts && prevScreenRef.current !== 'PAYMENT' && telemetry.screen === 'PAYMENT') {
      playTapSound(true);
    }
    prevScreenRef.current = telemetry.screen;
  }, [telemetry, soundAlerts]);

  // Auto-reconnecting SSE stream + mobile-friendly background fallback polling
  useEffect(() => {
    if (!isSignedIn) return;
    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    void loadOverview(true);

    const schedulePoll = () => {
      if (!active) return;
      const delay = sectionRef.current === 'monitor' ? 2000 : 4500;
      pollTimer = setTimeout(() => {
        if (!active) return;
        void loadOverview().finally(schedulePoll);
      }, delay);
    };
    schedulePoll();

    const connectSse = async () => {
      if (!active) return;
      controller = new AbortController();
      try {
        const res = await fetch('/api/realtime/admin', {
          headers: getAdminHeaders(),
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (res.status === 401) {
          if (active) handleSessionExpired();
          return;
        }
        if (!res.ok || !res.body) {
          throw new Error('SSE unavailable');
        }
        if (active) setStreamConnected(true);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (active) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() || '';

          for (const block of blocks) {
            const lines = block.split(/\r?\n/);
            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            const dataStr = dataLines.join('\n');
            if (!dataStr) continue;

            try {
              const parsed = JSON.parse(dataStr);
              if (eventName === 'init') {
                setTelemetry(parsed.telemetry);
                setActivity(parsed.activity || []);
                if (!draftInitializedRef.current && parsed.config) {
                  setDraft(parsed.config);
                  draftInitializedRef.current = true;
                }
              } else if (eventName === 'telemetry') {
                setTelemetry(parsed);
              } else if (eventName === 'activity') {
                setActivity((prev) => [parsed, ...prev].slice(0, 60));
                if (soundAlertsRef.current && parsed?.type === 'payment_paid') {
                  playSuccessChime(true);
                }
              } else if (
                eventName === 'session_update' ||
                eventName === 'payment_update' ||
                eventName === 'config_update'
              ) {
                void loadOverview();
              }
            } catch {
              // ignore malformed SSE packet
            }
          }
        }
      } catch {
        // disconnected or aborted
      } finally {
        if (active) {
          setStreamConnected(false);
          reconnectTimer = setTimeout(() => {
            void connectSse();
          }, 2200);
        }
      }
    };

    void connectSse();

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && active) {
        void loadOverview();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      setStreamConnected(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pollTimer) clearTimeout(pollTimer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [getAdminHeaders, handleSessionExpired, isSignedIn, loadOverview]);

  useEffect(() => {
    videoPausedRef.current = liveVideoPaused;
  }, [liveVideoPaused]);

  // Real-time binary WebSocket live video viewer (15-20+ FPS smooth canvas decoding)
  useEffect(() => {
    if (!isSignedIn || section !== 'monitor') {
      setLiveVideoConnected(false);
      setLiveVideoActive(false);
      return;
    }

    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const drawToCanvas = (canvas: HTMLCanvasElement | null, bitmap: ImageBitmap | HTMLImageElement, w: number, h: number) => {
      if (!canvas) return;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d', { alpha: false });
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, w, h);
      }
    };

    const statsTimer = window.setInterval(() => {
      const now = performance.now();
      const s = videoStatsRef.current;
      const elapsedSec = Math.max(0.001, (now - s.lastReport) / 1000);
      setLiveVideoFps(Math.round(s.frames / elapsedSec));
      setLiveVideoKbps(Math.round(s.bytes / 1024 / elapsedSec));
      s.frames = 0;
      s.bytes = 0;
      s.lastReport = now;
      if (s.lastFrameAt > 0 && now - s.lastFrameAt > 2600) {
        setLiveVideoActive(false);
      }
    }, 1000);

    const connectWs = () => {
      if (!active) return;
      try {
        const ws = new WebSocket(buildLiveVideoWsUrl('admin', token));
        ws.binaryType = 'arraybuffer';
        liveVideoWsRef.current = ws;

        ws.onopen = () => {
          if (!active) {
            ws.close();
            return;
          }
          attempt = 0;
          setLiveVideoConnected(true);
        };

        ws.onmessage = (event) => {
          if (!active) return;
          if (typeof event.data === 'string') {
            try {
              const parsed = JSON.parse(event.data) as LiveVideoStatusMessage;
              if (parsed.type === 'status') {
                setLiveVideoStatus(parsed);
                if (parsed.quality && parsed.quality in VIDEO_QUALITY_PRESETS) {
                  setLiveVideoQuality(parsed.quality);
                }
                if (parsed.source === 'idle' || !parsed.boothOnline) {
                  setLiveVideoActive(false);
                }
              }
            } catch {
              // ignore malformed status payload
            }
            return;
          }

          if (videoPausedRef.current) return;
          const buf = event.data as ArrayBuffer;
          videoStatsRef.current.bytes += buf.byteLength;
          videoStatsRef.current.lastFrameAt = performance.now();

          if (decodingRef.current) return;
          decodingRef.current = true;
          const blob = new Blob([buf], { type: 'image/jpeg' });

          if (typeof createImageBitmap === 'function') {
            createImageBitmap(blob)
              .then((bitmap) => {
                if (!active) {
                  bitmap.close();
                  return;
                }
                const w = bitmap.width;
                const h = bitmap.height;
                drawToCanvas(liveCanvasRef.current, bitmap, w, h);
                drawToCanvas(fullscreenCanvasRef.current, bitmap, w, h);
                bitmap.close();
                videoStatsRef.current.frames += 1;
                setLiveVideoActive(true);
                setLiveVideoResolution((prev) =>
                  prev.w === w && prev.h === h ? prev : { w, h }
                );
              })
              .catch(() => {
                // skip corrupted frame
              })
              .finally(() => {
                decodingRef.current = false;
              });
          } else {
            const url = URL.createObjectURL(blob);
            const img = new Image();
            img.onload = () => {
              if (active) {
                const w = img.naturalWidth;
                const h = img.naturalHeight;
                drawToCanvas(liveCanvasRef.current, img, w, h);
                drawToCanvas(fullscreenCanvasRef.current, img, w, h);
                videoStatsRef.current.frames += 1;
                setLiveVideoActive(true);
                setLiveVideoResolution((prev) =>
                  prev.w === w && prev.h === h ? prev : { w, h }
                );
              }
              URL.revokeObjectURL(url);
              decodingRef.current = false;
            };
            img.onerror = () => {
              URL.revokeObjectURL(url);
              decodingRef.current = false;
            };
            img.src = url;
          }
        };

        ws.onclose = () => {
          if (liveVideoWsRef.current === ws) liveVideoWsRef.current = null;
          if (active) {
            setLiveVideoConnected(false);
            setLiveVideoActive(false);
            const delay = Math.min(4000, 800 * Math.pow(1.4, attempt++));
            reconnectTimer = setTimeout(connectWs, delay);
          }
        };

        ws.onerror = () => {
          // onclose reconnects cleanly
        };
      } catch {
        if (active) {
          setLiveVideoConnected(false);
          reconnectTimer = setTimeout(connectWs, 1500);
        }
      }
    };

    connectWs();

    return () => {
      active = false;
      window.clearInterval(statsTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (liveVideoWsRef.current) {
        try {
          liveVideoWsRef.current.close();
        } catch {
          // ignore
        }
        liveVideoWsRef.current = null;
      }
      setLiveVideoConnected(false);
      setLiveVideoActive(false);
    };
  }, [isSignedIn, section, token, videoReconnectNonce]);

  const sendLiveVideoControl = useCallback(
    (
      action: 'set_quality' | 'flip_camera' | 'toggle_fill_light' | 'toggle_mirror' | 'request_keyframe',
      quality?: VideoQualityPreset
    ) => {
      const ws = liveVideoWsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'control', action, quality }));
        } catch {
          // ignore send errors
        }
      }
    },
    []
  );

  const handleSelectVideoQuality = useCallback(
    (preset: VideoQualityPreset) => {
      setLiveVideoQuality(preset);
      sendLiveVideoControl('set_quality', preset);
      showToast(`Live video quality: ${VIDEO_QUALITY_PRESETS[preset].label}`);
    },
    [sendLiveVideoControl, showToast]
  );

  const handleCaptureSnapshot = useCallback(() => {
    const canvas = liveVideoFullscreen ? fullscreenCanvasRef.current : liveCanvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) {
      showToast('No live video frame available to capture yet.', true);
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      a.download = `click-madi-live-${stamp}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast('Live camera snapshot downloaded');
    } catch {
      showToast('Failed to capture snapshot.', true);
    }
  }, [liveVideoFullscreen, showToast]);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (passcodeInput.trim().length < 4) {
      setAuthError('Passcode must be at least 4 characters.');
      return;
    }
    if (passcodeInput !== confirmPasscode) {
      setAuthError('Passcodes do not match.');
      return;
    }
    setAuthLoading(true);
    try {
      const res = await fetch('/api/admin/bootstrap', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({ passcode: passcodeInput.trim() }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Setup failed');
        return;
      }
      setToken(data.token);
      setAuthStatus((prev) => ({ ...prev, authenticated: true, needsSetup: false }));
      setPasscodeInput('');
      setConfirmPasscode('');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthLoading(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({ passcode: passcodeInput.trim() }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Incorrect passcode');
        return;
      }
      setToken(data.token);
      setAuthStatus((prev) => ({ ...prev, authenticated: true }));
      setPasscodeInput('');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await fetch('/api/admin/logout', {
        method: 'POST',
        headers: getAdminHeaders(),
        credentials: 'same-origin',
      });
    } catch {
      // ignore network errors on logout
    }
    draftInitializedRef.current = false;
    setToken(null);
    setAuthStatus((prev) => ({ ...prev, authenticated: false }));
  };

  const sendCommand = async (type: RemoteCommandType, payload?: Record<string, unknown>) => {
    if (!isSignedIn) return;
    try {
      const res = await fetch('/api/admin/command', {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ type, payload }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast(
          type === 'EXIT_KIOSK'
            ? 'Closing kiosk application...'
            : `Done: ${type.replaceAll('_', ' ')}`,
          false,
          2800
        );
        void loadOverview();
        if (type === 'EXIT_KIOSK') {
          try {
            const androidKiosk = (
              window as unknown as { AndroidKiosk?: { exitKiosk?: () => void } }
            ).AndroidKiosk;
            if (typeof androidKiosk?.exitKiosk === 'function') {
              setTimeout(() => androidKiosk.exitKiosk?.(), 250);
            }
          } catch {
            // ignore
          }
        }
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || `Command failed (${res.status})`, true, 4500);
      }
    } catch {
      showToast('Network error — could not reach kiosk server.', true, 4500);
    }
  };

  const pushConfigPatch = async (
    settingsPatch: Partial<KioskSettings>,
    noticeText: string,
    clearDirty = false
  ) => {
    if (!isSignedIn) return;
    setSaveNotice(null);
    try {
      const res = await fetch('/api/admin/remote-config', {
        method: 'PUT',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ settings: settingsPatch }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        const updatedConfig = (await res.json().catch(() => null)) as PublicKioskConfig | null;
        if (clearDirty) {
          draftDirtyRef.current = false;
        }
        if (updatedConfig) {
          setOverview((prev) => (prev ? { ...prev, config: updatedConfig } : prev));
          setDraft((prev) =>
            draftDirtyRef.current && !clearDirty
              ? { ...prev, ...settingsPatch }
              : updatedConfig
          );
        }
        setSaveNotice(noticeText);
        showToast(noticeText, false, 3500);
        void loadOverview(clearDirty || !draftDirtyRef.current);
        setTimeout(() => setSaveNotice(null), 3500);
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        const msg = errData.error || 'Failed to update settings';
        setSaveNotice(msg);
        showToast(msg, true, 4500);
      }
    } catch {
      showToast('Network error — failed to save settings.', true, 4500);
    }
  };

  const saveRemoteSettings = async (scope: 'gateway' | 'booth') => {
    const settingsPatch: Partial<KioskSettings> =
      scope === 'gateway'
        ? {
            privateMode: draft.privateMode,
            upiVpa: draft.upiVpa,
            prices: draft.prices,
          }
        : {
            brandName: draft.brandName,
            brandFooter: draft.brandFooter,
            stripTheme: draft.stripTheme,
            newspaperMasthead: draft.newspaperMasthead,
            newspaperHeadline: draft.newspaperHeadline,
            newspaperSubheadline: draft.newspaperSubheadline,
            newspaperSize: draft.newspaperSize,
            poseCount: draft.poseCount,
            countdownSeconds: draft.countdownSeconds,
            idleSeconds: draft.idleSeconds,
            paymentTimeoutSeconds: draft.paymentTimeoutSeconds,
            galleryRetentionHours: draft.galleryRetentionHours,
            cameraFacing: draft.cameraFacing,
            mirrorPreview: draft.mirrorPreview,
            autoPrintDialog: draft.autoPrintDialog,
            printerProfile: draft.printerProfile,
            selphyPrinterIp: draft.selphyPrinterIp,
            studioFillLight: draft.studioFillLight,
            simulatedCamera: draft.simulatedCamera,
            soundEnabled: draft.soundEnabled,
            voicePromptsEnabled: draft.voicePromptsEnabled,
            eventLogoEnabled: draft.eventLogoEnabled,
            lowPaperThreshold: draft.lowPaperThreshold,
            gstPercent: draft.gstPercent,
            gstin: draft.gstin,
            outOfServiceMessage: draft.outOfServiceMessage,
          };
    await pushConfigPatch(settingsPatch, 'Saved and synced to booth', true);
  };

  const handleResetMedia = async () => {
    if (!isSignedIn) return;
    try {
      const res = await fetch('/api/admin/remote-reset-media', {
        method: 'POST',
        headers: getAdminHeaders(),
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast('Paper counter reset to full capacity.');
        void loadOverview(true);
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Failed to reset paper counter.', true, 4500);
      }
    } catch {
      showToast('Network error — could not reset paper counter.', true, 4500);
    }
  };

  const handleApprovePayment = async (paymentId: string) => {
    if (!isSignedIn) return;
    try {
      const res = await fetch(`/api/admin/payments/${paymentId}/confirm`, {
        method: 'POST',
        headers: getAdminHeaders(),
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast('Payment approved.');
        void loadOverview();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Failed to approve payment.', true, 4500);
      }
    } catch {
      showToast('Network error — could not approve payment.', true, 4500);
    }
  };

  const handleSimulatePayment = async (paymentId: string, scenario: 'success' | 'late') => {
    if (!isSignedIn) return;
    try {
      const res = await fetch(`/api/admin/payments/${paymentId}/simulate-test`, {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ scenario }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast(`Simulated ${scenario} payment.`);
        void loadOverview();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Failed to simulate payment.', true, 4500);
      }
    } catch {
      showToast('Network error — could not simulate payment.', true, 4500);
    }
  };

  const handleRefundPayment = async (paymentId: string) => {
    if (!isSignedIn) return;
    const note = refundNotes[paymentId]?.trim() || 'Operator refund';
    try {
      const res = await fetch(`/api/admin/payments/${paymentId}/refund`, {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ note }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast('Payment marked as refunded.');
        void loadOverview();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Failed to mark payment refunded.', true, 4500);
      }
    } catch {
      showToast('Network error — could not refund payment.', true, 4500);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (!isSignedIn) return;
    try {
      const res = await fetch(`/api/sessions/${sessionId}`, {
        method: 'DELETE',
        headers: getAdminHeaders(),
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast('Session deleted.');
        void loadOverview();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Failed to delete session.', true, 4500);
      }
    } catch {
      showToast('Network error — could not delete session.', true, 4500);
    }
  };

  const handleClearData = async (scope: 'test_and_expired' | 'all') => {
    if (!isSignedIn || clearLoading) return;
    setClearLoading(true);
    try {
      const res = await fetch('/api/admin/clear-data', {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ scope }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        setConfirmClearScope(null);
        showToast(
          scope === 'all'
            ? 'All session & payment history cleared (settings preserved).'
            : 'Cleaned old test & expired records.',
          false,
          3500
        );
        void loadOverview(true);
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Failed to clear data.', true, 4500);
      }
    } catch {
      showToast('Network error — could not clear data.', true, 4500);
    } finally {
      setClearLoading(false);
    }
  };

  const handleUploadEventLogo = async (file: File) => {
    if (!isSignedIn) return;
    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
      showToast('Please select a PNG, JPG, or WebP logo image.', true, 4000);
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      showToast('Logo image must be under 2 MB.', true, 4000);
      return;
    }
    setLogoUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/admin/event-logo', {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ dataUrl }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        config?: PublicKioskConfig;
        error?: string;
      };
      if (res.ok && data.config) {
        setOverview((prev) => (prev ? { ...prev, config: data.config! } : prev));
        setDraft((prev) => ({ ...prev, eventLogoEnabled: true }));
        showToast('Event logo uploaded and enabled on booth.');
      } else {
        showToast(data.error || 'Failed to upload event logo.', true, 4500);
      }
    } catch {
      showToast('Network error — could not upload event logo.', true, 4500);
    } finally {
      setLogoUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const handleRemoveEventLogo = async () => {
    if (!isSignedIn) return;
    setLogoUploading(true);
    try {
      const res = await fetch('/api/admin/event-logo', {
        method: 'DELETE',
        headers: getAdminHeaders(),
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        config?: PublicKioskConfig;
        error?: string;
      };
      if (res.ok && data.config) {
        setOverview((prev) => (prev ? { ...prev, config: data.config! } : prev));
        setDraft((prev) => ({ ...prev, eventLogoEnabled: false }));
        showToast('Event logo removed.');
      } else {
        showToast(data.error || 'Failed to remove event logo.', true, 4500);
      }
    } catch {
      showToast('Network error — could not remove event logo.', true, 4500);
    } finally {
      setLogoUploading(false);
    }
  };

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedIn || couponSaving) return;
    const code = couponCodeInput.trim().toUpperCase();
    if (code.length < 3) {
      showToast('Promo code must be at least 3 characters.', true, 3500);
      return;
    }
    setCouponSaving(true);
    try {
      const maxUsesParsed = couponMaxUsesInput.trim() ? Number(couponMaxUsesInput) : null;
      const res = await fetch('/api/admin/coupons', {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({
          code,
          type: couponTypeInput,
          value: couponTypeInput === 'free' ? 100 : couponValueInput,
          maxUses:
            maxUsesParsed && Number.isFinite(maxUsesParsed) && maxUsesParsed > 0
              ? Math.round(maxUsesParsed)
              : null,
          note: couponNoteInput.trim() || undefined,
          active: true,
        }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        coupons?: CouponCode[];
        error?: string;
      };
      if (res.ok && data.coupons) {
        setOverview((prev) => (prev ? { ...prev, coupons: data.coupons } : prev));
        setCouponCodeInput('');
        setCouponMaxUsesInput('');
        setCouponNoteInput('');
        showToast(`Created promo code ${code}.`);
      } else {
        showToast(data.error || 'Could not create promo code.', true, 4500);
      }
    } catch {
      showToast('Network error — could not create promo code.', true, 4500);
    } finally {
      setCouponSaving(false);
    }
  };

  const handleToggleCoupon = async (coupon: CouponCode) => {
    if (!isSignedIn) return;
    try {
      const res = await fetch(`/api/admin/coupons/${encodeURIComponent(coupon.id)}`, {
        method: 'PATCH',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ active: !coupon.active }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        coupons?: CouponCode[];
        error?: string;
      };
      if (res.ok && data.coupons) {
        setOverview((prev) => (prev ? { ...prev, coupons: data.coupons } : prev));
        showToast(`${coupon.code} ${coupon.active ? 'paused' : 'activated'}.`);
      } else {
        showToast(data.error || 'Could not update promo code.', true, 4000);
      }
    } catch {
      showToast('Network error — could not update promo code.', true, 4000);
    }
  };

  const handleDeleteCoupon = async (coupon: CouponCode) => {
    if (!isSignedIn) return;
    try {
      const res = await fetch(`/api/admin/coupons/${encodeURIComponent(coupon.id)}`, {
        method: 'DELETE',
        headers: getAdminHeaders(),
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        coupons?: CouponCode[];
        error?: string;
      };
      if (res.ok && data.coupons) {
        setOverview((prev) => (prev ? { ...prev, coupons: data.coupons } : prev));
        showToast(`Deleted promo code ${coupon.code}.`);
      } else {
        showToast(data.error || 'Could not delete promo code.', true, 4000);
      }
    } catch {
      showToast('Network error — could not delete promo code.', true, 4000);
    }
  };

  const handleCashApprove = async (opts: { paymentId?: string; sessionId?: string }) => {
    if (!isSignedIn) return;
    try {
      const res = await fetch('/api/admin/payments/cash-approve', {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify(opts),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast('Cash payment logged & session unlocked.');
        void loadOverview();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Could not log cash payment.', true, 4500);
      }
    } catch {
      showToast('Network error — could not log cash payment.', true, 4500);
    }
  };

  const handleCheckPrinterStatus = async () => {
    if (!isSignedIn || printerCheckLoading) return;
    setPrinterCheckLoading(true);
    try {
      const res = await fetch('/api/admin/printer-status', {
        method: 'POST',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ ip: draft.selphyPrinterIp || config?.selphyPrinterIp || '' }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        checkedAt?: string;
      };
      setPrinterCheckResult({
        status: data.status || (res.ok ? 'ok' : 'error'),
        message: data.message || (res.ok ? 'Printer status checked.' : 'Printer check failed.'),
        checkedAt: data.checkedAt,
      });
    } catch {
      setPrinterCheckResult({
        status: 'error',
        message: 'Could not reach server to check printer.',
      });
    } finally {
      setPrinterCheckLoading(false);
    }
  };

  const handleRetryPrintJob = async (jobId: string) => {
    if (!isSignedIn) return;
    try {
      const res = await fetch(`/api/admin/print-jobs/${encodeURIComponent(jobId)}/retry`, {
        method: 'POST',
        headers: getAdminHeaders(),
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      if (res.ok) {
        showToast('Print job sent back to booth queue.');
        void loadOverview();
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(errData.error || 'Failed to retry print job.', true, 4000);
      }
    } catch {
      showToast('Network error — could not retry print job.', true, 4000);
    }
  };

  const handleSaveBoothLabel = async (boothId: string) => {
    const label = boothLabelInput.trim();
    if (!isSignedIn || !label) return;
    try {
      const res = await fetch(`/api/admin/booths/${encodeURIComponent(boothId)}`, {
        method: 'PATCH',
        headers: getAdminHeaders(true),
        credentials: 'same-origin',
        body: JSON.stringify({ label }),
      });
      if (res.status === 401) {
        handleSessionExpired();
        showToast('Session expired — please sign in again.', true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        booths?: BoothDevice[];
        error?: string;
      };
      if (res.ok && data.booths) {
        setOverview((prev) => (prev ? { ...prev, booths: data.booths } : prev));
        setEditingBoothId(null);
        setBoothLabelInput('');
        showToast(`Booth renamed to "${label}".`);
      } else {
        showToast(data.error || 'Could not rename booth.', true, 4000);
      }
    } catch {
      showToast('Network error — could not rename booth.', true, 4000);
    }
  };

  const config = overview?.config;
  const summary = overview?.summary;
  const payments = overview?.payments || [];
  const sessions = overview?.sessions || [];
  const coupons = overview?.coupons || [];
  const printJobs = overview?.printJobs || [];
  const booths = overview?.booths || [];
  const analytics = overview?.analytics;

  const paymentBySessionId = useMemo(() => {
    const map = new Map<string, PaymentRecord>();
    for (const p of payments) {
      const existing = map.get(p.sessionId);
      if (!existing) {
        map.set(p.sessionId, p);
      } else if (p.status === 'paid' && existing.status !== 'paid') {
        map.set(p.sessionId, p);
      }
    }
    return map;
  }, [payments]);

  const todayLocalKey = getLocalDateKey();

  const buildReportRows = useCallback(
    (scope: 'today' | 'all') => {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const sessionById = new Map(sessions.map((s) => [s.id, s]));
      const includedSessionIds = new Set<string>();
      const rows: unknown[][] = [];

      const pushRow = (session: KioskSession | undefined, payment: PaymentRecord | undefined) => {
        const ts = payment?.paidAt || session?.createdAt || payment?.createdAt || '';
        const localDate = ts ? new Date(ts).toLocaleDateString() : '';
        const localTime = ts ? new Date(ts).toLocaleTimeString() : '';
        const billingMode =
          session ? (session.priceInr > 0 ? 'Paid' : 'Free / VIP') : payment ? 'Paid' : 'Free / VIP';
        const galleryUrl =
          session?.galleryToken && session.hasImage
            ? `${origin}/g/${session.galleryToken}`
            : session?.galleryToken
              ? `${origin}/g/${session.galleryToken}`
              : '';

        rows.push([
          localDate,
          localTime,
          ts,
          session?.id || payment?.sessionId || '',
          session?.format || '',
          session?.quantity ?? '',
          session?.style || '',
          session?.sheetsCount ?? '',
          session?.status || 'session_trimmed',
          billingMode,
          payment?.amountInr ?? session?.priceInr ?? 0,
          payment?.gateway || (session && session.priceInr > 0 ? 'unknown' : 'free'),
          payment?.orderId || '',
          payment?.gatewayPaymentId || '',
          payment?.status || (session && session.priceInr <= 0 ? 'free' : ''),
          payment?.paidAt || '',
          payment?.refundNote || '',
          payment?.refundedAt || '',
          session ? (session.retakeUsed ? 'Yes' : 'No') : '',
          session?.galleryToken || '',
          session ? (session.hasImage ? 'Yes' : 'No') : '',
          galleryUrl,
        ]);
      };

      for (const s of sessions) {
        const p =
          (s.paymentId ? payments.find((item) => item.id === s.paymentId) : undefined) ||
          paymentBySessionId.get(s.id);
        const matchesToday =
          getLocalDateKey(s.createdAt) === todayLocalKey ||
          (p ? getLocalDateKey(p.paidAt || p.createdAt) === todayLocalKey : false);

        if (scope === 'today' && !matchesToday) continue;
        includedSessionIds.add(s.id);
        pushRow(s, p);
      }

      // Also include any standalone payments (e.g. if session record expired/removed) so zero Payment IDs are missed
      for (const p of payments) {
        if (includedSessionIds.has(p.sessionId)) continue;
        const pDateKey = getLocalDateKey(p.paidAt || p.createdAt);
        if (scope === 'today' && pDateKey !== todayLocalKey) continue;
        pushRow(sessionById.get(p.sessionId), p);
      }

      return rows;
    },
    [payments, paymentBySessionId, sessions, todayLocalKey]
  );

  const todayReportCount = useMemo(() => buildReportRows('today').length, [buildReportRows]);

  const exportExcelReport = (scope: 'today' | 'all') => {
    const headers = [
      'LocalDate',
      'LocalTime',
      'TimestampISO',
      'SessionID',
      'Format',
      'Quantity',
      'Style',
      'SheetsPrinted',
      'SessionStatus',
      'BillingMode',
      'AmountINR',
      'PaymentGateway',
      'OrderID',
      'PaymentID',
      'PaymentStatus',
      'PaidAtISO',
      'RefundNote',
      'RefundedAtISO',
      'RetakeUsed',
      'GalleryToken',
      'PhotoSaved',
      'GalleryURL',
    ];
    const rows = buildReportRows(scope);
    const filename =
      scope === 'today'
        ? `click-madi-today-excel-${todayLocalKey}.csv`
        : `click-madi-all-excel-${todayLocalKey}.csv`;
    downloadCsv(filename, headers, rows);
    setCommandFeedback(
      scope === 'today'
        ? `Exported Today's Excel (${rows.length} row${rows.length === 1 ? '' : 's'} with Payment IDs)`
        : `Exported Full Excel Report (${rows.length} row${rows.length === 1 ? '' : 's'} with Payment IDs)`
    );
    setTimeout(() => setCommandFeedback(null), 3500);
  };

  const exportGstTaxInvoiceCsv = () => {
    const gstPercent = Math.max(0, Math.min(50, Number(config?.gstPercent ?? draft.gstPercent ?? 0)));
    const gstin = (config?.gstin || draft.gstin || '').trim();
    const paidList = payments.filter((p) => p.status === 'paid');
    const headers = [
      'InvoiceDate',
      'OrderID',
      'PaymentID',
      'SessionID',
      'GSTIN',
      'GSTPercent',
      'TaxableINR',
      'CGST_INR',
      'SGST_INR',
      'TotalINR',
      'PaymentMethod',
      'CouponCode',
      'DiscountINR',
    ];
    const rows = paidList.map((p) => {
      const total = Number(p.amountInr) || 0;
      const taxable =
        gstPercent > 0 ? Math.round((total / (1 + gstPercent / 100)) * 100) / 100 : total;
      const totalGst = Math.round((total - taxable) * 100) / 100;
      const cgst = Math.round((totalGst / 2) * 100) / 100;
      const sgst = Math.round((totalGst - cgst) * 100) / 100;
      const method =
        p.paymentMethod ||
        (p.couponCode && total <= 0
          ? 'coupon'
          : total <= 0
            ? 'free'
            : p.gatewayPaymentId?.startsWith('cash_')
              ? 'cash'
              : p.gateway);
      return [
        new Date(p.paidAt || p.createdAt).toLocaleDateString(),
        p.orderId,
        p.gatewayPaymentId || '',
        p.sessionId,
        gstin,
        gstPercent,
        taxable.toFixed(2),
        cgst.toFixed(2),
        sgst.toFixed(2),
        total.toFixed(2),
        method,
        p.couponCode || '',
        p.discountInr ?? 0,
      ];
    });
    downloadCsv(`click-madi-gst-invoices-${todayLocalKey}.csv`, headers, rows);
    showToast(`Exported GST Tax Invoice CSV (${rows.length} paid record${rows.length === 1 ? '' : 's'})`);
  };

  const filteredPayments = useMemo(
    () => payments.filter((p) => (paymentFilter === 'all' ? true : p.status === paymentFilter)),
    [payments, paymentFilter]
  );

  const filteredSessions = useMemo(
    () =>
      sessions.filter((s) => {
        if (galleryFilter === 'strips') return s.format === 'strips';
        if (galleryFilter === 'newspaper') return s.format === 'newspaper';
        if (galleryFilter === 'printed') return s.hasImage && s.status === 'printed';
        return true;
      }),
    [sessions, galleryFilter]
  );

  const latestPrintableSession = useMemo(
    () => sessions.find((s) => s.hasImage) || null,
    [sessions]
  );

  const paymentAlertCount = useMemo(
    () => payments.filter((p) => p.status === 'pending' || p.status === 'needs_refund').length,
    [payments]
  );

  const sessionBreakdown = useMemo(() => {
    const printed = sessions.filter((s) => s.status === 'printed');
    const strips = printed.filter((s) => s.format === 'strips').length;
    const newspaper = printed.filter((s) => s.format === 'newspaper').length;
    return { printed: printed.length, strips, newspaper };
  }, [sessions]);

  if (!authStatus.checked) {
    return (
      <div className="min-h-screen bg-[#141311] text-[#F5F2EB] flex items-center justify-center p-6">
        <div className="text-lg text-[#A89F91]">Loading Remote Console...</div>
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="min-h-screen bg-[#141311] text-[#F5F2EB] flex items-center justify-center p-5 sm:p-6">
        <div className="w-full max-w-md bg-[#1C1A17] border border-[#322E27] rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-amber-400 text-sm font-semibold">
              <ShieldCheck className="w-5 h-5" />
              <span>Private Admin Portal</span>
            </div>
            <h1 className="font-display text-3xl font-bold">
              {authStatus.needsSetup ? 'Set Admin Passcode' : 'Operator Sign In'}
            </h1>
            <p className="text-sm text-[#A89F91] leading-relaxed">
              {authStatus.needsSetup
                ? 'Create an operator passcode to monitor the booth live camera, approve payments, and pause or resume remotely from your phone.'
                : 'Sign in once on your phone to monitor the live camera, control sessions, and manage booth ON/OFF & payments.'}
            </p>
          </div>

          <form
            onSubmit={authStatus.needsSetup ? handleBootstrap : handleLogin}
            className="space-y-4"
          >
            <label className="block space-y-1.5">
              <span className="text-sm text-[#B8B1A3]">Operator Passcode</span>
              <div className="relative">
                <input
                  type={showPasscode ? 'text' : 'password'}
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter operator passcode"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="w-full h-12 pl-4 pr-12 rounded-xl bg-[#12110F] border border-[#342F27] text-[#F5F2EB] text-base"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setShowPasscode((v) => !v)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center text-[#8E8679] hover:text-[#F5F2EB]"
                  aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                >
                  {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            {authStatus.needsSetup && (
              <label className="block space-y-1.5">
                <span className="text-sm text-[#B8B1A3]">Confirm Passcode</span>
                <input
                  type="password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Re-enter passcode"
                  className="w-full h-12 px-4 rounded-xl bg-[#12110F] border border-[#342F27] text-[#F5F2EB] text-base"
                />
              </label>
            )}

            {authError && <div className="text-sm text-red-400">{authError}</div>}

            <button
              type="submit"
              disabled={authLoading}
              className="w-full min-h-[48px] rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-bold text-base transition-colors"
            >
              {authLoading
                ? 'Verifying...'
                : authStatus.needsSetup
                  ? 'Save Passcode & Open Console'
                  : 'Sign In'}
            </button>
          </form>

          <div className="pt-2 border-t border-[#2E2A24] flex items-center justify-between text-sm">
            <a href="/" className="min-h-[44px] text-[#A89F91] hover:text-[#F5F2EB] flex items-center gap-1.5">
              <ArrowLeft className="w-4 h-4" />
              <span>Return to Kiosk Screen</span>
            </a>
          </div>
        </div>
      </div>
    );
  }

  const isKioskFresh =
    Boolean(telemetry?.online) &&
    Boolean(telemetry?.lastSeen) &&
    Date.now() - new Date(telemetry!.lastSeen).getTime() < 25000;

  const isCamWatchOn = Boolean(config?.remoteWatchCamera || telemetry?.cameraMonitorActive);

  const navItems: { id: AdminSection; label: string; mobileLabel: string; icon: typeof Monitor }[] = [
    { id: 'monitor', label: 'Live Monitor', mobileLabel: 'Monitor', icon: Monitor },
    { id: 'payments', label: 'Payments', mobileLabel: 'Pay', icon: CreditCard },
    { id: 'sessions', label: 'Gallery', mobileLabel: 'Gallery', icon: Camera },
    { id: 'analytics', label: 'Analytics', mobileLabel: 'Stats', icon: BarChart3 },
    { id: 'settings', label: 'Settings', mobileLabel: 'Config', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#141311] text-[#F5F2EB] flex flex-col overflow-x-hidden">
      {/* Desktop Top Bar (3-zone contract) */}
      <header className="hidden md:flex border-b border-[#2E2A24] px-6 py-4 items-center justify-between gap-8 bg-[#191714] sticky top-0 z-30">
        <span className="font-display text-xl font-bold whitespace-nowrap shrink-0">
          {config?.brandName || 'Click Madi'}
        </span>

        <nav className="flex items-center gap-6">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`py-1.5 text-sm font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors flex items-center gap-1.5 ${
                section === item.id
                  ? 'border-amber-400 text-amber-400'
                  : 'border-transparent text-[#B8B1A3] hover:text-[#F5F2EB]'
              }`}
            >
              <span>{item.label}</span>
              {item.id === 'payments' && paymentAlertCount > 0 && (
                <span className="font-mono text-xs text-amber-400 tabular-nums">
                  ({paymentAlertCount})
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <PWAInstallButton compact showGuideWhenUnavailable />
          <a
            href="/"
            className="h-10 px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <span>Open Kiosk</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="h-10 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-sm font-bold flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {/* Mobile Compact Sticky Top Bar (< 8% of viewport height) */}
      <header className="md:hidden sticky top-0 z-30 h-14 px-4 border-b border-[#2E2A24] bg-[#191714]/95 backdrop-blur-md flex items-center justify-between gap-3">
        <span className="font-display text-lg font-bold whitespace-nowrap truncate">
          {config?.brandName || 'Click Madi'}
        </span>

        <span
          className={`text-xs font-semibold whitespace-nowrap ${
            !isKioskFresh
              ? 'text-[#8E8679]'
              : config?.outOfService
                ? 'text-amber-400'
                : 'text-emerald-400'
          }`}
        >
          {!isKioskFresh ? 'Standby' : config?.outOfService ? 'Paused' : 'Live'}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setSoundAlerts((v) => !v)}
            className="min-h-[44px] min-w-[44px] rounded-xl bg-[#26231E] flex items-center justify-center text-[#D7D0C3]"
            aria-label={soundAlerts ? 'Mute alerts' : 'Enable alerts'}
          >
            {soundAlerts ? <Bell className="w-4 h-4 text-amber-400" /> : <BellOff className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="min-h-[44px] px-3 rounded-xl bg-[#26231E] text-xs font-semibold text-[#D7D0C3] flex items-center gap-1.5 whitespace-nowrap"
            aria-label="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 pb-24 md:pb-8 space-y-5">
        {/* Top KPI Row */}
        {summary && (
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
            <div className="p-3.5 sm:p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
              <div className="text-xs text-[#A89F91]">Today's Revenue</div>
              <div className="font-mono text-xl sm:text-2xl font-bold tabular-nums mt-1">
                ₹{summary.todayRevenueInr}
              </div>
            </div>
            <div className="p-3.5 sm:p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
              <div className="text-xs text-[#A89F91]">Total Revenue</div>
              <div className="font-mono text-xl sm:text-2xl font-bold tabular-nums mt-1">
                ₹{summary.totalRevenueInr}
              </div>
            </div>
            <div className="p-3.5 sm:p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
              <div className="text-xs text-[#A89F91]">Today's Prints</div>
              <div className="font-mono text-xl sm:text-2xl font-bold tabular-nums mt-1">
                {summary.todayCount}
              </div>
            </div>
            <div className="p-3.5 sm:p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
              <div className="text-xs text-[#A89F91]">Paper Left</div>
              <div className="font-mono text-xl sm:text-2xl font-bold tabular-nums mt-1">
                {summary.mediaRemaining} / {summary.mediaCapacity}
              </div>
            </div>
            <div className="col-span-2 lg:col-span-1 p-3.5 sm:p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24] flex lg:block items-center justify-between">
              <div className="text-xs text-[#A89F91]">Booth State</div>
              <div className="font-mono text-base sm:text-lg font-bold tabular-nums lg:mt-1 text-amber-400">
                {!isKioskFresh
                  ? 'Standby'
                  : config?.outOfService
                    ? 'Paused'
                    : telemetry?.screen || 'ATTRACT'}
              </div>
            </div>
          </div>
        )}

        {/* Quick Today's Excel Export & Cleanup Bar */}
        {overview && (
          <div className="p-3.5 sm:p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-bold text-[#F5F2EB] flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Excel Reports & Payment IDs</span>
              </div>
              <div className="text-xs text-[#A89F91] mt-0.5 tabular-nums">
                Today ({todayLocalKey}): {todayReportCount} record{todayReportCount === 1 ? '' : 's'} · Total stored: {sessions.length} session{sessions.length === 1 ? '' : 's'}, {payments.length} payment{payments.length === 1 ? '' : 's'}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => exportExcelReport('today')}
                className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Export Today&apos;s Excel ({todayReportCount})</span>
              </button>
              <button
                type="button"
                onClick={() => exportExcelReport('all')}
                className="min-h-[44px] px-3.5 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>All Dates</span>
              </button>
            </div>
          </div>
        )}

        {/* Low Paper Supply Alert */}
        {summary && summary.mediaRemaining <= (config?.lowPaperThreshold ?? 20) && (
          <div className="p-4 rounded-xl bg-red-950/50 border border-red-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold text-red-200">
                  Low Print Paper: {summary.mediaRemaining} sheets remaining
                </div>
                <div className="text-xs sm:text-sm text-red-200/80">
                  Below alert threshold ({config?.lowPaperThreshold ?? 20}). Refill the paper cassette soon and tap Reset Paper Roll.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleResetMedia()}
              className="min-h-[44px] px-4 rounded-xl bg-red-800 hover:bg-red-700 text-white font-bold text-xs sm:text-sm whitespace-nowrap shrink-0"
            >
              Reset Paper Roll
            </button>
          </div>
        )}

        {/* Live Pending Payment Banner */}
        {telemetry?.screen === 'PAYMENT' && (
          <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-400/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-bold text-amber-300">
                Guest Waiting on Payment Screen
                {typeof telemetry.pendingAmountInr === 'number' && telemetry.pendingAmountInr > 0
                  ? ` · ₹${telemetry.pendingAmountInr}`
                  : ''}
              </div>
              <div className="text-sm text-[#EAE4D7]">
                Session {telemetry.activeSessionId?.slice(0, 8) || 'active'} ·{' '}
                {telemetry.format || 'strips'}
                {telemetry.quantity ? ` (${telemetry.quantity})` : ''}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  void handleCashApprove({
                    sessionId: telemetry.activeSessionId || undefined,
                  })
                }
                className="min-h-[48px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] border border-amber-400/50 text-amber-200 font-bold text-sm flex items-center gap-1.5 whitespace-nowrap"
              >
                <Banknote className="w-4 h-4" />
                <span>Cash Received</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void sendCommand('CONFIRM_PAYMENT', {
                    sessionId: telemetry.activeSessionId || undefined,
                  })
                }
                className="min-h-[48px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm whitespace-nowrap"
              >
                Approve Payment Now
              </button>
            </div>
          </div>
        )}

        {/* Notice Toast (fixed at top so visible on every tab and scroll position) */}
        {(commandFeedback || saveNotice) && (
          <div
            role="status"
            className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] sm:max-w-lg px-5 py-3 rounded-xl border text-sm font-semibold shadow-2xl backdrop-blur-md ${
              feedbackIsError
                ? 'bg-red-950/95 border-red-500/70 text-red-100'
                : 'bg-[#1C1A17]/95 border-amber-400/60 text-amber-200'
            }`}
          >
            {commandFeedback || saveNotice}
          </div>
        )}

        {/* Section: Live Monitor & Remote Control */}
        {section === 'monitor' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left Column: Live Camera View + Quick Power Deck + Screen Mirror */}
            <div className="lg:col-span-7 space-y-5">
              {/* Live Camera & Viewfinder Card */}
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg sm:text-xl font-bold">
                      Live Camera & Screen
                    </h2>
                    <p className="text-xs sm:text-sm text-[#A89F91]">
                      <span>Screen: {telemetry?.screen || 'ATTRACT'}</span>
                      <span aria-hidden="true"> · </span>
                      <span>Camera: {telemetry?.cameraStatus || 'idle'}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{streamConnected ? 'Stream Connected' : 'Sync Polling'}</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void sendCommand('TOGGLE_CAMERA_MONITOR', { enabled: !isCamWatchOn })
                      }
                      className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
                        isCamWatchOn
                          ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                          : 'bg-amber-400 hover:bg-amber-300 text-[#141311]'
                      }`}
                    >
                      <Video className="w-4 h-4" />
                      <span>{isCamWatchOn ? 'Live Cam: ON' : 'Watch Live Cam'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void loadOverview()}
                      className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                      aria-label="Refresh monitor"
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span className="hidden sm:inline">Sync</span>
                    </button>
                  </div>
                </div>

                {/* Live Flow Stepper Bar */}
                <div className="overflow-x-auto pb-0.5">
                  <div className="grid grid-cols-9 gap-1 bg-[#12110F] p-1 rounded-xl border border-[#2A2620] min-w-[420px] sm:min-w-0">
                    {FLOW_STEPS.map((st) => {
                      const active = telemetry?.screen === st.id;
                      return (
                        <div
                          key={st.id}
                          className={`text-center py-1.5 px-1 rounded-lg text-[11px] font-semibold truncate ${
                            active ? 'bg-amber-400 text-[#141311]' : 'text-[#7D7568]'
                          }`}
                        >
                          {st.label}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Viewfinder */}
                <div className="aspect-video rounded-xl bg-[#100F0E] border border-[#2B2721] overflow-hidden flex items-center justify-center relative group">
                  {/* Always-mounted smooth live video canvas */}
                  <canvas
                    ref={liveCanvasRef}
                    className={`w-full h-full object-contain ${
                      liveVideoActive && telemetry?.screen !== 'PREVIEW' ? 'block' : 'hidden'
                    }`}
                  />

                  {/* Fallback print preview / static frame when reviewing print or before WS video starts */}
                  {(!liveVideoActive || telemetry?.screen === 'PREVIEW') &&
                    telemetry?.liveFrameDataUrl && (
                      <img
                        src={telemetry.liveFrameDataUrl}
                        alt="Live booth camera or print feed"
                        className="w-full h-full object-contain"
                      />
                    )}

                  {(liveVideoActive || telemetry?.liveFrameDataUrl) ? (
                    <>
                      <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-md bg-black/80 backdrop-blur-sm font-mono text-[11px] flex items-center gap-1.5 text-amber-300">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            liveVideoActive && telemetry?.screen !== 'PREVIEW'
                              ? liveVideoPaused
                                ? 'bg-amber-400'
                                : 'bg-red-500 animate-pulse'
                              : 'bg-amber-400'
                          }`}
                        />
                        <span>
                          {telemetry?.screen === 'PREVIEW'
                            ? 'PRINT PREVIEW'
                            : liveVideoActive
                              ? liveVideoPaused
                                ? 'PAUSED'
                                : liveVideoStatus?.source === 'simulated'
                                  ? `TEST LIVE · ${liveVideoFps} FPS`
                                  : `LIVE · ${liveVideoFps} FPS`
                              : telemetry?.screen === 'CAPTURE'
                                ? `POSE ${Math.min((telemetry.poseIndex || 0) + 1, telemetry.poseTotal || 3)}/${telemetry.poseTotal || 3}`
                                : 'CONNECTING'}
                        </span>
                      </div>

                      {liveVideoActive && telemetry?.screen !== 'PREVIEW' && (
                        <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                          <span className="hidden sm:inline px-2 py-1 rounded-md bg-black/80 backdrop-blur-sm font-mono text-[10px] text-[#E6E0D3] tabular-nums">
                            {liveVideoResolution.w}×{liveVideoResolution.h} · {liveVideoKbps} KB/s
                          </span>
                          <button
                            type="button"
                            onClick={handleCaptureSnapshot}
                            title="Save live snapshot"
                            aria-label="Save live snapshot"
                            className="h-8 w-8 rounded-lg bg-black/80 hover:bg-black text-[#F5F2EB] flex items-center justify-center border border-white/10"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setLiveVideoFullscreen(true)}
                            title="Open fullscreen live video"
                            aria-label="Open fullscreen live video"
                            className="h-8 w-8 rounded-lg bg-black/80 hover:bg-black text-[#F5F2EB] flex items-center justify-center border border-white/10"
                          >
                            <Maximize2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      {telemetry?.screen === 'CAPTURE' && liveVideoActive && (
                        <div className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-md bg-black/75 font-mono text-[11px] text-[#F5F2EB]">
                          Pose {Math.min((telemetry.poseIndex || 0) + 1, telemetry.poseTotal || 3)} / {telemetry.poseTotal || 3}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-center space-y-3 p-4 sm:p-5 max-w-sm">
                      <Camera className="w-8 h-8 text-amber-400/80 mx-auto" />
                      <div className="text-sm sm:text-base font-bold text-[#F5F2EB]">
                        {!isKioskFresh
                          ? 'Booth Switched Off or Locked'
                          : telemetry?.cameraStatus === 'error' || liveVideoStatus?.source === 'error'
                            ? 'Booth Camera Attention Needed'
                            : `Booth on ${telemetry?.screen || 'ATTRACT'} Screen`}
                      </div>
                      <p className="text-xs sm:text-sm text-[#A89F91] leading-relaxed">
                        {!isKioskFresh
                          ? 'Open the booth screen (/) or tap Turn Booth ON below to unlock and connect live video.'
                          : telemetry?.cameraStatus === 'error' || liveVideoStatus?.source === 'error'
                            ? liveVideoStatus?.error ||
                              telemetry?.cameraError ||
                              'Allow camera access on the booth device, or switch to Test Camera right here.'
                            : isCamWatchOn
                              ? liveVideoConnected
                                ? 'Starting live video stream...'
                                : 'Connecting live video channel...'
                              : 'Tap Watch Live Cam above to stream smooth real-time video even before a guest starts.'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {!isKioskFresh && (
                          <button
                            type="button"
                            onClick={() => void sendCommand('UNLOCK_BOOTH')}
                            className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            <Power className="w-4 h-4" />
                            <span>Turn Booth ON</span>
                          </button>
                        )}
                        {isKioskFresh && !isCamWatchOn && (
                          <button
                            type="button"
                            onClick={() =>
                              void sendCommand('TOGGLE_CAMERA_MONITOR', { enabled: true })
                            }
                            className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            <Video className="w-4 h-4" />
                            <span>Turn On Live Cam</span>
                          </button>
                        )}
                        {isKioskFresh && (telemetry?.cameraStatus === 'error' || liveVideoStatus?.source === 'error') && (
                          <button
                            type="button"
                            onClick={() =>
                              void pushConfigPatch(
                                { simulatedCamera: true },
                                'Switched to Test Camera'
                              )
                            }
                            className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            <Camera className="w-4 h-4" />
                            <span>Use Test Camera</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Live Video Quality & Action Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-1 bg-[#12110F] p-1 rounded-xl border border-[#2A2620]">
                    {(['saver', 'smooth', 'hd'] as VideoQualityPreset[]).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleSelectVideoQuality(preset)}
                        className={`min-h-[34px] px-3 rounded-lg text-xs font-bold transition-colors ${
                          liveVideoQuality === preset
                            ? 'bg-amber-400 text-[#141311]'
                            : 'text-[#A89F91] hover:text-[#F5F2EB]'
                        }`}
                      >
                        {VIDEO_QUALITY_PRESETS[preset].label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {telemetry?.screen === 'CAPTURE' && (
                      <button
                        type="button"
                        onClick={() => void sendCommand('TRIGGER_SNAP')}
                        className="min-h-[36px] px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        <span>Snap Now</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setLiveVideoPaused((p) => !p)}
                      className="min-h-[36px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {liveVideoPaused ? (
                        <PlayCircle className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <PauseCircle className="w-3.5 h-3.5 text-amber-400" />
                      )}
                      <span>{liveVideoPaused ? 'Resume' : 'Pause'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCaptureSnapshot}
                      disabled={!liveVideoActive}
                      className="min-h-[36px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] disabled:opacity-40 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-amber-400" />
                      <span>Snapshot</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoReconnectNonce((n) => n + 1);
                        sendLiveVideoControl('request_keyframe');
                      }}
                      title="Reconnect live video"
                      className="min-h-[36px] px-2.5 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center gap-1"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-[#A89F91]" />
                    </button>
                  </div>
                </div>

                {/* Camera Controls Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      sendLiveVideoControl('flip_camera');
                      void pushConfigPatch(
                        {
                          cameraFacing:
                            config?.cameraFacing === 'environment' ? 'user' : 'environment',
                        },
                        `Camera lens switched to ${config?.cameraFacing === 'environment' ? 'Front' : 'Rear'}`
                      );
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <SwitchCamera className="w-4 h-4 text-amber-400 shrink-0" />
                    <span className="truncate">
                      {config?.cameraFacing === 'environment' ? 'Rear Lens' : 'Front Lens'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      sendLiveVideoControl('toggle_mirror');
                      void pushConfigPatch(
                        { mirrorPreview: !config?.mirrorPreview },
                        config?.mirrorPreview ? 'Mirror OFF' : 'Mirror ON'
                      );
                    }}
                    className="min-h-[44px] px-2.5 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <FlipHorizontal className="w-4 h-4 text-amber-400 shrink-0" />
                    <span className="truncate">
                      Mirror: {config?.mirrorPreview ? 'ON' : 'OFF'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void pushConfigPatch(
                        { simulatedCamera: !config?.simulatedCamera },
                        config?.simulatedCamera ? 'Real Camera Enabled' : 'Test Camera Enabled'
                      )
                    }
                    className="min-h-[44px] px-2.5 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Camera className="w-4 h-4 text-amber-400 shrink-0" />
                    <span className="truncate">
                      {config?.simulatedCamera ? 'Test Cam' : 'Real Cam'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      sendLiveVideoControl('toggle_fill_light');
                      void pushConfigPatch(
                        { studioFillLight: !config?.studioFillLight },
                        config?.studioFillLight ? 'Studio Fill Light OFF' : 'Studio Fill Light ON'
                      );
                    }}
                    className={`min-h-[44px] px-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap ${
                      config?.studioFillLight
                        ? 'bg-[#FFF5DF] text-[#141311]'
                        : 'bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB]'
                    }`}
                  >
                    <Sun
                      className={`w-4 h-4 shrink-0 ${
                        config?.studioFillLight ? 'text-[#141311]' : 'text-amber-400'
                      }`}
                    />
                    <span className="truncate">
                      Light: {config?.studioFillLight ? 'ON' : 'OFF'}
                    </span>
                  </button>
                </div>

                {/* Live Session Details */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[#2A2620] text-xs sm:text-sm">
                  <div>
                    <div className="text-[#8E8679]">Format / Style</div>
                    <div className="font-semibold capitalize">
                      {telemetry?.format || '—'}
                      {telemetry?.style ? ` · ${telemetry.style}` : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#8E8679]">Quantity</div>
                    <div className="font-semibold tabular-nums">{telemetry?.quantity || '—'}</div>
                  </div>
                  <div>
                    <div className="text-[#8E8679]">Retake</div>
                    <div className="font-semibold">
                      {telemetry?.retakeUsed ? 'Used (1/1)' : 'Available'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#8E8679]">Last Sync</div>
                    <div className="font-mono tabular-nums">
                      {telemetry?.lastSeen ? new Date(telemetry.lastSeen).toLocaleTimeString() : '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* 2x2 Quick Power & Mode Switches */}
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                <h2 className="font-display text-lg font-bold">Booth Power, Payments & Audio</h2>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      void sendCommand('SET_OUT_OF_SERVICE', {
                        outOfService: !config?.outOfService,
                        message: pauseMessageInput.trim() || undefined,
                      })
                    }
                    className={`min-h-[54px] px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap ${
                      config?.outOfService
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                        : 'bg-amber-400 hover:bg-amber-300 text-[#141311]'
                    }`}
                  >
                    {config?.outOfService ? (
                      <>
                        <PlayCircle className="w-4 h-4 shrink-0" />
                        <span>Resume Booth</span>
                      </>
                    ) : (
                      <>
                        <PauseCircle className="w-4 h-4 shrink-0" />
                        <span>Pause Booth</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void pushConfigPatch(
                        { privateMode: !config?.privateMode },
                        config?.privateMode
                          ? 'Paid Booth Mode ON (UPI Required)'
                          : 'Free Private Mode ON'
                      )
                    }
                    className={`min-h-[54px] px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap ${
                      config?.privateMode
                        ? 'bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB] border border-[#3A342B]'
                        : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                    }`}
                  >
                    <CreditCard className="w-4 h-4 shrink-0" />
                    <span>{config?.privateMode ? 'Mode: Free' : 'Mode: Paid'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void pushConfigPatch(
                        { soundEnabled: !config?.soundEnabled },
                        config?.soundEnabled ? 'Booth Sound Muted' : 'Booth Sound ON'
                      )
                    }
                    className="min-h-[50px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    {config?.soundEnabled ? (
                      <Volume2 className="w-4 h-4 text-amber-400 shrink-0" />
                    ) : (
                      <VolumeX className="w-4 h-4 text-[#8E8679] shrink-0" />
                    )}
                    <span>Sound: {config?.soundEnabled ? 'ON' : 'Muted'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void pushConfigPatch(
                        { autoPrintDialog: !config?.autoPrintDialog },
                        config?.autoPrintDialog ? 'Auto-Print OFF' : 'Auto-Print ON'
                      )
                    }
                    className="min-h-[50px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <Printer className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Auto-Print: {config?.autoPrintDialog ? 'ON' : 'OFF'}</span>
                  </button>
                </div>

                {/* Custom Pause Screen Message */}
                <div className="pt-2 border-t border-[#2A2620] space-y-2">
                  <div className="text-xs text-[#A89F91]">Pause Screen Message</div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={pauseMessageInput}
                      onChange={(e) => {
                        pauseMessageDirtyRef.current = true;
                        setPauseMessageInput(e.target.value);
                      }}
                      placeholder="Photo booth paused by operator..."
                      className="flex-1 min-w-[180px] h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        pauseMessageDirtyRef.current = false;
                        void sendCommand('SET_OUT_OF_SERVICE', {
                          outOfService: true,
                          message: pauseMessageInput.trim(),
                        });
                      }}
                      className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-bold whitespace-nowrap"
                    >
                      Pause with Note
                    </button>
                  </div>
                </div>
              </div>

              {/* Remote Live Kiosk Announcement */}
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-amber-400" />
                  <h3 className="font-display text-lg font-bold">Booth Screen Banner</h3>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    maxLength={140}
                    placeholder="e.g. Welcome to Priya & Arjun's Wedding!"
                    value={announcementInput}
                    onChange={(e) => {
                      announcementDirtyRef.current = true;
                      setAnnouncementInput(e.target.value);
                    }}
                    className="flex-1 min-w-[180px] h-11 px-3.5 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      announcementDirtyRef.current = false;
                      void sendCommand('SET_ANNOUNCEMENT', {
                        announcement: announcementInput.trim(),
                      });
                    }}
                    className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Show</span>
                  </button>
                  {announcementInput && (
                    <button
                      type="button"
                      onClick={() => {
                        announcementDirtyRef.current = false;
                        setAnnouncementInput('');
                        void sendCommand('SET_ANNOUNCEMENT', { announcement: '' });
                      }}
                      className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs sm:text-sm font-semibold whitespace-nowrap"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {/* Multi-Booth Registry & Printer Safeguards */}
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wifi className="w-4 h-4 text-amber-400" />
                    <h3 className="font-display text-lg font-bold">Printer &amp; Booths</h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={printerCheckLoading}
                      onClick={() => void handleCheckPrinterStatus()}
                      className="min-h-[40px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Wifi className="w-3.5 h-3.5 text-amber-400" />
                      <span>{printerCheckLoading ? 'Checking...' : 'Check Printer Online'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void sendCommand('TEST_PRINT', {
                          targetBoothId: selectedBoothId || undefined,
                        })
                      }
                      className="min-h-[40px] px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Send Test Print</span>
                    </button>
                  </div>
                </div>

                {printerCheckResult && (
                  <div
                    className={`p-3 rounded-xl border text-xs ${
                      printerCheckResult.status === 'reachable'
                        ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-200'
                        : printerCheckResult.status === 'error'
                          ? 'bg-red-950/40 border-red-700/60 text-red-200'
                          : 'bg-[#141311] border-[#322E27] text-[#EAE4D7]'
                    }`}
                  >
                    {printerCheckResult.message}
                  </div>
                )}

                {booths.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-[#2A2620]">
                    <div className="flex items-center justify-between text-xs text-[#A89F91]">
                      <span>Connected Booths ({booths.length})</span>
                      {selectedBoothId && (
                        <button
                          type="button"
                          onClick={() => setSelectedBoothId(null)}
                          className="text-amber-400 hover:underline font-semibold"
                        >
                          Clear Target (All Booths)
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {booths.map((b) => {
                        const isTarget = selectedBoothId === b.id;
                        const isEditing = editingBoothId === b.id;
                        return (
                          <div
                            key={b.id}
                            className={`p-3 rounded-xl border space-y-2 ${
                              isTarget
                                ? 'bg-[#25221C] border-amber-400'
                                : 'bg-[#141311] border-[#2E2A24]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    b.online ? 'bg-emerald-400' : 'bg-[#6F685C]'
                                  }`}
                                />
                                {isEditing ? (
                                  <input
                                    type="text"
                                    value={boothLabelInput}
                                    onChange={(e) => setBoothLabelInput(e.target.value)}
                                    maxLength={40}
                                    className="h-7 px-2 rounded bg-[#1C1A17] border border-[#3A342B] text-xs w-28"
                                    autoFocus
                                  />
                                ) : (
                                  <span className="font-semibold text-sm truncate">{b.label}</span>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {isEditing ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleSaveBoothLabel(b.id)}
                                      className="p-1.5 rounded bg-emerald-700 text-white"
                                      aria-label="Save booth name"
                                    >
                                      <Check className="w-3 h-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingBoothId(null)}
                                      className="p-1.5 rounded bg-[#26231E] text-[#A89F91]"
                                      aria-label="Cancel rename"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingBoothId(b.id);
                                      setBoothLabelInput(b.label);
                                    }}
                                    className="p-1.5 rounded bg-[#26231E] hover:bg-[#322E27] text-[#A89F91]"
                                    aria-label="Rename booth"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[#8E8679]">
                              <span className="font-mono truncate">
                                {b.online ? b.screen : 'Offline'}
                                {b.appVersion ? ` · v${b.appVersion}` : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => setSelectedBoothId(isTarget ? null : b.id)}
                                className={`px-2 py-0.5 rounded font-semibold ${
                                  isTarget
                                    ? 'bg-amber-400 text-[#141311]'
                                    : 'bg-[#26231E] text-[#D7D0C3]'
                                }`}
                              >
                                {isTarget ? 'Targeted' : 'Target'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Session Commands + VIP Launch + Activity Log */}
            <div className="lg:col-span-5 space-y-5">
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                <h2 className="font-display text-lg sm:text-xl font-bold">Remote Session Controls</h2>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => void sendCommand('START_FREE_SESSION')}
                    className="min-h-[48px] px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <PlayCircle className="w-4 h-4 shrink-0" />
                    <span>Start Free</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void sendCommand('CONFIRM_PAYMENT', {
                        sessionId: telemetry?.activeSessionId || undefined,
                      })
                    }
                    className="min-h-[48px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Approve Pay</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void sendCommand('TRIGGER_SNAP')}
                    disabled={telemetry?.screen !== 'CAPTURE'}
                    className="min-h-[48px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] disabled:opacity-45 text-[#F5F2EB] font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Zap className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Snap Now</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void sendCommand('TRIGGER_RETAKE')}
                    disabled={telemetry?.screen !== 'PREVIEW'}
                    className="min-h-[48px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] disabled:opacity-45 text-[#F5F2EB] font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <RotateCcw className="w-4 h-4 shrink-0" />
                    <span>Retake Once</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void sendCommand('FORCE_PRINT')}
                    disabled={telemetry?.screen !== 'PREVIEW'}
                    className="min-h-[48px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] disabled:opacity-45 text-[#F5F2EB] font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Printer className="w-4 h-4 shrink-0" />
                    <span>Force Print</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void sendCommand('RESET_TO_ATTRACT')}
                    className="min-h-[48px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB] font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className="w-4 h-4 shrink-0" />
                    <span>Reset Home</span>
                  </button>

                  {latestPrintableSession && (
                    <button
                      type="button"
                      onClick={() =>
                        void sendCommand('REPRINT_SESSION', {
                          galleryToken: latestPrintableSession.galleryToken,
                        })
                      }
                      className="col-span-2 min-h-[46px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB] font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <Printer className="w-4 h-4 text-amber-400 shrink-0" />
                      <span>
                        Reprint Last ({latestPrintableSession.format}) on Booth
                      </span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1 border-t border-[#2A2620]">
                  <button
                    type="button"
                    onClick={() => void sendCommand('UNLOCK_BOOTH')}
                    className="min-h-[48px] px-3 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5"
                  >
                    <Power className="w-4 h-4 shrink-0" />
                    <span>Turn Booth ON</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void sendCommand('LOCK_BOOTH')}
                    className="min-h-[48px] px-3 rounded-xl bg-red-950/80 hover:bg-red-900 border border-red-900/60 text-red-100 font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5"
                  >
                    <Power className="w-4 h-4 shrink-0" />
                    <span>Switch Off & Lock</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void sendCommand(config?.kioskLocked ? 'EXIT_KIOSK' : 'ENTER_KIOSK')
                    }
                    className={`col-span-2 min-h-[48px] px-3 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-colors ${
                      config?.kioskLocked
                        ? 'bg-[#26231E] hover:bg-[#322E27] border border-amber-400/50 text-amber-300'
                        : 'bg-amber-400 hover:bg-amber-300 text-[#141311]'
                    }`}
                  >
                    <Maximize2 className="w-4 h-4 shrink-0" />
                    <span>
                      {config?.kioskLocked
                        ? 'Exit Kiosk & Close App (Admin Only)'
                        : 'Lock Booth Fixed to Screen'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Remote Custom Session Launcher */}
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                <div>
                  <h3 className="font-display text-lg font-bold">Launch Custom Session</h3>
                  <p className="text-xs text-[#A89F91]">
                    Jump straight to camera or payment QR on the booth with preset options.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-[#A89F91]">Format</span>
                    <select
                      value={vipFormat}
                      onChange={(e) =>
                        setVipFormat(e.target.value === 'newspaper' ? 'newspaper' : 'strips')
                      }
                      className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                    >
                      <option value="strips">Photo Strips</option>
                      <option value="newspaper">Newspaper</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs text-[#A89F91]">Quantity</span>
                    <select
                      value={vipQuantity}
                      disabled={vipFormat === 'newspaper'}
                      onChange={(e) => setVipQuantity(Number(e.target.value) as StripQuantity)}
                      className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm disabled:opacity-50"
                    >
                      <option value={6}>6 Photos (1 sheet)</option>
                      <option value={12}>12 Photos (2 sheets)</option>
                      <option value={18}>18 Photos (3 sheets)</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs text-[#A89F91]">Photo Style</span>
                    <select
                      value={vipFormat === 'newspaper' ? 'sepia' : vipStyle}
                      disabled={vipFormat === 'newspaper'}
                      onChange={(e) =>
                        setVipStyle(e.target.value === 'bw' ? 'bw' : 'colour')
                      }
                      className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm disabled:opacity-50"
                    >
                      <option value="colour">Studio Colour</option>
                      <option value="bw">Black & White</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs text-[#A89F91]">Billing</span>
                    <select
                      value={vipFree ? 'free' : 'paid'}
                      onChange={(e) => setVipFree(e.target.value === 'free')}
                      className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                    >
                      <option value="free">Complimentary VIP</option>
                      <option value="paid">Collect Payment</option>
                    </select>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    void sendCommand('START_CUSTOM_SESSION', {
                      format: vipFormat,
                      quantity: vipQuantity,
                      style: vipFormat === 'newspaper' ? 'sepia' : vipStyle,
                      free: vipFree,
                    })
                  }
                  className="w-full min-h-[48px] rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-bold text-sm"
                >
                  Launch Session on Booth Now
                </button>
              </div>

              {/* Live Event Stream */}
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-amber-400" />
                  <h2 className="font-display text-lg font-bold">Live Event Stream</h2>
                </div>
                <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                  {activity.length === 0 ? (
                    <div className="text-sm text-[#8E8679]">No activity recorded yet.</div>
                  ) : (
                    activity.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-baseline justify-between gap-3 py-1.5 border-b border-[#27231E] text-xs sm:text-sm"
                      >
                        <span className="text-[#EAE4D7]">{item.message}</span>
                        <span className="font-mono text-xs text-[#8E8679] tabular-nums shrink-0">
                          {new Date(item.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Section: Payment Gateway & Refunds */}
        {section === 'payments' && (
          <div className="space-y-5">
            <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-xl sm:text-2xl font-bold">
                    Payment Gateway & Pricing
                  </h2>
                  <p className="text-sm text-[#A89F91]">
                    Switch payment modes, update prices, and test Razorpay remotely from your phone.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const nextPrivate = !config?.privateMode;
                    updateDraft((d) => ({ ...d, privateMode: nextPrivate }));
                    void pushConfigPatch(
                      { privateMode: nextPrivate },
                      nextPrivate ? 'Private Free Mode ON' : 'Paid Booth Mode ON'
                    );
                  }}
                  className={`min-h-[48px] px-5 rounded-xl font-bold text-sm shrink-0 text-center ${
                    draft.privateMode
                      ? 'bg-[#2B2721] text-[#F5F2EB]'
                      : 'bg-amber-400 text-[#141311]'
                  }`}
                >
                  {draft.privateMode
                    ? 'Private Free Mode (Payments Off)'
                    : 'Paid Booth Mode (Payments On)'}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
                {(
                  [
                    {
                      id: 'razorpay',
                      title: 'Razorpay UPI QR',
                      desc: config?.razorpayConfigured
                        ? 'Server API keys connected. Dynamic UPI QR + automatic payment polling & webhook active.'
                        : 'Requires RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings → Secrets.',
                    },
                    {
                      id: 'upi_direct',
                      title: 'Direct UPI VPA',
                      desc: 'Generates dynamic NPCI UPI QR codes for your VPA. Confirm payments live from Remote Monitor.',
                    },
                    {
                      id: 'mock',
                      title: 'Sandbox Test Adapter',
                      desc: 'Simulates UPI QR payments, duplicate webhooks, and late-payment refund scenarios.',
                    },
                  ] as { id: PaymentGatewayMode; title: string; desc: string }[]
                ).map((gw) => {
                  const isSavedActive = config?.paymentGateway === gw.id;
                  const isSelected = draft.paymentGateway === gw.id;
                  return (
                    <button
                      key={gw.id}
                      type="button"
                      onClick={() => {
                        setDraft((d) => ({ ...d, paymentGateway: gw.id }));
                        const patch: Partial<KioskSettings> = { paymentGateway: gw.id };
                        if (gw.id === 'upi_direct' && draft.upiVpa?.trim()) {
                          patch.upiVpa = draft.upiVpa.trim();
                        }
                        const label =
                          gw.id === 'mock'
                            ? 'Sandbox Test Adapter saved & active until you change it'
                            : gw.id === 'razorpay'
                              ? 'Razorpay UPI QR saved & active until you change it'
                              : 'Direct UPI VPA saved & active until you change it';
                        void pushConfigPatch(patch, label);
                      }}
                      className={`p-4 rounded-xl border-2 text-left transition-colors ${
                        isSelected
                          ? 'border-amber-400 bg-[#25221C]'
                          : 'border-[#2E2A24] bg-[#161512] hover:border-[#443E34]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-bold text-base">{gw.title}</div>
                        {isSavedActive && (
                          <span className="text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 shrink-0">
                            Active
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-[#A89F91] mt-1 leading-relaxed">{gw.desc}</div>
                    </button>
                  );
                })}
              </div>

              {draft.paymentGateway === 'razorpay' && (
                <div className="p-4 rounded-xl bg-[#141311] border border-[#322E27] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-bold text-[#F5F2EB]">
                      Razorpay Connection Status
                    </div>
                    <div className="flex items-center gap-3">
                      <span
                        className={`text-xs font-semibold ${
                          config?.razorpayConfigured ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        {config?.razorpayConfigured ? 'Keys Ready' : 'Keys Missing'}
                      </span>
                      <button
                        type="button"
                        disabled={rzpTestResult.loading}
                        onClick={async () => {
                          if (!isSignedIn) return;
                          setRzpTestResult({ loading: true });
                          try {
                            const r = await fetch('/api/admin/razorpay-test', {
                              method: 'POST',
                              headers: getAdminHeaders(),
                              credentials: 'same-origin',
                            });
                            if (r.status === 401) {
                              handleSessionExpired();
                              showToast('Session expired — please sign in again.', true);
                              setRzpTestResult({ loading: false });
                              return;
                            }
                            const data = (await r.json().catch(() => ({}))) as {
                              ok?: boolean;
                              message?: string;
                              error?: string;
                            };
                            setRzpTestResult({
                              loading: false,
                              ok: Boolean(r.ok && data.ok),
                              message:
                                data.message ||
                                data.error ||
                                (r.ok ? 'Razorpay check complete.' : `Test failed (${r.status}).`),
                            });
                          } catch {
                            setRzpTestResult({
                              loading: false,
                              ok: false,
                              message: 'Could not reach server to test Razorpay keys.',
                            });
                          }
                        }}
                        className="min-h-[38px] px-3 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold whitespace-nowrap"
                      >
                        {rzpTestResult.loading ? 'Testing...' : 'Test Connection'}
                      </button>
                    </div>
                  </div>
                  {rzpTestResult.message && (
                    <div
                      className={`p-3 rounded-lg text-xs border ${
                        rzpTestResult.ok
                          ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-200'
                          : 'bg-red-950/50 border-red-800/70 text-red-200'
                      }`}
                    >
                      {rzpTestResult.message}
                    </div>
                  )}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-[#26221C]">
                    <div className="text-xs text-[#A89F91] min-w-0">
                      <span className="font-semibold text-[#EAE4D7]">Webhook URL (Optional): </span>
                      <span className="font-mono break-all">
                        {`${window.location.origin}/api/v1/webhooks/payment`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(
                          `${window.location.origin}/api/v1/webhooks/payment`
                        );
                        setCopiedWebhook(true);
                        setTimeout(() => setCopiedWebhook(false), 2000);
                      }}
                      className="min-h-[38px] px-3 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center gap-1.5 shrink-0"
                    >
                      {copiedWebhook ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedWebhook ? 'Copied' : 'Copy URL'}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 sm:gap-4 pt-1">
                {draft.paymentGateway === 'upi_direct' && (
                  <label className="col-span-2 block space-y-1">
                    <span className="text-xs text-[#A89F91]">Merchant UPI VPA (Direct UPI)</span>
                    <input
                      type="text"
                      placeholder="merchant@okaxis"
                      value={draft.upiVpa || ''}
                      onChange={(e) => updateDraft((d) => ({ ...d, upiVpa: e.target.value }))}
                      className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                    />
                  </label>
                )}
                <label className="block space-y-1">
                  <span className="text-xs text-[#A89F91]">6 Photos (₹)</span>
                  <input
                    type="number"
                    value={draft.prices?.strip_6 ?? 199}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        prices: { ...d.prices!, strip_6: Number(e.target.value) },
                      }))
                    }
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-[#A89F91]">12 Photos (₹)</span>
                  <input
                    type="number"
                    value={draft.prices?.strip_12 ?? 349}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        prices: { ...d.prices!, strip_12: Number(e.target.value) },
                      }))
                    }
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-[#A89F91]">18 Photos (₹)</span>
                  <input
                    type="number"
                    value={draft.prices?.strip_18 ?? 499}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        prices: { ...d.prices!, strip_18: Number(e.target.value) },
                      }))
                    }
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-[#A89F91]">Newspaper (₹)</span>
                  <input
                    type="number"
                    value={draft.prices?.newspaper ?? 249}
                    onChange={(e) =>
                      updateDraft((d) => ({
                        ...d,
                        prices: { ...d.prices!, newspaper: Number(e.target.value) },
                      }))
                    }
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <span className="text-sm text-amber-400">{saveNotice || ''}</span>
                <button
                  type="button"
                  onClick={() => void saveRemoteSettings('gateway')}
                  className="w-full sm:w-auto min-h-[48px] px-6 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-bold text-sm"
                >
                  Apply Gateway Settings
                </button>
              </div>
            </div>

            {/* Promo Codes / Coupons Manager */}
            <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Tag className="w-5 h-5 text-amber-400" />
                <div>
                  <h3 className="font-display text-xl font-bold">Promo Codes &amp; Coupons</h3>
                  <p className="text-xs text-[#A89F91]">
                    Create discount or free VIP codes guests can enter on the payment screen. Validated on the server.
                  </p>
                </div>
              </div>

              <form
                onSubmit={(e) => void handleCreateCoupon(e)}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
              >
                <label className="sm:col-span-3 block space-y-1">
                  <span className="text-xs text-[#A89F91]">Code</span>
                  <input
                    type="text"
                    placeholder="VIPFREE"
                    value={couponCodeInput}
                    onChange={(e) => setCouponCodeInput(e.target.value.toUpperCase())}
                    maxLength={24}
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm font-mono uppercase"
                  />
                </label>
                <label className="sm:col-span-2 block space-y-1">
                  <span className="text-xs text-[#A89F91]">Type</span>
                  <select
                    value={couponTypeInput}
                    onChange={(e) => setCouponTypeInput(e.target.value as CouponDiscountType)}
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                  >
                    <option value="free">100% Free</option>
                    <option value="percent">% Off</option>
                    <option value="flat">Flat ₹ Off</option>
                  </select>
                </label>
                <label className="sm:col-span-2 block space-y-1">
                  <span className="text-xs text-[#A89F91]">
                    {couponTypeInput === 'percent'
                      ? 'Percent (%)'
                      : couponTypeInput === 'flat'
                        ? 'Amount (₹)'
                        : 'Value'}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={couponTypeInput === 'percent' ? 100 : 10000}
                    disabled={couponTypeInput === 'free'}
                    value={couponTypeInput === 'free' ? 100 : couponValueInput}
                    onChange={(e) => setCouponValueInput(Number(e.target.value))}
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums disabled:opacity-45"
                  />
                </label>
                <label className="sm:col-span-2 block space-y-1">
                  <span className="text-xs text-[#A89F91]">Max Uses (optional)</span>
                  <input
                    type="number"
                    min={1}
                    placeholder="Unlimited"
                    value={couponMaxUsesInput}
                    onChange={(e) => setCouponMaxUsesInput(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                  />
                </label>
                <label className="sm:col-span-1 block space-y-1">
                  <span className="text-xs text-[#A89F91]">Note</span>
                  <input
                    type="text"
                    placeholder="VIP"
                    value={couponNoteInput}
                    onChange={(e) => setCouponNoteInput(e.target.value)}
                    maxLength={80}
                    className="w-full h-11 px-2.5 rounded-xl bg-[#12110F] border border-[#322E27] text-xs"
                  />
                </label>
                <button
                  type="submit"
                  disabled={couponSaving}
                  className="sm:col-span-2 h-11 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-sm font-bold whitespace-nowrap"
                >
                  {couponSaving ? 'Adding...' : 'Add Code'}
                </button>
              </form>

              {coupons.length === 0 ? (
                <div className="py-4 text-xs text-[#8E8679]">No promo codes created yet.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {coupons.map((c) => (
                    <div
                      key={c.id}
                      className={`p-3.5 rounded-xl border flex flex-col gap-2 ${
                        c.active
                          ? 'bg-[#141311] border-[#322E27]'
                          : 'bg-[#141311]/50 border-[#26221C] opacity-70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-amber-300 text-sm">{c.code}</span>
                        <span className="text-xs font-semibold text-[#EAE4D7]">
                          {c.type === 'free'
                            ? 'FREE'
                            : c.type === 'percent'
                              ? `${c.value}% OFF`
                              : `₹${c.value} OFF`}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs text-[#8E8679] tabular-nums">
                        <span>
                          Used: {c.usedCount} / {c.maxUses ?? '∞'}
                          {c.note ? ` · ${c.note}` : ''}
                        </span>
                        <span className={c.active ? 'text-emerald-400' : 'text-[#8E8679]'}>
                          {c.active ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void handleToggleCoupon(c)}
                          className="flex-1 min-h-[36px] rounded-lg bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold"
                        >
                          {c.active ? 'Pause' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCoupon(c)}
                          className="min-h-[36px] min-w-[36px] rounded-lg bg-red-950/60 hover:bg-red-900/70 text-red-200 flex items-center justify-center"
                          aria-label={`Delete ${c.code}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Payments & Refunds Queue */}
            <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h3 className="font-display text-xl font-bold">Payments & Refunds</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 bg-[#141311] p-1 rounded-xl border border-[#2E2A24] overflow-x-auto max-w-full">
                    {['all', 'pending', 'paid', 'needs_refund', 'refunded', 'expired'].map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setPaymentFilter(f)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize whitespace-nowrap ${
                          paymentFilter === f
                            ? 'bg-amber-400 text-[#141311]'
                            : 'text-[#A89F91] hover:text-[#F5F2EB]'
                        }`}
                      >
                        {f.replace('_', ' ')}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => exportExcelReport('today')}
                    className="min-h-[40px] px-3.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Today&apos;s Excel</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadCsv(
                        `click-madi-payments-${todayLocalKey}.csv`,
                        [
                          'LocalDate',
                          'LocalTime',
                          'CreatedAtISO',
                          'SessionId',
                          'OrderId',
                          'PaymentID',
                          'Gateway',
                          'AmountINR',
                          'Status',
                          'PaidAtISO',
                          'RefundNote',
                          'RefundedAtISO',
                        ],
                        filteredPayments.map((p) => [
                          new Date(p.paidAt || p.createdAt).toLocaleDateString(),
                          new Date(p.paidAt || p.createdAt).toLocaleTimeString(),
                          p.createdAt,
                          p.sessionId,
                          p.orderId,
                          p.gatewayPaymentId || '',
                          p.gateway,
                          p.amountInr,
                          p.status,
                          p.paidAt || '',
                          p.refundNote || '',
                          p.refundedAt || '',
                        ])
                      )
                    }
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Filtered Excel</span>
                  </button>
                  {confirmClearScope === 'test_and_expired' ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={clearLoading}
                        onClick={() => void handleClearData('test_and_expired')}
                        className="min-h-[40px] px-3 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-bold whitespace-nowrap"
                      >
                        {clearLoading ? 'Cleaning...' : 'Confirm Clear'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearScope(null)}
                        className="min-h-[40px] px-2.5 rounded-xl bg-[#26231E] text-xs font-semibold"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearScope('test_and_expired')}
                      className="min-h-[40px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-[#D7D0C3] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-red-400" />
                      <span>Clear Expired</span>
                    </button>
                  )}
                </div>
              </div>

              {filteredPayments.length === 0 ? (
                <div className="py-10 text-center text-sm text-[#8E8679]">
                  No payments match this filter.
                </div>
              ) : (
                <>
                  {/* Mobile Payment Cards (thumb-friendly, zero horizontal overflow) */}
                  <div className="md:hidden space-y-3">
                    {filteredPayments.map((p) => (
                      <div
                        key={p.id}
                        className="p-4 rounded-xl bg-[#141311] border border-[#2C2821] space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono text-xs text-[#EAE4D7] truncate">
                              Order: {p.orderId}
                            </div>
                            {p.gatewayPaymentId && (
                              <div className="font-mono text-xs text-emerald-400 truncate mt-0.5">
                                Payment ID: {p.gatewayPaymentId}
                              </div>
                            )}
                            <div className="text-xs text-[#8E8679] mt-0.5 tabular-nums">
                              {p.gateway.toUpperCase()} · {new Date(p.paidAt || p.createdAt).toLocaleString()}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-mono text-lg font-bold tabular-nums">
                              ₹{p.amountInr}
                            </div>
                            <div className="text-xs capitalize text-amber-400">
                              {p.status.replace('_', ' ')}
                            </div>
                          </div>
                        </div>

                        {p.refundNote && (
                          <div className="text-xs text-[#A89F91]">Note: {p.refundNote}</div>
                        )}

                        {p.status === 'pending' && (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void handleApprovePayment(p.id)}
                              className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                            >
                              Approve Paid
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCashApprove({ paymentId: p.id })}
                              className="min-h-[44px] px-3 rounded-xl bg-[#26231E] border border-amber-400/40 text-amber-200 text-xs font-bold"
                            >
                              Cash
                            </button>
                            {p.gateway === 'mock' && (
                              <button
                                type="button"
                                onClick={() => void handleSimulatePayment(p.id, 'late')}
                                className="min-h-[44px] px-3 rounded-xl bg-[#26231E] text-xs font-semibold"
                              >
                                Test Late
                              </button>
                            )}
                          </div>
                        )}

                        {(p.status === 'paid' || p.status === 'needs_refund') && (
                          <div className="flex gap-2">
                            <input
                              type="text"
                              placeholder="Refund note"
                              value={refundNotes[p.id] || ''}
                              onChange={(e) =>
                                setRefundNotes((prev) => ({ ...prev, [p.id]: e.target.value }))
                              }
                              className="flex-1 min-h-[44px] px-3 rounded-xl bg-[#1C1A17] border border-[#322E27] text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleRefundPayment(p.id)}
                              className="min-h-[44px] px-3.5 rounded-xl bg-red-900/75 text-red-100 text-xs font-bold whitespace-nowrap"
                            >
                              Mark Refunded
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-[#2E2A24] text-[#8E8679]">
                          <th className="py-3 pr-4 font-medium">Time</th>
                          <th className="py-3 pr-4 font-medium">Order ID / Payment ID</th>
                          <th className="py-3 pr-4 font-medium">Amount</th>
                          <th className="py-3 pr-4 font-medium">Status</th>
                          <th className="py-3 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredPayments.map((p) => (
                          <tr key={p.id} className="border-b border-[#24211C]">
                            <td className="py-3 pr-4 font-mono text-xs tabular-nums">
                              {new Date(p.paidAt || p.createdAt).toLocaleString()}
                            </td>
                            <td className="py-3 pr-4">
                              <div className="font-mono text-xs">{p.orderId}</div>
                              {p.gatewayPaymentId && (
                                <div className="font-mono text-xs text-emerald-400 mt-0.5">
                                  Pay ID: {p.gatewayPaymentId}
                                </div>
                              )}
                              <div className="text-xs text-[#8E8679] uppercase">{p.gateway}</div>
                            </td>
                            <td className="py-3 pr-4 font-mono font-bold tabular-nums">
                              ₹{p.amountInr}
                            </td>
                            <td className="py-3 pr-4 capitalize font-medium">
                              {p.status.replace('_', ' ')}
                              {p.refundNote ? (
                                <div className="text-xs text-[#8E8679]">{p.refundNote}</div>
                              ) : null}
                            </td>
                            <td className="py-3 text-right">
                              <div className="inline-flex items-center gap-2">
                                {p.status === 'pending' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleApprovePayment(p.id)}
                                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                                    >
                                      Approve Paid
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleCashApprove({ paymentId: p.id })}
                                      className="px-3 py-1.5 rounded-lg bg-[#26231E] border border-amber-400/40 hover:bg-[#322E27] text-amber-200 text-xs font-semibold"
                                    >
                                      Cash Received
                                    </button>
                                    {p.gateway === 'mock' && (
                                      <button
                                        type="button"
                                        onClick={() => void handleSimulatePayment(p.id, 'late')}
                                        className="px-3 py-1.5 rounded-lg bg-[#2B2721] hover:bg-[#3A352C] text-xs font-semibold"
                                      >
                                        Test Late
                                      </button>
                                    )}
                                  </>
                                )}
                                {(p.status === 'paid' || p.status === 'needs_refund') && (
                                  <>
                                    <input
                                      type="text"
                                      placeholder="Refund note"
                                      value={refundNotes[p.id] || ''}
                                      onChange={(e) =>
                                        setRefundNotes((prev) => ({ ...prev, [p.id]: e.target.value }))
                                      }
                                      className="h-8 px-2.5 rounded-lg bg-[#12110F] border border-[#322E27] text-xs w-32"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => void handleRefundPayment(p.id)}
                                      className="px-3 py-1.5 rounded-lg bg-red-900/70 hover:bg-red-800 text-red-100 text-xs font-semibold"
                                    >
                                      Mark Refunded
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Section: Sessions & Gallery */}
        {section === 'sessions' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-xl sm:text-2xl font-bold">
                  Captured Sessions & Gallery
                </h2>
                <p className="text-xs sm:text-sm text-[#A89F91]">
                  {sessions.length} sessions · {sessionBreakdown.printed} printed ({sessionBreakdown.strips} strips, {sessionBreakdown.newspaper} newspaper)
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 bg-[#141311] p-1 rounded-xl border border-[#2E2A24] overflow-x-auto max-w-full">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'strips', label: 'Strips' },
                      { id: 'newspaper', label: 'Newspaper' },
                      { id: 'printed', label: 'Printed' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setGalleryFilter(f.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                        galleryFilter === f.id
                          ? 'bg-amber-400 text-[#141311]'
                          : 'text-[#A89F91] hover:text-[#F5F2EB]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => exportExcelReport('today')}
                  className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Today&apos;s Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      `click-madi-sessions-${todayLocalKey}.csv`,
                      [
                        'LocalDate',
                        'LocalTime',
                        'CreatedAtISO',
                        'SessionId',
                        'Format',
                        'Style',
                        'Quantity',
                        'Sheets',
                        'PriceINR',
                        'Status',
                        'PaymentGateway',
                        'OrderId',
                        'PaymentID',
                        'PaymentStatus',
                        'PaidAtISO',
                        'RetakeUsed',
                        'GalleryToken',
                        'GalleryURL',
                      ],
                      filteredSessions.map((s) => {
                        const p =
                          (s.paymentId ? payments.find((item) => item.id === s.paymentId) : undefined) ||
                          paymentBySessionId.get(s.id);
                        return [
                          new Date(s.createdAt).toLocaleDateString(),
                          new Date(s.createdAt).toLocaleTimeString(),
                          s.createdAt,
                          s.id,
                          s.format,
                          s.style,
                          s.quantity,
                          s.sheetsCount,
                          s.priceInr,
                          s.status,
                          p?.gateway || (s.priceInr <= 0 ? 'free' : ''),
                          p?.orderId || '',
                          p?.gatewayPaymentId || '',
                          p?.status || '',
                          p?.paidAt || '',
                          s.retakeUsed ? 'Yes' : 'No',
                          s.galleryToken,
                          `${window.location.origin}/g/${s.galleryToken}`,
                        ];
                      })
                    )
                  }
                  className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center gap-2 whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  <span>Filtered Excel</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredSessions.length === 0 ? (
                <div className="col-span-full p-12 rounded-2xl bg-[#1C1A17] border border-[#2E2A24] text-center text-[#8E8679]">
                  No sessions match this filter.
                </div>
              ) : (
                filteredSessions.map((s) => (
                  <div
                    key={s.id}
                    className="rounded-2xl bg-[#1C1A17] border border-[#2E2A24] overflow-hidden flex flex-col"
                  >
                    <div className="relative aspect-[4/3] bg-[#100F0E] flex items-center justify-center overflow-hidden">
                      {s.hasImage ? (
                        <>
                          <img
                            src={`/api/gallery/${s.galleryToken}/image`}
                            alt={`${s.format} print`}
                            className="w-full h-full object-contain"
                          />
                          <button
                            type="button"
                            onClick={() => setLightboxSession(s)}
                            className="absolute top-2.5 right-2.5 min-h-[40px] min-w-[40px] rounded-lg bg-black/75 text-[#F5F2EB] flex items-center justify-center"
                            aria-label="Inspect full size"
                          >
                            <Maximize2 className="w-4 h-4" />
                          </button>
                        </>
                      ) : (
                        <span className="text-xs font-mono text-[#7D7568] uppercase">
                          {s.status}
                        </span>
                      )}
                    </div>
                    <div className="p-4 space-y-3">
                      <div className="flex items-baseline justify-between">
                        <span className="font-semibold capitalize">
                          {s.format} · {s.style}
                        </span>
                        <span className="font-mono text-sm tabular-nums text-amber-400">
                          {s.priceInr > 0 ? `₹${s.priceInr}` : 'Free'}
                        </span>
                      </div>
                      <div className="text-xs text-[#8E8679] tabular-nums">
                        {new Date(s.createdAt).toLocaleString()} · {s.sheetsCount} sheet
                        {s.sheetsCount > 1 ? 's' : ''} · {s.status}
                      </div>
                      {(() => {
                        const p =
                          (s.paymentId ? payments.find((item) => item.id === s.paymentId) : undefined) ||
                          paymentBySessionId.get(s.id);
                        if (!p) return null;
                        return (
                          <div className="text-[11px] font-mono text-[#A89F91] space-y-0.5 truncate">
                            <div className="truncate">Order: {p.orderId}</div>
                            {p.gatewayPaymentId && (
                              <div className="text-emerald-400 truncate">Pay ID: {p.gatewayPaymentId}</div>
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex items-center gap-2 pt-2 border-t border-[#2A2620]">
                        {s.hasImage && (
                          <>
                            <a
                              href={`/api/gallery/${s.galleryToken}/image?download=1`}
                              download={`click-madi-${s.galleryToken}.png`}
                              className="flex-1 min-h-[44px] px-3 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center gap-1.5"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Save</span>
                            </a>
                            <button
                              type="button"
                              onClick={() =>
                                void sendCommand('REPRINT_SESSION', {
                                  galleryToken: s.galleryToken,
                                })
                              }
                              className="min-h-[44px] min-w-[44px] px-3 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center gap-1.5"
                              title="Reprint on booth"
                            >
                              <Printer className="w-3.5 h-3.5 text-amber-400" />
                            </button>
                            <a
                              href={`/g/${s.galleryToken}`}
                              target="_blank"
                              rel="noreferrer"
                              className="min-h-[44px] min-w-[44px] px-3 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center"
                              title="Open guest link"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleDeleteSession(s.id)}
                          className="min-h-[44px] min-w-[44px] px-3 rounded-lg bg-red-950/60 hover:bg-red-900/70 text-red-200 text-xs font-semibold flex items-center justify-center"
                          title="Delete session"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Section: Analytics & GST Tax Reports */}
        {section === 'analytics' && (() => {
          const days = analytics?.last7Days || [];
          const maxRev = Math.max(100, ...days.map((d) => d.revenueInr));
          const maxPrints = Math.max(1, ...days.map((d) => d.prints));
          const peakHours = (analytics?.peakHours || []).filter((_, i) => i >= 8 && i <= 23);
          const maxHour = Math.max(1, ...peakHours.map((h) => h.count));
          const stripsCount = analytics?.formatSplit.strips ?? sessionBreakdown.strips;
          const newspaperCount = analytics?.formatSplit.newspaper ?? sessionBreakdown.newspaper;
          const totalFmt = Math.max(1, stripsCount + newspaperCount);
          const gst = analytics?.gstSummary || {
            grossInr: summary?.totalRevenueInr ?? 0,
            taxableInr: summary?.totalRevenueInr ?? 0,
            gstInr: 0,
            gstPercent: config?.gstPercent ?? 0,
            gstin: config?.gstin || '',
          };
          const methods = analytics?.methodBreakdown || [];

          return (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-xl sm:text-2xl font-bold">
                    Daily Analytics &amp; Tax Summary
                  </h2>
                  <p className="text-xs sm:text-sm text-[#A89F91]">
                    Last 7 days revenue, print volume, peak hours, and GST-ready invoice export.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={exportGstTaxInvoiceCsv}
                  className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap self-start sm:self-auto"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Export GST Tax Invoice CSV</span>
                </button>
              </div>

              {/* GST Summary KPI Row */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                <div className="p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
                  <div className="text-xs text-[#A89F91]">Gross Revenue</div>
                  <div className="font-mono text-2xl font-bold tabular-nums mt-1">
                    ₹{gst.grossInr.toFixed(0)}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
                  <div className="text-xs text-[#A89F91]">Taxable Value</div>
                  <div className="font-mono text-2xl font-bold tabular-nums mt-1">
                    ₹{gst.taxableInr.toFixed(2)}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
                  <div className="text-xs text-[#A89F91]">GST ({gst.gstPercent}%)</div>
                  <div className="font-mono text-2xl font-bold tabular-nums text-amber-400 mt-1">
                    ₹{gst.gstInr.toFixed(2)}
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-[#1C1A17] border border-[#2E2A24]">
                  <div className="text-xs text-[#A89F91]">GSTIN</div>
                  <div className="font-mono text-sm font-bold truncate mt-2 text-[#EAE4D7]">
                    {gst.gstin || 'Not set (Settings)'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Pure-SVG Last 7 Days Revenue & Prints Chart */}
                <div className="lg:col-span-7 bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-lg font-bold">Last 7 Days Revenue &amp; Prints</h3>
                    <div className="flex items-center gap-3 text-xs text-[#A89F91]">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-sm bg-amber-400" />
                        <span>Revenue (₹)</span>
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400" />
                        <span>Prints</span>
                      </span>
                    </div>
                  </div>
                  <div className="w-full overflow-x-auto">
                    <svg viewBox="0 0 560 220" className="w-full min-w-[420px] h-52" role="img" aria-label="Last 7 days revenue and prints chart">
                      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                        const y = 175 - t * 145;
                        return (
                          <line
                            key={t}
                            x1="28"
                            y1={y}
                            x2="548"
                            y2={y}
                            stroke="#2E2A24"
                            strokeWidth="1"
                          />
                        );
                      })}
                      {days.map((d, idx) => {
                        const x = 44 + idx * 72;
                        const revH = Math.max(2, (d.revenueInr / maxRev) * 140);
                        const printH = Math.max(2, (d.prints / maxPrints) * 140);
                        return (
                          <g key={d.date}>
                            <rect
                              x={x}
                              y={175 - revH}
                              width="20"
                              height={revH}
                              rx="4"
                              fill="#FBBF24"
                            />
                            <text
                              x={x + 10}
                              y={170 - revH}
                              textAnchor="middle"
                              fill="#FDE68A"
                              fontSize="9"
                              fontFamily="monospace"
                            >
                              {d.revenueInr > 0 ? `₹${d.revenueInr}` : ''}
                            </text>
                            <rect
                              x={x + 24}
                              y={175 - printH}
                              width="16"
                              height={printH}
                              rx="4"
                              fill="#34D399"
                            />
                            <text
                              x={x + 32}
                              y={170 - printH}
                              textAnchor="middle"
                              fill="#A7F3D0"
                              fontSize="9"
                              fontFamily="monospace"
                            >
                              {d.prints > 0 ? d.prints : ''}
                            </text>
                            <text
                              x={x + 20}
                              y="196"
                              textAnchor="middle"
                              fill="#A89F91"
                              fontSize="10"
                            >
                              {d.label}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>

                {/* Format Split & Payment Method Breakdown */}
                <div className="lg:col-span-5 space-y-5">
                  <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                    <h3 className="font-display text-lg font-bold">Strips vs. Newspaper</h3>
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-[#EAE4D7] font-semibold">Photo Strips</span>
                          <span className="font-mono tabular-nums text-amber-400">
                            {stripsCount} ({Math.round((stripsCount / totalFmt) * 100)}%)
                          </span>
                        </div>
                        <div className="h-3 rounded-full bg-[#12110F] overflow-hidden">
                          <div
                            className="h-full bg-amber-400 rounded-full"
                            style={{ width: `${Math.round((stripsCount / totalFmt) * 100)}%` }}
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-[#EAE4D7] font-semibold">Newspaper Broadsheet</span>
                          <span className="font-mono tabular-nums text-emerald-400">
                            {newspaperCount} ({Math.round((newspaperCount / totalFmt) * 100)}%)
                          </span>
                        </div>
                        <div className="h-3 rounded-full bg-[#12110F] overflow-hidden">
                          <div
                            className="h-full bg-emerald-400 rounded-full"
                            style={{ width: `${Math.round((newspaperCount / totalFmt) * 100)}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-3">
                    <h3 className="font-display text-lg font-bold">Payment Methods</h3>
                    {methods.length === 0 ? (
                      <div className="text-xs text-[#8E8679]">No completed payments yet.</div>
                    ) : (
                      <div className="space-y-2">
                        {methods.map((m) => (
                          <div
                            key={m.method}
                            className="flex items-center justify-between py-2 border-b border-[#27231E] text-sm"
                          >
                            <span className="capitalize font-medium text-[#EAE4D7]">
                              {m.method.replace('_', ' ')}
                            </span>
                            <span className="font-mono tabular-nums text-xs text-[#A89F91]">
                              {m.count} txn ·{' '}
                              <span className="text-amber-400 font-bold">₹{m.revenueInr}</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Pure-SVG Peak Hours Chart */}
              <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-5 space-y-4">
                <h3 className="font-display text-lg font-bold">Peak Hours (8 AM – 11 PM)</h3>
                <div className="w-full overflow-x-auto">
                  <svg viewBox="0 0 640 160" className="w-full min-w-[460px] h-40" role="img" aria-label="Peak hours bar chart">
                    {peakHours.map((h, idx) => {
                      const x = 16 + idx * 38;
                      const barH = Math.max(3, (h.count / maxHour) * 105);
                      const label = h.hour === 12 ? '12p' : h.hour > 12 ? `${h.hour - 12}p` : `${h.hour}a`;
                      return (
                        <g key={h.hour}>
                          <rect
                            x={x}
                            y={128 - barH}
                            width="26"
                            height={barH}
                            rx="4"
                            fill={h.count > 0 ? '#FBBF24' : '#26231E'}
                          />
                          {h.count > 0 && (
                            <text
                              x={x + 13}
                              y={123 - barH}
                              textAnchor="middle"
                              fill="#FDE68A"
                              fontSize="9"
                              fontFamily="monospace"
                            >
                              {h.count}
                            </text>
                          )}
                          <text
                            x={x + 13}
                            y="146"
                            textAnchor="middle"
                            fill="#8E8679"
                            fontSize="9"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Section: Remote Settings & Supplies */}
        {section === 'settings' && (
          <div className="bg-[#1C1A17] border border-[#2E2A24] rounded-2xl p-4 sm:p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-xl sm:text-2xl font-bold">
                Remote Booth Configuration
              </h2>
              <button
                type="button"
                onClick={() => void handleResetMedia()}
                className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs sm:text-sm font-semibold"
              >
                Reset Paper Roll ({config?.mediaRemaining}/{config?.mediaCapacity})
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Brand Name</span>
                <input
                  type="text"
                  value={draft.brandName || ''}
                  onChange={(e) => updateDraft((d) => ({ ...d, brandName: e.target.value }))}
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Strip Footer</span>
                <input
                  type="text"
                  value={draft.brandFooter || ''}
                  onChange={(e) => updateDraft((d) => ({ ...d, brandFooter: e.target.value }))}
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Newspaper Masthead</span>
                <input
                  type="text"
                  value={draft.newspaperMasthead || ''}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, newspaperMasthead: e.target.value }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Newspaper Headline</span>
                <input
                  type="text"
                  value={draft.newspaperHeadline || ''}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, newspaperHeadline: e.target.value }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Newspaper Subheadline / Event Note</span>
                <input
                  type="text"
                  maxLength={140}
                  value={draft.newspaperSubheadline || ''}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, newspaperSubheadline: e.target.value }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Photo Strip Paper Theme</span>
                <select
                  value={draft.stripTheme || 'cream'}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, stripTheme: e.target.value as StripTheme }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                >
                  <option value="cream">Classic Cream</option>
                  <option value="obsidian">Midnight Obsidian</option>
                  <option value="blush">Soft Blush</option>
                  <option value="sage">Studio Sage</option>
                  <option value="gold">Royal Gold</option>
                  <option value="rose">Velvet Rose</option>
                </select>
                <div className="flex items-center gap-2 pt-1.5">
                  {(
                    [
                      { id: 'cream', bg: '#F4EFE6', label: 'Cream' },
                      { id: 'obsidian', bg: '#161412', label: 'Obsidian' },
                      { id: 'blush', bg: '#F5E4E4', label: 'Blush' },
                      { id: 'sage', bg: '#E3EAE4', label: 'Sage' },
                      { id: 'gold', bg: '#FAF3E0', label: 'Gold' },
                      { id: 'rose', bg: '#F8EBEE', label: 'Rose' },
                    ] as { id: StripTheme; bg: string; label: string }[]
                  ).map((swatch) => (
                    <button
                      key={swatch.id}
                      type="button"
                      onClick={() => updateDraft((d) => ({ ...d, stripTheme: swatch.id }))}
                      title={swatch.label}
                      aria-label={swatch.label}
                      className={`w-7 h-7 rounded-full border-2 transition-transform ${
                        (draft.stripTheme || 'cream') === swatch.id
                          ? 'border-amber-400 scale-110'
                          : 'border-[#3A342B]'
                      }`}
                      style={{ backgroundColor: swatch.bg }}
                    />
                  ))}
                </div>
              </label>
            </div>

            {/* Event Branding Logo Upload */}
            <div className="p-4 rounded-xl bg-[#141311] border border-[#2E2A24] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-16 h-16 rounded-xl bg-[#1C1A17] border border-[#322E27] flex items-center justify-center overflow-hidden shrink-0">
                  {config?.hasEventLogo ? (
                    <img
                      src={`/api/event-logo?t=${encodeURIComponent(config.eventLogoUpdatedAt || '1')}`}
                      alt="Event logo preview"
                      className="w-full h-full object-contain p-1"
                    />
                  ) : (
                    <Upload className="w-5 h-5 text-[#6F685C]" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-sm">Custom Event Logo</div>
                  <div className="text-xs text-[#A89F91]">
                    Shown subtly on the Attract screen and stamped on printed strips &amp; newspapers. PNG, JPG, or WebP (max 2 MB).
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadEventLogo(f);
                  }}
                />
                {config?.hasEventLogo && (
                  <label className="flex items-center gap-2 px-3 min-h-[40px] rounded-xl bg-[#1C1A17] border border-[#322E27] text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.eventLogoEnabled ?? config.eventLogoEnabled)}
                      onChange={(e) =>
                        updateDraft((d) => ({ ...d, eventLogoEnabled: e.target.checked }))
                      }
                      className="w-4 h-4 accent-amber-400"
                    />
                    <span>Show Logo</span>
                  </label>
                )}
                <button
                  type="button"
                  disabled={logoUploading}
                  onClick={() => logoInputRef.current?.click()}
                  className="min-h-[40px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{logoUploading ? 'Uploading...' : config?.hasEventLogo ? 'Replace Logo' : 'Upload Logo'}</span>
                </button>
                {config?.hasEventLogo && (
                  <button
                    type="button"
                    disabled={logoUploading}
                    onClick={() => void handleRemoveEventLogo()}
                    className="min-h-[40px] px-3 rounded-xl bg-red-950/60 hover:bg-red-900/70 text-red-200 text-xs font-semibold"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Camera Poses</span>
                <input
                  type="number"
                  value={draft.poseCount ?? 3}
                  onChange={(e) => updateDraft((d) => ({ ...d, poseCount: Number(e.target.value) }))}
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Countdown (sec)</span>
                <input
                  type="number"
                  value={draft.countdownSeconds ?? 3}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, countdownSeconds: Number(e.target.value) }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Idle Reset (sec)</span>
                <input
                  type="number"
                  value={draft.idleSeconds ?? 22}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, idleSeconds: Number(e.target.value) }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Pay Timeout (sec)</span>
                <input
                  type="number"
                  min={30}
                  max={600}
                  value={draft.paymentTimeoutSeconds ?? 180}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      paymentTimeoutSeconds: Number(e.target.value),
                    }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Newspaper Size</span>
                <select
                  value={draft.newspaperSize || '5x7'}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      newspaperSize: e.target.value === '6x8' ? '6x8' : '5x7',
                    }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                >
                  <option value="5x7">5×7 inch</option>
                  <option value="6x8">6×8 inch</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Camera Facing</span>
                <select
                  value={draft.cameraFacing || 'user'}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      cameraFacing: e.target.value === 'environment' ? 'environment' : 'user',
                    }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                >
                  <option value="user">Front Camera</option>
                  <option value="environment">Rear Camera</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <label className="flex items-center justify-between p-4 rounded-xl bg-[#141311] border border-[#2E2A24] cursor-pointer text-sm">
                <span>Mirror Camera</span>
                <input
                  type="checkbox"
                  checked={Boolean(draft.mirrorPreview)}
                  onChange={(e) => updateDraft((d) => ({ ...d, mirrorPreview: e.target.checked }))}
                  className="w-5 h-5 accent-amber-400"
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl bg-[#141311] border border-[#2E2A24] cursor-pointer text-sm">
                <span>Studio Fill Light</span>
                <input
                  type="checkbox"
                  checked={Boolean(draft.studioFillLight)}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, studioFillLight: e.target.checked }))
                  }
                  className="w-5 h-5 accent-amber-400"
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl bg-[#141311] border border-[#2E2A24] cursor-pointer text-sm">
                <span>Auto System Print</span>
                <input
                  type="checkbox"
                  checked={Boolean(draft.autoPrintDialog)}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, autoPrintDialog: e.target.checked }))
                  }
                  className="w-5 h-5 accent-amber-400"
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl bg-[#141311] border border-[#2E2A24] cursor-pointer text-sm">
                <span>Simulated Camera</span>
                <input
                  type="checkbox"
                  checked={Boolean(draft.simulatedCamera)}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, simulatedCamera: e.target.checked }))
                  }
                  className="w-5 h-5 accent-amber-400"
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl bg-[#141311] border border-[#2E2A24] cursor-pointer text-sm">
                <span>Sound Effects</span>
                <input
                  type="checkbox"
                  checked={Boolean(draft.soundEnabled)}
                  onChange={(e) => updateDraft((d) => ({ ...d, soundEnabled: e.target.checked }))}
                  className="w-5 h-5 accent-amber-400"
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl bg-[#141311] border border-[#2E2A24] cursor-pointer text-sm">
                <span>Countdown Voice Prompts</span>
                <input
                  type="checkbox"
                  checked={Boolean(draft.voicePromptsEnabled ?? true)}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, voicePromptsEnabled: e.target.checked }))
                  }
                  className="w-5 h-5 accent-amber-400"
                />
              </label>
            </div>

            {/* Paper Alert Threshold & GST Invoice Settings */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Low Paper Alert Threshold (sheets)</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={draft.lowPaperThreshold ?? 20}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, lowPaperThreshold: Number(e.target.value) }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">GST Rate (%)</span>
                <input
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  value={draft.gstPercent ?? 0}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, gstPercent: Number(e.target.value) }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Business GSTIN (Optional)</span>
                <input
                  type="text"
                  maxLength={20}
                  placeholder="22AAAAA0000A1Z5"
                  value={draft.gstin || ''}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, gstin: e.target.value.toUpperCase() }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm font-mono uppercase"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">Printer Model</span>
                <select
                  value={draft.printerProfile || 'canon_selphy_cp1500'}
                  onChange={(e) =>
                    updateDraft((d) => ({
                      ...d,
                      printerProfile:
                        e.target.value === 'system_default'
                          ? 'system_default'
                          : 'canon_selphy_cp1500',
                    }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm"
                >
                  <option value="canon_selphy_cp1500">Canon SELPHY CP1500 (4×6 Postcard)</option>
                  <option value="system_default">System Default Printer</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-[#A89F91]">
                  Canon SELPHY CP1500 LAN IP (Optional)
                </span>
                <input
                  type="text"
                  placeholder="Optional e.g. 192.168.1.50 (blank = AirPrint / USB)"
                  value={draft.selphyPrinterIp || ''}
                  onChange={(e) =>
                    updateDraft((d) => ({ ...d, selphyPrinterIp: e.target.value }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#322E27] text-sm font-mono"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <span className="text-sm text-amber-400">{saveNotice || ''}</span>
              <button
                type="button"
                onClick={() => void saveRemoteSettings('booth')}
                className="w-full sm:w-auto min-h-[48px] px-8 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-bold text-sm"
              >
                Push Settings to Tablet
              </button>
            </div>

            {/* Print Queue & Failed Job Retry */}
            <div className="pt-5 border-t border-[#2E2A24] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-lg font-bold">Print Queue &amp; Retry</h3>
                  <p className="text-xs text-[#A89F91]">
                    Recent print jobs dispatched from the booth. Retry any failed or skipped job in one tap.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={printerCheckLoading}
                    onClick={() => void handleCheckPrinterStatus()}
                    className="min-h-[40px] px-3 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Wifi className="w-3.5 h-3.5 text-amber-400" />
                    <span>{printerCheckLoading ? 'Checking...' : 'Check Printer'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendCommand('TEST_PRINT')}
                    className="min-h-[40px] px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-1.5"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Test Print</span>
                  </button>
                </div>
              </div>

              {printJobs.length === 0 ? (
                <div className="text-xs text-[#8E8679] py-3">No print jobs logged yet.</div>
              ) : (
                <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
                  {printJobs.slice(0, 25).map((job) => (
                    <div
                      key={job.id}
                      className="p-3 rounded-xl bg-[#141311] border border-[#2E2A24] flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold capitalize text-[#EAE4D7]">
                          {job.format} · {job.copies} cop{job.copies === 1 ? 'y' : 'ies'} ·{' '}
                          <span className="font-mono text-[#A89F91]">{job.mode}</span>
                        </div>
                        <div className="text-[#8E8679] tabular-nums">
                          {new Date(job.createdAt).toLocaleString()}
                          {job.error ? ` · ${job.error}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`uppercase font-bold text-[10px] px-2 py-0.5 rounded ${
                            job.status === 'failed'
                              ? 'bg-red-950/70 text-red-300 border border-red-700/50'
                              : job.status === 'queued'
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-400/40'
                                : 'bg-emerald-950/60 text-emerald-300 border border-emerald-700/40'
                          }`}
                        >
                          {job.status}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRetryPrintJob(job.id)}
                          className="min-h-[34px] px-3 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB] font-semibold"
                        >
                          Retry
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Data Cleanup & Excel Export */}
            <div className="pt-5 border-t border-[#2E2A24] space-y-3">
              <div>
                <h3 className="font-display text-lg font-bold">Data & Reports</h3>
                <p className="text-xs text-[#A89F91]">
                  Download today&apos;s complete Excel sheet (with Payment IDs, Order IDs & gallery links) or clear old test records without touching your settings.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => exportExcelReport('today')}
                  className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Export Today&apos;s Excel ({todayReportCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => exportExcelReport('all')}
                  className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  <span>Export All History</span>
                </button>
                <a
                  href="/api/download/apk"
                  download="ClickMadi-Kiosk.apk"
                  className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap shadow-md"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Android APK</span>
                </a>
                <PWAInstallButton showGuideWhenUnavailable />

                {confirmClearScope === 'test_and_expired' ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={clearLoading}
                      onClick={() => void handleClearData('test_and_expired')}
                      className="min-h-[44px] px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-bold whitespace-nowrap"
                    >
                      {clearLoading ? 'Cleaning...' : 'Confirm Clean Test/Expired'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearScope(null)}
                      className="min-h-[44px] px-3 rounded-xl bg-[#26231E] text-xs font-semibold"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearScope('test_and_expired')}
                    className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap"
                  >
                    <Trash2 className="w-4 h-4 text-amber-400" />
                    <span>Clear Test & Expired</span>
                  </button>
                )}

                {confirmClearScope === 'all' ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={clearLoading}
                      onClick={() => void handleClearData('all')}
                      className="min-h-[44px] px-4 rounded-xl bg-red-700 hover:bg-red-600 text-white text-xs font-bold whitespace-nowrap"
                    >
                      {clearLoading ? 'Clearing...' : 'Confirm Wipe All History'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearScope(null)}
                      className="min-h-[44px] px-3 rounded-xl bg-[#26231E] text-xs font-semibold"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearScope('all')}
                    className="min-h-[44px] px-4 rounded-xl bg-red-950/60 hover:bg-red-900/70 text-red-200 text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Clear All History</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Mobile Fixed Bottom Thumb Navigation Bar */}
      <nav
        aria-label="Remote portal navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-[#191714]/95 backdrop-blur-md border-t border-[#2E2A24] grid grid-cols-5 items-center"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`relative min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors ${
                active ? 'text-amber-400' : 'text-[#8E8679] hover:text-[#EAE4D7]'
              }`}
            >
              <div className="relative">
                <Icon className="w-5 h-5" />
                {item.id === 'payments' && paymentAlertCount > 0 && (
                  <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-[#141311] font-mono text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {paymentAlertCount}
                  </span>
                )}
              </div>
              <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                {item.mobileLabel}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Full-Size Photo Lightbox Modal */}
      {lightboxSession && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4 sm:p-8"
          onClick={() => setLightboxSession(null)}
        >
          <div
            className="w-full max-w-3xl bg-[#1A1815] border border-[#322E27] rounded-2xl overflow-hidden flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[#2E2A24] gap-3">
              <div className="min-w-0">
                <div className="font-semibold capitalize">
                  {lightboxSession.format} · {lightboxSession.style}
                </div>
                <div className="text-xs text-[#A89F91] tabular-nums">
                  {new Date(lightboxSession.createdAt).toLocaleString()}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    void sendCommand('REPRINT_SESSION', {
                      galleryToken: lightboxSession.galleryToken,
                    });
                    setLightboxSession(null);
                  }}
                  className="min-h-[40px] px-3.5 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5 text-amber-400" />
                  <span>Reprint</span>
                </button>
                <a
                  href={`/api/gallery/${lightboxSession.galleryToken}/image?download=1`}
                  download={`click-madi-${lightboxSession.galleryToken}.png`}
                  className="min-h-[40px] px-3.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PNG</span>
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxSession(null)}
                  className="min-h-[40px] min-w-[40px] rounded-lg bg-[#26231E] hover:bg-[#322E27] flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 sm:p-6 bg-[#100F0E] flex flex-col items-center gap-5">
              <img
                src={`/api/gallery/${lightboxSession.galleryToken}/image`}
                alt="Full resolution print"
                className="max-h-[65vh] w-auto object-contain rounded-lg shadow-2xl"
              />
              {(lightboxSession.btsCount || 0) > 0 && (
                <div className="w-full border-t border-[#2E2A24] pt-4 space-y-3">
                  <div className="text-xs font-semibold uppercase tracking-wider text-amber-400">
                    Behind-the-Scenes Photos ({lightboxSession.btsCount})
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {Array.from({ length: lightboxSession.btsCount || 0 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="bg-[#1C1A17] border border-[#2E2A24] rounded-xl p-2 flex flex-col gap-2"
                      >
                        <img
                          src={`/api/gallery/${lightboxSession.galleryToken}/bts/${idx}`}
                          alt={`Behind-the-scenes pose ${idx + 1}`}
                          className="w-full aspect-[4/3] object-cover rounded-md"
                          loading="lazy"
                        />
                        <a
                          href={`/api/gallery/${lightboxSession.galleryToken}/bts/${idx}?download=1`}
                          download={`click-madi-${lightboxSession.galleryToken}-bts-${idx + 1}.jpg`}
                          className="text-center text-xs font-semibold py-1.5 rounded-lg bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB]"
                        >
                          Download Pose {idx + 1}
                        </a>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Fullscreen Live Video Theater Modal */}
      {liveVideoFullscreen && (
        <div
          className="fixed inset-0 z-50 bg-black/95 flex flex-col p-3 sm:p-5 gap-3"
          onClick={() => setLiveVideoFullscreen(false)}
        >
          <div
            className="flex items-center justify-between gap-3 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
              <span className="font-mono text-sm font-bold text-[#F5F2EB] truncate">
                LIVE · {liveVideoFps} FPS · {liveVideoResolution.w}×{liveVideoResolution.h}
              </span>
              <span className="hidden sm:inline font-mono text-xs text-[#A89F91]">
                {liveVideoKbps} KB/s
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="hidden sm:flex items-center gap-1 bg-[#1A1815] p-1 rounded-xl border border-[#2E2A24]">
                {(['saver', 'smooth', 'hd'] as VideoQualityPreset[]).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleSelectVideoQuality(preset)}
                    className={`min-h-[32px] px-2.5 rounded-lg text-xs font-bold ${
                      liveVideoQuality === preset
                        ? 'bg-amber-400 text-[#141311]'
                        : 'text-[#A89F91] hover:text-[#F5F2EB]'
                    }`}
                  >
                    {VIDEO_QUALITY_PRESETS[preset].label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setLiveVideoFullscreen(false)}
                className="min-h-[40px] min-w-[40px] rounded-xl bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB] flex items-center justify-center"
                aria-label="Close fullscreen live video"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 min-h-0 flex items-center justify-center bg-[#0A0908] rounded-2xl overflow-hidden border border-[#2A2620]"
            onClick={(e) => e.stopPropagation()}
          >
            <canvas
              ref={fullscreenCanvasRef}
              className="max-w-full max-h-full w-auto h-auto object-contain"
            />
          </div>

          <div
            className="flex flex-wrap items-center justify-center gap-2 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            {telemetry?.screen === 'CAPTURE' && (
              <button
                type="button"
                onClick={() => void sendCommand('TRIGGER_SNAP')}
                className="min-h-[44px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xs sm:text-sm font-bold flex items-center gap-1.5"
              >
                <Zap className="w-4 h-4" />
                <span>Snap Now</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                sendLiveVideoControl('flip_camera');
                void pushConfigPatch(
                  {
                    cameraFacing:
                      config?.cameraFacing === 'environment' ? 'user' : 'environment',
                  },
                  `Camera lens switched to ${config?.cameraFacing === 'environment' ? 'Front' : 'Rear'}`
                );
              }}
              className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs sm:text-sm font-semibold flex items-center gap-1.5"
            >
              <SwitchCamera className="w-4 h-4 text-amber-400" />
              <span>Flip Camera</span>
            </button>
            <button
              type="button"
              onClick={() => {
                sendLiveVideoControl('toggle_fill_light');
                void pushConfigPatch(
                  { studioFillLight: !config?.studioFillLight },
                  config?.studioFillLight ? 'Studio Fill Light OFF' : 'Studio Fill Light ON'
                );
              }}
              className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-semibold flex items-center gap-1.5 ${
                config?.studioFillLight
                  ? 'bg-[#FFF5DF] text-[#141311]'
                  : 'bg-[#26231E] hover:bg-[#322E27] text-[#F5F2EB]'
              }`}
            >
              <Sun className="w-4 h-4" />
              <span>Light: {config?.studioFillLight ? 'ON' : 'OFF'}</span>
            </button>
            <button
              type="button"
              onClick={handleCaptureSnapshot}
              className="min-h-[44px] px-4 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs sm:text-sm font-semibold flex items-center gap-1.5"
            >
              <Download className="w-4 h-4 text-amber-400" />
              <span>Save Snapshot</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

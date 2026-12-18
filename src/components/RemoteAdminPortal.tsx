import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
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
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type {
  KioskScreen,
  KioskSession,
  KioskSettings,
  LiveKioskTelemetry,
  PaymentGatewayMode,
  PaymentRecord,
  PhotoStyle,
  PrintFormat,
  PublicKioskConfig,
  RemoteCommandType,
  StripQuantity,
  StripTheme,
} from '../lib/kioskTypes';
import { playSuccessChime, playTapSound } from '../lib/sound';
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

type AdminSection = 'monitor' | 'payments' | 'sessions' | 'settings';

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
            paymentGateway: draft.paymentGateway,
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

  const config = overview?.config;
  const summary = overview?.summary;
  const payments = overview?.payments || [];
  const sessions = overview?.sessions || [];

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
        {summary && summary.mediaRemaining <= 20 && (
          <div className="p-4 rounded-xl bg-red-950/50 border border-red-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold text-red-200">
                  Low Print Paper: {summary.mediaRemaining} sheets remaining
                </div>
                <div className="text-xs sm:text-sm text-red-200/80">
                  Refill the paper cassette soon and tap Reset Roll to restore the supply counter.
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
            <button
              type="button"
              onClick={() =>
                void sendCommand('CONFIRM_PAYMENT', {
                  sessionId: telemetry.activeSessionId || undefined,
                })
              }
              className="min-h-[48px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm whitespace-nowrap shrink-0"
            >
              Approve Payment Now
            </button>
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
                <div className="aspect-video rounded-xl bg-[#100F0E] border border-[#2B2721] overflow-hidden flex items-center justify-center relative">
                  {telemetry?.liveFrameDataUrl ? (
                    <>
                      <img
                        src={telemetry.liveFrameDataUrl}
                        alt="Live booth camera or print feed"
                        className="w-full h-full object-contain"
                      />
                      <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-md bg-black/75 font-mono text-[11px] text-amber-300">
                        {telemetry.screen === 'CAPTURE'
                          ? `LIVE POSE ${Math.min(telemetry.poseIndex + 1, telemetry.poseTotal || 3)}/${telemetry.poseTotal || 3}`
                          : telemetry.screen === 'PREVIEW'
                            ? 'PRINT PREVIEW'
                            : telemetry.cameraStatus === 'simulated'
                              ? 'TEST CAMERA LIVE'
                              : 'STANDBY CAMERA LIVE'}
                      </div>
                    </>
                  ) : (
                    <div className="text-center space-y-3 p-4 sm:p-5 max-w-sm">
                      <Camera className="w-8 h-8 text-amber-400/80 mx-auto" />
                      <div className="text-sm sm:text-base font-bold text-[#F5F2EB]">
                        {!isKioskFresh
                          ? 'Booth Switched Off or Locked'
                          : telemetry?.cameraStatus === 'error'
                            ? 'Booth Camera Attention Needed'
                            : `Booth on ${telemetry?.screen || 'ATTRACT'} Screen`}
                      </div>
                      <p className="text-xs sm:text-sm text-[#A89F91] leading-relaxed">
                        {!isKioskFresh
                          ? 'Open the booth screen (/) or tap Turn Booth ON below to unlock and connect the live camera.'
                          : telemetry?.cameraStatus === 'error'
                            ? telemetry.cameraError ||
                              'Allow camera access on the booth device, or switch to Test Camera right here.'
                            : isCamWatchOn
                              ? 'Connecting to booth camera...'
                              : 'Tap Watch Live Cam above to view the booth camera right now even before a guest starts.'}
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
                        {isKioskFresh && telemetry?.cameraStatus === 'error' && (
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

                {/* Camera Controls Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void pushConfigPatch(
                        {
                          cameraFacing:
                            config?.cameraFacing === 'environment' ? 'user' : 'environment',
                        },
                        `Camera lens switched to ${config?.cameraFacing === 'environment' ? 'Front' : 'Rear'}`
                      )
                    }
                    className="min-h-[44px] px-2.5 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <SwitchCamera className="w-4 h-4 text-amber-400 shrink-0" />
                    <span className="truncate">
                      {config?.cameraFacing === 'environment' ? 'Rear Lens' : 'Front Lens'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void pushConfigPatch(
                        { mirrorPreview: !config?.mirrorPreview },
                        config?.mirrorPreview ? 'Mirror OFF' : 'Mirror ON'
                      )
                    }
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
                    onClick={() =>
                      void pushConfigPatch(
                        { studioFillLight: !config?.studioFillLight },
                        config?.studioFillLight ? 'Studio Fill Light OFF' : 'Studio Fill Light ON'
                      )
                    }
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
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => void handleApprovePayment(p.id)}
                              className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                            >
                              Approve Paid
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
                </select>
              </label>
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
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-[#191714]/95 backdrop-blur-md border-t border-[#2E2A24] grid grid-cols-4 items-center"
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
    </div>
  );
}

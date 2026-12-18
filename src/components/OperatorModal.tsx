import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Delete,
  Download,
  ExternalLink,
  Maximize2,
  Minimize2,
  Power,
  Printer,
  RefreshCw,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import type { KioskSession, KioskSettings, PublicKioskConfig, StripTheme } from '../lib/kioskTypes';

interface OperatorModalProps {
  config: PublicKioskConfig;
  isFullscreen: boolean;
  wakeLockActive: boolean;
  onToggleFullscreen: () => void;
  onToggleWakeLock: () => void;
  onPrintImage: (url: string) => void;
  onOpenRemoteAdmin?: () => void;
  onEnterKiosk?: () => void;
  onLockBooth?: () => void;
  onConfigUpdated: (next: PublicKioskConfig) => void;
  onClose: () => void;
}

interface SessionsResponse {
  sessions: KioskSession[];
  summary: {
    totalSessions: number;
    todayCount: number;
    totalSheetsPrinted: number;
    totalRevenueInr: number;
    mediaRemaining: number;
    mediaCapacity: number;
  };
}

type AdminTab = 'gallery' | 'settings' | 'tablet';

export function OperatorModal({
  config,
  isFullscreen,
  wakeLockActive,
  onToggleFullscreen,
  onToggleWakeLock,
  onPrintImage,
  onOpenRemoteAdmin,
  onEnterKiosk,
  onLockBooth,
  onConfigUpdated,
  onClose,
}: OperatorModalProps) {
  const [unlocked, setUnlocked] = useState(!config.hasPin);
  const [pinInput, setPinInput] = useState('');
  const [verifiedPin, setVerifiedPin] = useState('');
  const [pinError, setPinError] = useState('');

  const [tab, setTab] = useState<AdminTab>('gallery');
  const [sessionsData, setSessionsData] = useState<SessionsResponse | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(false);

  const [draft, setDraft] = useState<Partial<KioskSettings>>({ ...config });
  const [priceInputs, setPriceInputs] = useState({
    strip_6: String(config.prices.strip_6),
    strip_12: String(config.prices.strip_12),
    strip_18: String(config.prices.strip_18),
    newspaper: String(config.prices.newspaper),
  });
  const draftInitializedRef = useRef(false);
  const [newPin, setNewPin] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [phoneRemoteQr, setPhoneRemoteQr] = useState('');
  const [copiedRemoteUrl, setCopiedRemoteUrl] = useState(false);

  const remoteAdminUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/admin` : '/admin';

  useEffect(() => {
    if (!unlocked || tab !== 'tablet' || phoneRemoteQr) return;
    void QRCode.toDataURL(remoteAdminUrl, { margin: 1, width: 240 })
      .then((url) => setPhoneRemoteQr(url))
      .catch(() => {});
  }, [phoneRemoteQr, remoteAdminUrl, tab, unlocked]);

  useEffect(() => {
    if (!draftInitializedRef.current) {
      setDraft({ ...config });
      setPriceInputs({
        strip_6: String(config.prices.strip_6),
        strip_12: String(config.prices.strip_12),
        strip_18: String(config.prices.strip_18),
        newspaper: String(config.prices.newspaper),
      });
      draftInitializedRef.current = true;
    } else {
      // Gateway changes save immediately, so always stay locked to the authoritative server gateway
      setDraft((d) =>
        d.paymentGateway === config.paymentGateway
          ? d
          : { ...d, paymentGateway: config.paymentGateway }
      );
    }
  }, [config]);

  const fetchSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await fetch('/api/sessions');
      if (res.ok) {
        const data = (await res.json()) as SessionsResponse;
        setSessionsData(data);
      }
    } catch {
      // ignore network error
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    if (unlocked) {
      fetchSessions();
    }
  }, [unlocked, fetchSessions]);

  const handleDigit = useCallback((digit: string) => {
    setPinError('');
    setPinInput((p) => (p.length < 6 ? p + digit : p));
  }, []);

  const handleBackspace = useCallback(() => {
    setPinError('');
    setPinInput((p) => p.slice(0, -1));
  }, []);

  const handleVerifyPin = useCallback(async () => {
    if (!pinInput || verifyingPin) return;
    setVerifyingPin(true);
    setPinError('');
    try {
      const res = await fetch('/api/admin/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinInput }),
      });
      if (!res.ok) {
        setPinError('Unable to verify PIN');
        return;
      }
      const data = (await res.json()) as { valid: boolean };
      if (data.valid) {
        setVerifiedPin(pinInput);
        setUnlocked(true);
      } else {
        setPinError('Incorrect PIN');
        setPinInput('');
      }
    } catch {
      setPinError('Server connection error');
    } finally {
      setVerifyingPin(false);
    }
  }, [pinInput, verifyingPin]);

  useEffect(() => {
    if (unlocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key >= '0' && e.key <= '9') {
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        handleBackspace();
      } else if (e.key === 'Enter') {
        handleVerifyPin();
      } else if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [unlocked, handleDigit, handleBackspace, handleVerifyPin, onClose]);

  const parsePrice = (raw: string, fallback: number): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 && raw.trim() !== '' ? Math.round(n) : fallback;
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setSaveMessage(null);
    try {
      const nextPrices = {
        strip_6: parsePrice(priceInputs.strip_6, config.prices.strip_6),
        strip_12: parsePrice(priceInputs.strip_12, config.prices.strip_12),
        strip_18: parsePrice(priceInputs.strip_18, config.prices.strip_18),
        newspaper: parsePrice(priceInputs.newspaper, config.prices.newspaper),
      };
      const { paymentGateway: _ignoreGw, ...restDraft } = draft;
      const payload: Partial<KioskSettings> = {
        ...restDraft,
        prices: nextPrices,
      };
      if (newPin.trim().length >= 4) {
        payload.operatorPin = newPin.trim();
      }
      const res = await fetch('/api/admin/config', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-operator-pin': verifiedPin,
        },
        body: JSON.stringify({ settings: payload }),
      });
      if (res.ok) {
        const updated = (await res.json()) as PublicKioskConfig;
        onConfigUpdated(updated);
        setDraft({ ...updated });
        setPriceInputs({
          strip_6: String(updated.prices.strip_6),
          strip_12: String(updated.prices.strip_12),
          strip_18: String(updated.prices.strip_18),
          newspaper: String(updated.prices.newspaper),
        });
        if (newPin.trim().length >= 4) {
          setVerifiedPin(newPin.trim());
          setNewPin('');
        }
        setSaveMessage({ ok: true, text: 'Settings saved and pushed live to kiosk' });
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveMessage({ ok: false, text: errData.error || 'Failed to save settings' });
      }
    } catch {
      setSaveMessage({ ok: false, text: 'Network error while saving settings' });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetMedia = async () => {
    try {
      const res = await fetch('/api/admin/reset-media', {
        method: 'POST',
        headers: { 'x-operator-pin': verifiedPin },
      });
      if (res.ok) {
        const updated = (await res.json()) as PublicKioskConfig;
        onConfigUpdated(updated);
        setDraft((prev) => ({
          ...prev,
          mediaRemaining: updated.mediaRemaining,
          mediaCapacity: updated.mediaCapacity,
        }));
        fetchSessions();
      }
    } catch {
      // ignore
    }
  };

  const handleDeleteSession = async (id: string) => {
    try {
      const res = await fetch(`/api/sessions/${id}`, {
        method: 'DELETE',
        headers: {
          'x-operator-pin': verifiedPin,
          'X-Requested-With': 'ClickMadi',
        },
      });
      if (res.ok) {
        fetchSessions();
      }
    } catch {
      // ignore
    }
  };

  const handlePrintFromHistory = (token: string) => {
    onPrintImage(`/api/gallery/${token}/image`);
  };

  return (
    <div className="no-print fixed inset-0 z-50 bg-[#0B0A09]/88 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-5xl max-h-[92vh] bg-[#1A1815] border border-[#322E27] rounded-3xl flex flex-col overflow-hidden text-[#F5F2EB] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-[#2E2A24] shrink-0">
          <div>
            <h2 className="font-display text-2xl font-bold">Operator Console</h2>
            <p className="text-sm text-[#A89F91]">
              Manage gallery captures, booth settings, and tablet display
            </p>
          </div>
          <div className="flex items-center gap-3">
            {unlocked && onOpenRemoteAdmin && (
              <button
                type="button"
                onClick={onOpenRemoteAdmin}
                className="min-h-[48px] px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-sm font-bold flex items-center gap-2 whitespace-nowrap"
              >
                <span>Open Admin Portal</span>
                <ExternalLink className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[48px] min-w-[48px] rounded-xl bg-[#26231E] hover:bg-[#322E27] flex items-center justify-center text-[#F5F2EB]"
              aria-label="Close Operator Console"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
        </div>

        {/* PIN Gate */}
        {!unlocked ? (
          <div className="flex-1 overflow-y-auto p-6 sm:p-8 flex flex-col items-center justify-center gap-5">
            <div className="text-center space-y-1">
              <div className="text-xl font-semibold">Enter Operator PIN</div>
              <div className="text-sm text-[#9D9587]">
                Enter keypad PIN or type on keyboard to unlock booth settings
              </div>
            </div>

            <div className="h-14 w-60 rounded-2xl bg-[#11100E] border border-[#322E27] flex items-center justify-center font-mono text-3xl tracking-[0.4em] tabular-nums">
              {'•'.repeat(pinInput.length)}
            </div>

            {pinError && <div className="text-red-400 text-base font-medium">{pinError}</div>}

            <div className="grid grid-cols-3 gap-3 w-72">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  onClick={() => handleDigit(digit)}
                  className="h-14 sm:h-16 rounded-2xl bg-[#24211C] hover:bg-[#302B24] text-2xl font-semibold tabular-nums"
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                onClick={handleBackspace}
                className="h-14 sm:h-16 rounded-2xl bg-[#24211C] hover:bg-[#302B24] text-base font-medium text-[#B8B1A3] flex items-center justify-center gap-1.5"
                aria-label="Backspace"
              >
                <Delete className="w-5 h-5" />
                <span>Del</span>
              </button>
              <button
                type="button"
                onClick={() => handleDigit('0')}
                className="h-14 sm:h-16 rounded-2xl bg-[#24211C] hover:bg-[#302B24] text-2xl font-semibold tabular-nums"
              >
                0
              </button>
              <button
                type="button"
                disabled={verifyingPin || pinInput.length === 0}
                onClick={handleVerifyPin}
                className="h-14 sm:h-16 rounded-2xl bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-[#141311] text-lg font-bold"
              >
                {verifyingPin ? '...' : 'Unlock'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Navigation Tabs */}
            <div className="flex items-center gap-2 px-6 pt-4 border-b border-[#2E2A24] shrink-0">
              {(
                [
                  { id: 'gallery', label: 'Session Gallery' },
                  { id: 'settings', label: 'Booth Settings' },
                  { id: 'tablet', label: 'Tablet & Supplies' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-5 py-3 text-base font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    tab === item.id
                      ? 'border-amber-400 text-amber-400'
                      : 'border-transparent text-[#A89F91] hover:text-[#F5F2EB]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {tab === 'gallery' && (
                <div className="space-y-6">
                  {sessionsData && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <div className="p-4 rounded-2xl bg-[#221F1A] border border-[#302B24]">
                        <div className="text-sm text-[#A89F91]">Today's Prints</div>
                        <div className="font-mono text-3xl font-bold tabular-nums mt-1">
                          {sessionsData.summary.todayCount}
                        </div>
                      </div>
                      <div className="p-4 rounded-2xl bg-[#221F1A] border border-[#302B24]">
                        <div className="text-sm text-[#A89F91]">Total Sheets</div>
                        <div className="font-mono text-3xl font-bold tabular-nums mt-1">
                          {sessionsData.summary.totalSheetsPrinted}
                        </div>
                      </div>
                      <div className="p-4 rounded-2xl bg-[#221F1A] border border-[#302B24]">
                        <div className="text-sm text-[#A89F91]">Media Remaining</div>
                        <div className="font-mono text-3xl font-bold tabular-nums mt-1">
                          {sessionsData.summary.mediaRemaining}
                        </div>
                      </div>
                      <div className="p-4 rounded-2xl bg-[#221F1A] border border-[#302B24]">
                        <div className="text-sm text-[#A89F91]">Total Sessions</div>
                        <div className="font-mono text-3xl font-bold tabular-nums mt-1">
                          {sessionsData.summary.totalSessions}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold">Recent Captures</h3>
                    <button
                      type="button"
                      onClick={fetchSessions}
                      className="px-4 py-2 rounded-xl bg-[#26231E] hover:bg-[#322E27] text-sm font-medium flex items-center gap-2"
                    >
                      <RefreshCw className={`w-4 h-4 ${loadingSessions ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>

                  {!sessionsData || sessionsData.sessions.length === 0 ? (
                    <div className="p-10 rounded-2xl bg-[#141311] border border-[#2E2A24] text-center text-[#9D9587]">
                      No photo sessions captured yet.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {sessionsData.sessions.map((s) => (
                        <div
                          key={s.id}
                          className="rounded-2xl bg-[#221F1A] border border-[#302B24] overflow-hidden flex flex-col"
                        >
                          <div className="aspect-[4/3] bg-[#141311] flex items-center justify-center overflow-hidden">
                            {s.hasImage ? (
                              <img
                                src={`/api/gallery/${s.galleryToken}/image`}
                                alt={`${s.format} capture`}
                                className="w-full h-full object-contain"
                              />
                            ) : (
                              <span className="text-sm text-[#7D7568] uppercase">
                                {s.status}
                              </span>
                            )}
                          </div>
                          <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                            <div>
                              <div className="font-semibold capitalize">
                                {s.format} · {s.style}
                              </div>
                              <div className="text-xs text-[#A89F91] mt-0.5 tabular-nums">
                                {new Date(s.createdAt).toLocaleString()} · {s.sheetsCount}{' '}
                                {s.sheetsCount === 1 ? 'sheet' : 'sheets'}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 pt-2 border-t border-[#2E2A24]">
                              {s.hasImage ? (
                                <>
                                  <a
                                    href={`/api/gallery/${s.galleryToken}/image?download=1`}
                                    download={`click-madi-${s.galleryToken}.png`}
                                    className="flex-1 py-2 px-3 rounded-xl bg-[#2E2A23] hover:bg-[#3A352C] text-xs font-semibold flex items-center justify-center gap-1.5"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                    <span>Save</span>
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() => handlePrintFromHistory(s.galleryToken)}
                                    className="py-2 px-3 rounded-xl bg-[#2E2A23] hover:bg-[#3A352C] text-xs font-semibold flex items-center justify-center gap-1.5"
                                    title="Print"
                                  >
                                    <Printer className="w-3.5 h-3.5" />
                                  </button>
                                  <a
                                    href={`/g/${s.galleryToken}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="py-2 px-3 rounded-xl bg-[#2E2A23] hover:bg-[#3A352C] text-xs font-semibold flex items-center justify-center"
                                    title="Open QR Page"
                                  >
                                    <ExternalLink className="w-3.5 h-3.5" />
                                  </a>
                                </>
                              ) : (
                                <span className="flex-1 text-xs text-[#8E8679]">
                                  {s.priceInr > 0 ? `₹${s.priceInr}` : 'Free'} · {s.status}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteSession(s.id)}
                                className="py-2 px-3 rounded-xl bg-red-950/60 hover:bg-red-900/70 text-red-200 text-xs font-semibold flex items-center justify-center"
                                title="Delete"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'settings' && (
                <div className="space-y-6">
                  {/* Private Mode vs Paid Mode */}
                  <div className="p-5 rounded-2xl bg-[#221F1A] border border-[#302B24] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="text-lg font-semibold">Private Free Mode</div>
                      <div className="text-sm text-[#A89F91]">
                        Skips payment screens for personal home or private party tablet use. Turn off to test UPI payment flow.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, privateMode: !d.privateMode }))}
                      className={`min-h-[48px] px-6 rounded-xl font-bold transition-colors whitespace-nowrap shrink-0 ${
                        draft.privateMode
                          ? 'bg-amber-400 text-[#141311]'
                          : 'bg-[#2E2A23] text-[#F5F2EB]'
                      }`}
                    >
                      {draft.privateMode ? 'Private Mode: ON' : 'Paid Mode: ON'}
                    </button>
                  </div>

                  {/* Branding & Newspaper Copy */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Booth Brand Name</span>
                      <input
                        type="text"
                        value={draft.brandName || ''}
                        onChange={(e) => setDraft((d) => ({ ...d, brandName: e.target.value }))}
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB]"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Strip Footer Text</span>
                      <input
                        type="text"
                        value={draft.brandFooter || ''}
                        onChange={(e) => setDraft((d) => ({ ...d, brandFooter: e.target.value }))}
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB]"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Newspaper Masthead</span>
                      <input
                        type="text"
                        value={draft.newspaperMasthead || ''}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, newspaperMasthead: e.target.value }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB]"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Newspaper Headline</span>
                      <input
                        type="text"
                        value={draft.newspaperHeadline || ''}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, newspaperHeadline: e.target.value }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB]"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Newspaper Subheadline / Note</span>
                      <input
                        type="text"
                        maxLength={140}
                        value={draft.newspaperSubheadline || ''}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, newspaperSubheadline: e.target.value }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB]"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Photo Strip Paper Theme</span>
                      <select
                        value={draft.stripTheme || 'cream'}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, stripTheme: e.target.value as StripTheme }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB]"
                      >
                        <option value="cream">Classic Cream</option>
                        <option value="obsidian">Midnight Obsidian</option>
                        <option value="blush">Soft Blush</option>
                        <option value="sage">Studio Sage</option>
                      </select>
                    </label>
                  </div>

                  {/* Camera & Timing */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Camera Poses (Strips)</span>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={draft.poseCount ?? 3}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, poseCount: Number(e.target.value) }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Countdown (sec)</span>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={draft.countdownSeconds ?? 3}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, countdownSeconds: Number(e.target.value) }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Idle Reset (sec)</span>
                      <input
                        type="number"
                        min={10}
                        max={120}
                        value={draft.idleSeconds ?? 22}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, idleSeconds: Number(e.target.value) }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Newspaper Size</span>
                      <select
                        value={draft.newspaperSize || '5x7'}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            newspaperSize: e.target.value === '6x8' ? '6x8' : '5x7',
                          }))
                        }
                        className="w-full h-12 px-3 rounded-xl bg-[#141311] border border-[#322E27]"
                      >
                        <option value="5x7">5×7 inch</option>
                        <option value="6x8">6×8 inch</option>
                      </select>
                    </label>
                  </div>

                  {/* Camera & Printer Switches */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="flex items-center justify-between p-4 rounded-2xl bg-[#221F1A] border border-[#302B24] cursor-pointer">
                      <span>Mirror Front Camera</span>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.mirrorPreview)}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, mirrorPreview: e.target.checked }))
                        }
                        className="w-5 h-5 accent-amber-400"
                      />
                    </label>

                    <label className="flex items-center justify-between p-4 rounded-2xl bg-[#221F1A] border border-[#302B24] cursor-pointer">
                      <span>Trigger System Print Dialog</span>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.autoPrintDialog)}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, autoPrintDialog: e.target.checked }))
                        }
                        className="w-5 h-5 accent-amber-400"
                      />
                    </label>

                    <label className="flex items-center justify-between p-4 rounded-2xl bg-[#221F1A] border border-[#302B24] cursor-pointer">
                      <span>Simulated Studio Camera</span>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.simulatedCamera)}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, simulatedCamera: e.target.checked }))
                        }
                        className="w-5 h-5 accent-amber-400"
                      />
                    </label>

                    <label className="flex items-center justify-between p-4 rounded-2xl bg-[#221F1A] border border-[#302B24] cursor-pointer">
                      <span>Sound Effects</span>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.soundEnabled)}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, soundEnabled: e.target.checked }))
                        }
                        className="w-5 h-5 accent-amber-400"
                      />
                    </label>

                    <label className="flex items-center justify-between p-4 rounded-2xl bg-[#221F1A] border border-[#302B24] cursor-pointer">
                      <span>Studio Screen Fill Light</span>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.studioFillLight)}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, studioFillLight: e.target.checked }))
                        }
                        className="w-5 h-5 accent-amber-400"
                      />
                    </label>

                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">Printer Profile</span>
                      <select
                        value={draft.printerProfile || 'canon_selphy_cp1500'}
                        onChange={(e) =>
                          setDraft((d) => ({
                            ...d,
                            printerProfile:
                              e.target.value === 'system_default'
                                ? 'system_default'
                                : 'canon_selphy_cp1500',
                          }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB]"
                      >
                        <option value="canon_selphy_cp1500">Canon SELPHY CP1500 (4×6 Postcard)</option>
                        <option value="system_default">System Default Printer</option>
                      </select>
                    </label>

                    <label className="block space-y-1.5">
                      <span className="text-sm text-[#B8B1A3]">
                        SELPHY CP1500 LAN IP (Optional)
                      </span>
                      <input
                        type="text"
                        placeholder="Blank = AirPrint / USB print dialog"
                        value={draft.selphyPrinterIp || ''}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, selphyPrinterIp: e.target.value }))
                        }
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27] text-[#F5F2EB] font-mono text-sm"
                      />
                    </label>

                    <label className="block space-y-1.5 sm:col-span-2">
                      <span className="text-sm text-[#B8B1A3]">Change Operator PIN (min 4 digits)</span>
                      <input
                        type="password"
                        placeholder="Leave blank to keep current"
                        value={newPin}
                        onChange={(e) => setNewPin(e.target.value)}
                        className="w-full h-12 px-4 rounded-xl bg-[#141311] border border-[#322E27]"
                      />
                    </label>
                  </div>

                  {/* Payment Gateway & Prices */}
                  <div className="space-y-4 p-5 rounded-2xl bg-[#221F1A] border border-[#302B24]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-base font-semibold">Payment Gateway & Pricing</div>
                      <span className="text-xs text-[#A89F91]">
                        {draft.privateMode
                          ? 'Bypassed while Private Free Mode is ON'
                          : 'Active for guest sessions'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block space-y-1.5">
                        <span className="text-xs text-[#A89F91]">Payment Gateway</span>
                        <select
                          value={draft.paymentGateway || 'mock'}
                          onChange={async (e) => {
                            const nextGw = e.target.value as KioskSettings['paymentGateway'];
                            setDraft((d) => ({ ...d, paymentGateway: nextGw }));
                            try {
                              const patch: Partial<KioskSettings> = { paymentGateway: nextGw };
                              if (nextGw === 'upi_direct' && draft.upiVpa?.trim()) {
                                patch.upiVpa = draft.upiVpa.trim();
                              }
                              const res = await fetch('/api/admin/config', {
                                method: 'PUT',
                                headers: {
                                  'Content-Type': 'application/json',
                                  'x-operator-pin': verifiedPin,
                                },
                                body: JSON.stringify({ settings: patch }),
                              });
                              if (res.ok) {
                                const updated = (await res.json()) as PublicKioskConfig;
                                onConfigUpdated(updated);
                                setDraft((d) => ({ ...d, paymentGateway: updated.paymentGateway }));
                                setSaveMessage({
                                  ok: true,
                                  text: `Payment gateway locked to ${
                                    nextGw === 'mock'
                                      ? 'Sandbox Test Mode'
                                      : nextGw === 'razorpay'
                                        ? 'Razorpay UPI QR'
                                        : 'Direct Merchant UPI VPA'
                                  } until you change it.`,
                                });
                              } else {
                                const err = (await res.json().catch(() => ({}))) as { error?: string };
                                setDraft((d) => ({ ...d, paymentGateway: config.paymentGateway }));
                                setSaveMessage({
                                  ok: false,
                                  text: err.error || 'Could not switch payment gateway',
                                });
                              }
                            } catch {
                              setSaveMessage({
                                ok: false,
                                text: 'Network error while saving payment gateway',
                              });
                            }
                          }}
                          className="w-full h-11 px-3 rounded-xl bg-[#141311] border border-[#322E27]"
                        >
                          <option value="mock">Sandbox Test Mode (Instant QR)</option>
                          <option value="upi_direct">Direct Merchant UPI VPA</option>
                          <option value="razorpay">
                            Razorpay UPI QR {config.razorpayConfigured ? '(Configured)' : '(Keys Missing)'}
                          </option>
                        </select>
                      </label>
                      {draft.paymentGateway === 'upi_direct' && (
                        <label className="block space-y-1.5">
                          <span className="text-xs text-[#A89F91]">Merchant UPI VPA</span>
                          <input
                            type="text"
                            placeholder="merchant@okicici"
                            value={draft.upiVpa || ''}
                            onChange={(e) => setDraft((d) => ({ ...d, upiVpa: e.target.value }))}
                            className="w-full h-11 px-3 rounded-xl bg-[#141311] border border-[#322E27]"
                          />
                        </label>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <label className="block space-y-1">
                        <span className="text-xs text-[#A89F91]">6 Photos (₹)</span>
                        <input
                          type="number"
                          min={0}
                          value={priceInputs.strip_6}
                          onChange={(e) =>
                            setPriceInputs((p) => ({ ...p, strip_6: e.target.value }))
                          }
                          className="w-full h-11 px-3 rounded-xl bg-[#141311] border border-[#322E27] tabular-nums"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs text-[#A89F91]">12 Photos (₹)</span>
                        <input
                          type="number"
                          min={0}
                          value={priceInputs.strip_12}
                          onChange={(e) =>
                            setPriceInputs((p) => ({ ...p, strip_12: e.target.value }))
                          }
                          className="w-full h-11 px-3 rounded-xl bg-[#141311] border border-[#322E27] tabular-nums"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs text-[#A89F91]">18 Photos (₹)</span>
                        <input
                          type="number"
                          min={0}
                          value={priceInputs.strip_18}
                          onChange={(e) =>
                            setPriceInputs((p) => ({ ...p, strip_18: e.target.value }))
                          }
                          className="w-full h-11 px-3 rounded-xl bg-[#141311] border border-[#322E27] tabular-nums"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs text-[#A89F91]">Newspaper (₹)</span>
                        <input
                          type="number"
                          min={0}
                          value={priceInputs.newspaper}
                          onChange={(e) =>
                            setPriceInputs((p) => ({ ...p, newspaper: e.target.value }))
                          }
                          className="w-full h-11 px-3 rounded-xl bg-[#141311] border border-[#322E27] tabular-nums"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#2E2A24]">
                      <span
                        className={`text-sm font-medium ${
                          saveMessage
                            ? saveMessage.ok
                              ? 'text-emerald-400'
                              : 'text-red-400'
                            : 'text-[#8E8679]'
                        }`}
                      >
                        {saveMessage?.text || 'Changes apply across all sessions once saved.'}
                      </span>
                      <button
                        type="button"
                        disabled={savingSettings}
                        onClick={handleSaveSettings}
                        className="h-11 px-5 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-[#141311] text-sm font-bold transition-colors"
                      >
                        {savingSettings ? 'Saving...' : 'Save Prices & Gateway'}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                    <span
                      className={`text-sm font-medium ${
                        saveMessage
                          ? saveMessage.ok
                            ? 'text-emerald-400'
                            : 'text-red-400'
                          : 'text-[#8E8679]'
                      }`}
                    >
                      {saveMessage?.text || ''}
                    </span>
                    <button
                      type="button"
                      disabled={savingSettings}
                      onClick={handleSaveSettings}
                      className="min-h-[54px] px-8 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-[#141311] text-lg font-bold transition-colors"
                    >
                      {savingSettings ? 'Saving...' : 'Save Settings'}
                    </button>
                  </div>
                </div>
              )}

              {tab === 'tablet' && (
                <div className="space-y-6">
                  {/* Media Roll Counter */}
                  <div className="p-6 rounded-2xl bg-[#221F1A] border border-[#302B24] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="text-lg font-semibold">Print Media Supply</div>
                      <div className="text-3xl font-mono font-bold tabular-nums mt-1">
                        {config.mediaRemaining} / {config.mediaCapacity} sheets left
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleResetMedia}
                      className="min-h-[54px] px-6 rounded-2xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-bold"
                    >
                      Reset Media Roll
                    </button>
                  </div>

                  {/* Wall-Mounted Tablet & Admin Kiosk Lock Controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {config.kioskLocked ? (
                      <div className="p-6 rounded-2xl bg-[#221F1A] border border-amber-400/40 flex flex-col justify-between gap-3">
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <div className="text-lg font-semibold">Fixed Kiosk Screen Lock</div>
                            <div className="text-sm text-[#A89F91]">
                              Screen is fixed to kiosk. Admin login is required to exit kiosk mode.
                            </div>
                          </div>
                          {!isFullscreen && (
                            <button
                              type="button"
                              onClick={onToggleFullscreen}
                              className="px-3 py-2 rounded-xl bg-amber-400 text-[#141311] text-xs font-bold whitespace-nowrap shrink-0"
                            >
                              Snap Fullscreen
                            </button>
                          )}
                        </div>
                        <div className="text-xs text-[#9D9587] leading-relaxed bg-[#161411] border border-[#2C2821] rounded-xl p-3 space-y-1.5">
                          <div>
                            <span className="text-[#EAE4D7] font-semibold">Admin Exit Only:</span> Sign into the Admin Portal (<span className="font-mono text-amber-400">/admin</span>) on your phone and tap <span className="text-[#EAE4D7] font-semibold">Exit Kiosk Screen Lock</span>.
                          </div>
                          <div>
                            <span className="text-[#EAE4D7] font-semibold">iPad / Android Tab:</span> Add to Home Screen + turn on Guided Access (iPad) or App Pinning (Android) to block Home/Esc keys.
                          </div>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (onEnterKiosk) {
                            onEnterKiosk();
                          } else {
                            onToggleFullscreen();
                          }
                        }}
                        className="p-6 rounded-2xl bg-[#221F1A] hover:bg-[#2C2822] border border-[#302B24] flex items-center justify-between text-left"
                      >
                        <div>
                          <div className="text-lg font-semibold">
                            Lock Screen in Kiosk Mode
                          </div>
                          <div className="text-sm text-[#A89F91]">
                            Fixes booth to full screen until Admin exits kiosk
                          </div>
                        </div>
                        {isFullscreen ? (
                          <Minimize2 className="w-6 h-6 text-amber-400" />
                        ) : (
                          <Maximize2 className="w-6 h-6 text-amber-400" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={onToggleWakeLock}
                      className="p-6 rounded-2xl bg-[#221F1A] hover:bg-[#2C2822] border border-[#302B24] flex items-center justify-between text-left"
                    >
                      <div>
                        <div className="text-lg font-semibold">Keep Screen Awake</div>
                        <div className="text-sm text-[#A89F91]">
                          {wakeLockActive
                            ? 'Wake lock active — tablet will stay lit'
                            : 'Tap to prevent tablet screen sleep'}
                        </div>
                      </div>
                      <span
                        className={`px-3 py-1 rounded-lg text-sm font-bold ${
                          wakeLockActive
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-[#2E2A23] text-[#B8B1A3]'
                        }`}
                      >
                        {wakeLockActive ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  </div>

                  {/* Connect Phone Remote Control QR */}
                  <div className="p-6 rounded-2xl bg-[#221F1A] border border-[#302B24] flex flex-col sm:flex-row items-center gap-5">
                    {phoneRemoteQr && (
                      <img
                        src={phoneRemoteQr}
                        alt="Remote Portal QR Code"
                        className="w-36 h-36 rounded-xl bg-white p-2 shrink-0"
                      />
                    )}
                    <div className="flex-1 space-y-2 text-center sm:text-left min-w-0">
                      <div className="flex items-center justify-center sm:justify-start gap-2 text-lg font-semibold">
                        <Smartphone className="w-5 h-5 text-amber-400" />
                        <span>Open Remote Portal on Phone</span>
                      </div>
                      <p className="text-sm text-[#A89F91] leading-relaxed">
                        Scan with your phone camera to control live camera, payments, pause/resume, and booth ON/OFF remotely.
                      </p>
                      <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                        <span className="font-mono text-xs text-[#D7D0C3] break-all">
                          {remoteAdminUrl}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(remoteAdminUrl);
                            setCopiedRemoteUrl(true);
                            setTimeout(() => setCopiedRemoteUrl(false), 2000);
                          }}
                          className="min-h-[36px] px-3 rounded-lg bg-[#2E2A23] hover:bg-[#3A352C] text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          {copiedRemoteUrl ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>{copiedRemoteUrl ? 'Copied' : 'Copy Link'}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {onLockBooth && (
                    <div className="p-6 rounded-2xl bg-[#221F1A] border border-red-900/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div>
                        <div className="text-lg font-semibold text-[#F5F2EB]">
                          Switch Off / Lock Private Booth
                        </div>
                        <div className="text-sm text-[#A89F91]">
                          Locks this booth immediately and requires your passcode again before starting.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={onLockBooth}
                        className="min-h-[52px] px-6 rounded-xl bg-red-900/80 hover:bg-red-800 text-red-100 font-bold flex items-center gap-2 whitespace-nowrap shrink-0"
                      >
                        <Power className="w-5 h-5" />
                        <span>Switch Off Booth</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

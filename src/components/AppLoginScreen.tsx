import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Eye, EyeOff, Lock, QrCode, ShieldCheck, X } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';

interface AppLoginScreenProps {
  brandName: string;
  needsSetup: boolean;
  envManaged: boolean;
  onAuthenticated: () => void;
  onOpenRemoteAdmin: () => void;
}

export function AppLoginScreen({
  brandName,
  needsSetup,
  envManaged,
  onAuthenticated,
  onOpenRemoteAdmin,
}: AppLoginScreenProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPhoneQr, setShowPhoneQr] = useState(false);
  const [phoneQrDataUrl, setPhoneQrDataUrl] = useState('');

  const remoteAdminUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/admin` : '/admin';

  useEffect(() => {
    let active = true;
    const claimRemoteUnlock = async () => {
      try {
        const res = await fetch('/api/app/claim-remote-unlock', {
          method: 'POST',
          headers: { 'X-Requested-With': 'ClickMadi' },
        });
        if (res.ok && active) {
          onAuthenticated();
        }
      } catch {
        // ignore transient unlock check error
      }
    };

    const es = new EventSource('/api/app/lock-events');
    es.addEventListener('unlock', () => {
      if (active) void claimRemoteUnlock();
    });

    const poll = setInterval(async () => {
      try {
        const res = await fetch('/api/app/auth-status');
        if (!res.ok) return;
        const data = (await res.json()) as {
          authenticated?: boolean;
          remoteUnlockReady?: boolean;
        };
        if (data.authenticated && active) {
          onAuthenticated();
        } else if (data.remoteUnlockReady && active) {
          void claimRemoteUnlock();
        }
      } catch {
        // ignore poll error
      }
    }, 3500);

    return () => {
      active = false;
      es.close();
      clearInterval(poll);
    };
  }, [onAuthenticated]);

  useEffect(() => {
    if (!showPhoneQr || phoneQrDataUrl) return;
    void QRCode.toDataURL(remoteAdminUrl, { margin: 1, width: 260 })
      .then((url) => setPhoneQrDataUrl(url))
      .catch(() => {});
  }, [phoneQrDataUrl, remoteAdminUrl, showPhoneQr]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    const trimmed = passcode.trim();
    if (needsSetup) {
      if (trimmed.length < 4) {
        setError('Passcode must be at least 4 characters.');
        return;
      }
      if (trimmed !== confirmPasscode.trim()) {
        setError('Passcodes do not match.');
        return;
      }
    } else if (!trimmed) {
      setError('Enter your booth passcode to start.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = needsSetup ? '/api/app/bootstrap' : '/api/app/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ClickMadi',
        },
        body: JSON.stringify({ passcode: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || 'Incorrect passcode. Please try again.');
        return;
      }
      setPasscode('');
      setConfirmPasscode('');
      try {
        if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
        }
        const navAny = navigator as unknown as {
          keyboard?: { lock?: (keys?: string[]) => Promise<void> };
        };
        await navAny.keyboard?.lock?.(['Escape', 'F11']).catch(() => {});
      } catch {
        // ignore if unsupported
      }
      onAuthenticated();
    } catch {
      setError('Unable to connect to booth server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] w-screen studio-canvas text-[#F5F2EB] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#191714]/95 border border-[#322E27] rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-amber-400 text-sm font-semibold">
            <ShieldCheck className="w-5 h-5" />
            <span>Private Application · Authorized Access</span>
          </div>
          <h1 className="font-display text-3xl font-bold tracking-tight">
            {needsSetup ? `Set Up ${brandName}` : `Unlock ${brandName}`}
          </h1>
          <p className="text-sm text-[#B8B1A3] leading-relaxed">
            {needsSetup
              ? 'This is a private, unlisted photo booth app. Create an operator passcode to lock all sessions, gallery links, and settings.'
              : 'Private booth session required. Enter your passcode or tap Turn Booth ON from your phone admin portal.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-sm text-[#B8B1A3]">
              {envManaged ? 'Operator Passcode (Env Managed)' : 'Booth Passcode'}
            </span>
            <div className="relative">
              <input
                type={showPasscode ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => {
                  setError('');
                  setPasscode(e.target.value);
                }}
                placeholder="Enter passcode"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                className="w-full h-12 pl-4 pr-12 rounded-xl bg-[#12110F] border border-[#342F27] focus:border-amber-400 focus:outline-none text-[#F5F2EB] text-base"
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

          {needsSetup && (
            <label className="block space-y-1.5">
              <span className="text-sm text-[#B8B1A3]">Confirm Passcode</span>
              <input
                type={showPasscode ? 'text' : 'password'}
                value={confirmPasscode}
                onChange={(e) => {
                  setError('');
                  setConfirmPasscode(e.target.value);
                }}
                placeholder="Re-enter passcode"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="w-full h-12 px-4 rounded-xl bg-[#12110F] border border-[#342F27] focus:border-amber-400 focus:outline-none text-[#F5F2EB] text-base"
              />
            </label>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-950/60 border border-red-800/80 text-sm text-red-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[52px] rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-[#141311] font-bold text-base flex items-center justify-center gap-2 transition-colors"
          >
            <Lock className="w-4 h-4" />
            <span>
              {submitting
                ? 'Unlocking...'
                : needsSetup
                  ? 'Save Passcode & Start Booth'
                  : 'Unlock & Start Booth'}
            </span>
          </button>
        </form>

        {showPhoneQr && (
          <div className="p-4 rounded-xl bg-[#141311] border border-[#322E27] space-y-3 text-center">
            <div className="flex items-center justify-between text-xs text-[#A89F91]">
              <span>Scan with Phone Camera</span>
              <button
                type="button"
                onClick={() => setShowPhoneQr(false)}
                className="min-h-[36px] min-w-[36px] rounded-lg bg-[#26231E] flex items-center justify-center text-[#F5F2EB]"
                aria-label="Close QR"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {phoneQrDataUrl && (
              <img
                src={phoneQrDataUrl}
                alt="Phone Remote Portal QR"
                className="w-44 h-44 mx-auto rounded-lg bg-white p-2"
              />
            )}
            <div className="font-mono text-[11px] text-[#B8B1A3] break-all">{remoteAdminUrl}</div>
          </div>
        )}

        <div className="pt-3 border-t border-[#2E2A24] flex flex-wrap items-center justify-between gap-2 text-sm">
          <button
            type="button"
            onClick={() => setShowPhoneQr((v) => !v)}
            className="min-h-[40px] text-[#A89F91] hover:text-[#F5F2EB] flex items-center gap-1.5"
          >
            <QrCode className="w-4 h-4 text-amber-400" />
            <span>Phone QR</span>
          </button>
          <PWAInstallButton compact showGuideWhenUnavailable />
          <button
            type="button"
            onClick={onOpenRemoteAdmin}
            className="min-h-[40px] text-amber-400 hover:text-amber-300 font-semibold whitespace-nowrap"
          >
            Open Remote Portal
          </button>
        </div>
      </div>
    </div>
  );
}

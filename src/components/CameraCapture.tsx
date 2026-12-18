import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, Sun, SwitchCamera, Zap } from 'lucide-react';
import type { PhotoStyle } from '../lib/kioskTypes';
import { playCountdownTick, playShutterSound, speakPrompt, stopSpeaking } from '../lib/sound';

interface CameraCaptureProps {
  poseCount: number;
  countdownSeconds: number;
  mirrorPreview: boolean;
  cameraFacing: 'user' | 'environment';
  simulatedCamera: boolean;
  soundEnabled: boolean;
  voicePromptsEnabled?: boolean;
  photoStyle?: PhotoStyle;
  studioFillLight?: boolean;
  isRetake: boolean;
  snapTriggerSeq?: number;
  onLiveFrame?: (jpegDataUrl: string, cameraStatus: 'live' | 'simulated' | 'error') => void;
  onVideoSourceChange?: (source: {
    element: HTMLVideoElement | HTMLCanvasElement | null;
    status: 'live' | 'simulated' | 'error' | 'idle';
    facing: 'user' | 'environment';
    mirror: boolean;
  }) => void;
  onPoseProgress?: (poseIndex: number) => void;
  onComplete: (poses: string[]) => void;
  onCancel: () => void;
}

interface VideoDeviceItem {
  deviceId: string;
  label: string;
}

function describeCameraError(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  const detail = err instanceof Error && err.message && err.message !== 'Cancelled' ? err.message : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was blocked. Allow camera access in your browser address bar, then tap Retry Camera.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was detected on this device. Connect a camera or tap Use Test Camera Instead.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently busy in another tab or app. Close the other camera app and tap Retry Camera.';
  }
  if (name === 'OverconstrainedError') {
    return 'Selected camera could not start with the requested resolution. Tap Switch Camera or Retry Camera.';
  }
  if (name === 'SecurityError') {
    return 'Camera access is blocked by browser security settings (requires HTTPS or localhost).';
  }
  const suffix = name || detail ? ` (${[name, detail].filter(Boolean).join(': ')})` : '';
  return `Could not start the camera${suffix}. Check browser camera permissions or tap Retry Camera.`;
}

export function CameraCapture({
  poseCount,
  countdownSeconds,
  mirrorPreview,
  cameraFacing,
  simulatedCamera,
  soundEnabled,
  voicePromptsEnabled = true,
  photoStyle = 'colour',
  studioFillLight = false,
  isRetake,
  snapTriggerSeq = 0,
  onLiveFrame,
  onVideoSourceChange,
  onPoseProgress,
  onComplete,
  onCancel,
}: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const simCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const attemptIdRef = useRef(0);
  const onCompleteRef = useRef(onComplete);
  const onLiveFrameRef = useRef(onLiveFrame);
  const onVideoSourceChangeRef = useRef(onVideoSourceChange);
  const onPoseProgressRef = useRef(onPoseProgress);
  const snapNowResolverRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    onLiveFrameRef.current = onLiveFrame;
  }, [onLiveFrame]);

  useEffect(() => {
    onVideoSourceChangeRef.current = onVideoSourceChange;
  }, [onVideoSourceChange]);

  useEffect(() => {
    onPoseProgressRef.current = onPoseProgress;
  }, [onPoseProgress]);

  const [activeFacing, setActiveFacing] = useState<'user' | 'environment'>(cameraFacing);
  const [devices, setDevices] = useState<VideoDeviceItem[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [localSimMode, setLocalSimMode] = useState<boolean>(simulatedCamera);

  const [initializing, setInitializing] = useState(true);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [poses, setPoses] = useState<string[]>([]);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flashActive, setFlashActive] = useState(false);
  const [started, setStarted] = useState(false);
  const [fillLightOn, setFillLightOn] = useState(studioFillLight);

  useEffect(() => {
    setActiveFacing(cameraFacing);
  }, [cameraFacing]);

  useEffect(() => {
    setLocalSimMode(simulatedCamera);
  }, [simulatedCamera]);

  useEffect(() => {
    setFillLightOn(studioFillLight);
  }, [studioFillLight]);

  const stopMedia = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore track stop error
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // ignore
      }
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }));
      if (mountedRef.current) {
        setDevices(cams);
      }
    } catch {
      // ignore enumeration errors
    }
  }, []);

  const acquireStreamWithFallbacks = useCallback(
    async (attemptId: number): Promise<MediaStream> => {
      const candidates: MediaTrackConstraints[] = [];
      if (selectedDeviceId) {
        candidates.push({
          deviceId: { exact: selectedDeviceId },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        });
        candidates.push({ deviceId: { exact: selectedDeviceId } });
      }
      candidates.push({
        facingMode: { ideal: activeFacing },
        width: { ideal: 1280 },
        height: { ideal: 960 },
      });
      candidates.push({ facingMode: activeFacing });

      let lastErr: unknown = null;
      for (const videoConstraint of candidates) {
        if (!mountedRef.current || attemptIdRef.current !== attemptId) {
          throw new Error('Cancelled');
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraint,
            audio: false,
          });
          if (!mountedRef.current || attemptIdRef.current !== attemptId) {
            stream.getTracks().forEach((t) => t.stop());
            throw new Error('Cancelled');
          }
          return stream;
        } catch (err) {
          lastErr = err;
          const errName = err instanceof DOMException || err instanceof Error ? err.name : '';
          if (
            errName === 'NotAllowedError' ||
            errName === 'PermissionDeniedError' ||
            errName === 'NotReadableError' ||
            errName === 'TrackStartError' ||
            errName === 'SecurityError'
          ) {
            throw err;
          }
        }
      }

      // Final bare fallback
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      if (!mountedRef.current || attemptIdRef.current !== attemptId) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('Cancelled');
      }
      return stream;
    },
    [activeFacing, selectedDeviceId]
  );

  const initCamera = useCallback(
    async (overrideSim?: boolean) => {
      const attemptId = ++attemptIdRef.current;
      stopMedia();
      setInitializing(true);
      setCameraError(null);
      setCameraReady(false);
      setStarted(false);
      setPoses([]);
      setCountdown(null);

      const shouldUseSim = overrideSim !== undefined ? overrideSim : localSimMode;

      if (shouldUseSim) {
        setInitializing(false);
        setCameraReady(true);
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setInitializing(false);
        setCameraError(
          'Live camera API requires HTTPS or localhost. Tap Use Test Camera Instead to continue with the studio test feed.'
        );
        onLiveFrameRef.current?.('', 'error');
        return;
      }

      // Brief settle window so rapid remounts (e.g., standby monitor handoff or Retake) release the camera track cleanly
      await new Promise((r) => setTimeout(r, 260));
      if (!mountedRef.current || attemptIdRef.current !== attemptId) return;

      let lastErr: unknown = null;
      for (let retry = 0; retry < 5; retry++) {
        try {
          const stream = await acquireStreamWithFallbacks(attemptId);
          streamRef.current = stream;

          const video = videoRef.current;
          if (video) {
            video.muted = true;
            video.autoplay = true;
            video.playsInline = true;
            video.setAttribute('playsinline', '');
            video.setAttribute('autoplay', '');
            video.srcObject = stream;
            void video.play().catch(() => {});

            await new Promise<void>((resolve) => {
              let settled = false;
              const done = () => {
                if (settled) return;
                settled = true;
                video.removeEventListener('loadedmetadata', onMeta);
                video.removeEventListener('loadeddata', onMeta);
                clearInterval(dimPoller);
                clearTimeout(timeout);
                resolve();
              };
              const onMeta = () => {
                if (video.videoWidth > 0) done();
              };
              const dimPoller = setInterval(() => {
                if (video.videoWidth > 0 && video.readyState >= 1) done();
              }, 80);
              const timeout = setTimeout(done, 4500);
              if (video.readyState >= 1 && video.videoWidth > 0) {
                done();
              } else {
                video.addEventListener('loadedmetadata', onMeta);
                video.addEventListener('loadeddata', onMeta);
              }
            });
            await video.play().catch(() => {});
          }

          if (!mountedRef.current || attemptIdRef.current !== attemptId) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }

          void refreshDevices();
          setInitializing(false);
          setCameraReady(true);
          return;
        } catch (err) {
          if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
          lastErr = err;
          console.warn('[CameraCapture] init attempt failed:', err);
          const errName = err instanceof DOMException || err instanceof Error ? err.name : '';
          if (
            errName === 'NotReadableError' ||
            errName === 'TrackStartError' ||
            errName === 'AbortError'
          ) {
            await new Promise((r) => setTimeout(r, 550));
            continue;
          }
          break;
        }
      }

      if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
      setInitializing(false);
      setCameraReady(false);
      setCameraError(describeCameraError(lastErr));
      onLiveFrameRef.current?.('', 'error');
    },
    [acquireStreamWithFallbacks, localSimMode, refreshDevices, stopMedia]
  );

  useEffect(() => {
    mountedRef.current = true;
    void initCamera();
    return () => {
      mountedRef.current = false;
      attemptIdRef.current += 1;
      stopMedia();
    };
  }, [initCamera, stopMedia]);

  // Simulated studio canvas animation loop
  useEffect(() => {
    if (!localSimMode) return;
    const canvas = simCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let frame = 0;
    const render = () => {
      frame += 1;
      const w = canvas.width;
      const h = canvas.height;

      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#2A2520');
      grad.addColorStop(0.5, '#1D1B18');
      grad.addColorStop(1, '#12110F');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const pulse = Math.sin(frame * 0.03) * 24;
      const rad = ctx.createRadialGradient(
        w * 0.5 + pulse,
        h * 0.42,
        20,
        w * 0.5,
        h * 0.45,
        w * 0.45
      );
      rad.addColorStop(0, 'rgba(245, 158, 11, 0.22)');
      rad.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(245, 242, 235, 0.22)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(w / 2, h * 0.37, 92, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(w / 2, h * 0.85, 210, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();

      ctx.fillStyle = 'rgba(245, 242, 235, 0.65)';
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('STUDIO TEST CAMERA', w / 2, h - 72);
      ctx.font = '500 16px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(245, 242, 235, 0.42)';
      ctx.fillText(new Date().toLocaleTimeString(), w / 2, h - 42);

      rafRef.current = requestAnimationFrame(render);
    };

    render();
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [localSimMode]);

  const grabFrameDataUrl = useCallback(
    (poseIndex: number): string => {
      const out = document.createElement('canvas');
      out.width = 1280;
      out.height = 960;
      const ctx = out.getContext('2d')!;

      if (!localSimMode && videoRef.current && videoRef.current.videoWidth > 0) {
        const video = videoRef.current;
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const targetRatio = out.width / out.height;
        const videoRatio = vw / vh;

        let sx = 0;
        let sy = 0;
        let sw = vw;
        let sh = vh;
        if (videoRatio > targetRatio) {
          sw = vh * targetRatio;
          sx = (vw - sw) / 2;
        } else {
          sh = vw / targetRatio;
          sy = (vh - sh) / 2;
        }

        ctx.save();
        if (mirrorPreview && activeFacing === 'user') {
          ctx.translate(out.width, 0);
          ctx.scale(-1, 1);
        }
        ctx.drawImage(video, sx, sy, sw, sh, 0, 0, out.width, out.height);
        ctx.restore();
        return out.toDataURL('image/png');
      }

      const hueShift = (poseIndex * 28) % 360;
      const grad = ctx.createLinearGradient(0, 0, out.width, out.height);
      grad.addColorStop(0, `hsl(${(28 + hueShift) % 360}, 28%, 24%)`);
      grad.addColorStop(1, '#161412');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, out.width, out.height);

      ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
      ctx.beginPath();
      ctx.arc(out.width / 2, out.height * 0.42, 220, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#F5F2EB';
      ctx.font = '700 68px "Fraunces", Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText(`Pose ${poseIndex + 1}`, out.width / 2, out.height * 0.46);

      ctx.fillStyle = 'rgba(245, 242, 235, 0.65)';
      ctx.font = '500 28px "JetBrains Mono", monospace';
      ctx.fillText(new Date().toLocaleTimeString(), out.width / 2, out.height * 0.56);

      return out.toDataURL('image/png');
    },
    [activeFacing, localSimMode, mirrorPreview]
  );

  // Auto-start capture 700ms after camera becomes ready
  useEffect(() => {
    if (!cameraReady || started) return;
    const timer = setTimeout(() => setStarted(true), 700);
    return () => clearTimeout(timer);
  }, [cameraReady, started]);

  // Remote snap trigger from Admin Portal
  useEffect(() => {
    if (snapTriggerSeq > 0 && snapNowResolverRef.current) {
      snapNowResolverRef.current();
    }
  }, [snapTriggerSeq]);

  // Sequential pose capture loop
  useEffect(() => {
    if (!cameraReady || !started) return;

    let cancelled = false;
    const captured: string[] = [];

    const waitInterruptible = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          snapNowResolverRef.current = null;
          resolve();
        }, ms);
        snapNowResolverRef.current = () => {
          clearTimeout(timer);
          snapNowResolverRef.current = null;
          resolve();
        };
      });

    const voiceOn = soundEnabled && voicePromptsEnabled;

    const runSequence = async () => {
      for (let i = 0; i < poseCount; i++) {
        if (cancelled) return;
        if (i === 0) {
          speakPrompt('Get ready!', voiceOn);
          await waitInterruptible(450);
          if (cancelled) return;
        }

        let skipped = false;
        for (let sec = countdownSeconds; sec >= 1; sec--) {
          if (cancelled || skipped) break;
          setCountdown(sec);
          playCountdownTick(soundEnabled, sec === 1);
          if (sec <= 3) {
            speakPrompt(sec === 1 ? 'One, smile!' : String(sec), voiceOn);
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 920);
            snapNowResolverRef.current = () => {
              clearTimeout(timer);
              skipped = true;
              resolve();
            };
          });
          snapNowResolverRef.current = null;
        }

        if (cancelled) return;
        setCountdown(null);
        setFlashActive(true);
        playShutterSound(soundEnabled);

        const frameUrl = grabFrameDataUrl(i);
        captured.push(frameUrl);
        setPoses([...captured]);
        onPoseProgressRef.current?.(captured.length);

        await new Promise((r) => setTimeout(r, 320));
        setFlashActive(false);

        if (i < poseCount - 1) {
          await waitInterruptible(700);
        }
      }

      if (!cancelled) {
        await new Promise((r) => setTimeout(r, 300));
        onCompleteRef.current(captured);
      }
    };

    runSequence();
    return () => {
      cancelled = true;
      snapNowResolverRef.current = null;
      stopSpeaking();
    };
  }, [cameraReady, started, poseCount, countdownSeconds, soundEnabled, voicePromptsEnabled, grabFrameDataUrl]);

  // Share live <video> / <canvas> source directly with WebSocket LiveVideoPublisher for smooth real-time video
  useEffect(() => {
    if (!cameraReady) {
      onVideoSourceChangeRef.current?.({
        element: null,
        status: cameraError ? 'error' : 'idle',
        facing: activeFacing,
        mirror: mirrorPreview,
      });
      return;
    }
    const element = localSimMode ? simCanvasRef.current : videoRef.current;
    onVideoSourceChangeRef.current?.({
      element,
      status: localSimMode ? 'simulated' : 'live',
      facing: activeFacing,
      mirror: mirrorPreview,
    });
    return () => {
      onVideoSourceChangeRef.current?.({
        element: null,
        status: 'idle',
        facing: activeFacing,
        mirror: mirrorPreview,
      });
    };
  }, [activeFacing, cameraError, cameraReady, localSimMode, mirrorPreview]);

  // Lightweight fallback HTTP status/thumbnail report (every 5s so it never competes with live WebSocket video)
  useEffect(() => {
    if (!cameraReady) return;

    const pushStatusFrame = () => {
      if (!onLiveFrameRef.current) return;
      onLiveFrameRef.current('', localSimMode ? 'simulated' : 'live');
    };

    const initialTimer = setTimeout(pushStatusFrame, 200);
    const interval = setInterval(pushStatusFrame, 5000);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [activeFacing, cameraReady, localSimMode, mirrorPreview]);

  const handleSnapNow = () => {
    if (snapNowResolverRef.current) {
      snapNowResolverRef.current();
    }
  };

  const handleSwitchCamera = () => {
    setLocalSimMode(false);
    if (devices.length > 1) {
      const currentIdx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
      const nextDevice = devices[(currentIdx + 1) % devices.length];
      setSelectedDeviceId(nextDevice.deviceId);
    } else {
      setSelectedDeviceId('');
      setActiveFacing((f) => (f === 'user' ? 'environment' : 'user'));
    }
  };

  const showMirror = !localSimMode && mirrorPreview && activeFacing === 'user';
  const styleFilterClass =
    photoStyle === 'bw'
      ? 'grayscale contrast-125'
      : photoStyle === 'sepia'
        ? 'sepia contrast-110 brightness-95'
        : '';

  return (
    <div className="flex flex-col h-full min-h-0 w-full bg-[#141311] text-[#F5F2EB] p-4 sm:p-6 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-4">
          <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
            {isRetake ? 'Retake Session (Final)' : 'Look at the Camera'}
          </h2>
          <span className="text-lg text-[#B8B1A3] tabular-nums">
            Pose {Math.min(poses.length + 1, poseCount)} of {poseCount}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {started && countdown !== null && (
            <button
              type="button"
              onClick={handleSnapNow}
              className="min-h-[52px] px-5 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-base font-bold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Zap className="w-5 h-5" />
              <span>Snap Now</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setFillLightOn((v) => !v)}
            className={`min-h-[52px] px-4 rounded-xl text-base font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
              fillLightOn
                ? 'bg-[#FFF5DF] text-[#141311] font-bold'
                : 'bg-[#26231E] hover:bg-[#312D26] text-[#F5F2EB]'
            }`}
            title="Brighten screen border for dark rooms"
          >
            <Sun className="w-5 h-5" />
            <span>{fillLightOn ? 'Fill Light: ON' : 'Fill Light'}</span>
          </button>

          {!localSimMode && (
            <button
              type="button"
              onClick={handleSwitchCamera}
              className="min-h-[52px] px-4 rounded-xl bg-[#26231E] hover:bg-[#312D26] text-[#F5F2EB] text-base font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
              title="Switch camera lens"
            >
              <SwitchCamera className="w-5 h-5" />
              <span>Switch Camera</span>
            </button>
          )}

          {localSimMode && !simulatedCamera && (
            <button
              type="button"
              onClick={() => {
                setLocalSimMode(false);
                void initCamera(false);
              }}
              className="min-h-[52px] px-4 rounded-xl bg-[#26231E] hover:bg-[#312D26] text-[#F5F2EB] text-base font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Camera className="w-5 h-5" />
              <span>Use Real Camera</span>
            </button>
          )}

          <button
            type="button"
            onClick={onCancel}
            className="min-h-[52px] px-5 rounded-xl border border-[#363129] hover:bg-[#24211C] text-[#D7D0C3] text-base font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
        </div>
      </div>

      {/* Main Live Viewfinder */}
      <div
        className={`relative flex-1 min-h-[240px] rounded-2xl overflow-hidden bg-[#0B0A09] flex items-center justify-center transition-all ${
          fillLightOn
            ? 'border-[16px] border-[#FFF7E6] shadow-[inset_0_0_84px_rgba(255,244,214,0.4)]'
            : 'border border-[#2D2922]'
        }`}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover ${localSimMode || cameraError ? 'hidden' : ''} ${
            showMirror ? '-scale-x-100' : ''
          } ${styleFilterClass}`}
        />
        {localSimMode && (
          <canvas
            ref={simCanvasRef}
            width={1280}
            height={720}
            className={`w-full h-full object-cover ${styleFilterClass}`}
          />
        )}

        {/* Optical Viewfinder Corner Reticles */}
        <div className="pointer-events-none absolute inset-6">
          <div className="absolute top-0 left-0 w-7 h-7 border-t-2 border-l-2 border-amber-400/65" />
          <div className="absolute top-0 right-0 w-7 h-7 border-t-2 border-r-2 border-amber-400/65" />
          <div className="absolute bottom-0 left-0 w-7 h-7 border-b-2 border-l-2 border-amber-400/65" />
          <div className="absolute bottom-0 right-0 w-7 h-7 border-b-2 border-r-2 border-amber-400/65" />
          <div className="absolute inset-0 border border-white/10 rounded-lg" />
        </div>

        {initializing && !cameraError && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#0B0A09]/85">
            <div className="flex items-center gap-3 px-6 py-4 rounded-xl bg-[#181613] border border-[#342F27]">
              <RefreshCw className="w-5 h-5 text-amber-400 animate-spin" />
              <span className="text-lg font-medium">Starting camera...</span>
            </div>
          </div>
        )}

        {cameraError && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#0B0A09]/95 p-6">
            <div className="max-w-lg w-full bg-[#1C1A17] border border-[#363129] rounded-2xl p-6 space-y-5 text-center">
              <div className="space-y-2">
                <div className="text-xl font-bold text-amber-300">Camera Attention Needed</div>
                <p className="text-base text-[#C8C0B2] leading-relaxed">{cameraError}</p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => void initCamera(false)}
                  className="min-h-[52px] px-6 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] font-bold text-base flex items-center gap-2 whitespace-nowrap"
                >
                  <RefreshCw className="w-5 h-5" />
                  <span>Retry Camera</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLocalSimMode(true);
                    void initCamera(true);
                  }}
                  className="min-h-[52px] px-5 rounded-xl bg-[#26231E] hover:bg-[#322E27] border border-[#3A342B] text-[#F5F2EB] font-semibold text-base whitespace-nowrap"
                >
                  Use Test Camera Instead
                </button>
              </div>
            </div>
          </div>
        )}

        {countdown !== null && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20">
            <div
              key={countdown}
              className="relative w-40 h-40 sm:w-48 sm:h-48 flex items-center justify-center animate-countdown-pop"
            >
              <svg className="absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 120 120">
                <circle
                  cx="60"
                  cy="60"
                  r="52"
                  fill="rgba(16, 15, 13, 0.78)"
                  stroke="rgba(255, 255, 255, 0.14)"
                  strokeWidth="4"
                />
                <circle
                  cx="60"
                  cy="60"
                  r="52"
                  fill="none"
                  stroke="#FBBF24"
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeDasharray={326.7}
                  strokeDashoffset={
                    326.7 * (1 - Math.max(0.08, countdown / Math.max(1, countdownSeconds)))
                  }
                />
              </svg>
              <span className="relative font-display text-7xl sm:text-8xl font-extrabold text-amber-400 tabular-nums">
                {countdown}
              </span>
            </div>
          </div>
        )}

        {!started && cameraReady && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30">
            <div className="flex items-center gap-3 px-8 py-5 rounded-2xl bg-[#141311]/90 border border-[#363129] shadow-2xl">
              <Camera className="w-7 h-7 text-amber-400" />
              <span className="text-2xl font-semibold">Get Ready...</span>
            </div>
          </div>
        )}

        {flashActive && (
          <div className="pointer-events-none absolute inset-0 bg-white animate-shutter-flash" />
        )}
      </div>

      {/* Thumbnail strip */}
      <div
        className={`grid gap-2 sm:gap-3 h-20 sm:h-24 shrink-0 ${
          poseCount === 1
            ? 'grid-cols-1 max-w-[160px] w-full mx-auto'
            : poseCount === 2
              ? 'grid-cols-2 max-w-md w-full mx-auto'
              : poseCount === 3
                ? 'grid-cols-3'
                : poseCount === 4
                  ? 'grid-cols-4'
                  : poseCount === 5
                    ? 'grid-cols-5'
                    : 'grid-cols-6'
        }`}
      >
        {Array.from({ length: poseCount }).map((_, idx) => {
          const shot = poses[idx];
          const isCurrent = idx === poses.length && started;
          return (
            <div
              key={idx}
              className={`relative rounded-xl overflow-hidden border flex items-center justify-center transition-colors ${
                shot
                  ? 'border-amber-400 bg-[#1E1C19]'
                  : isCurrent
                    ? 'border-amber-400/60 bg-[#23201B]'
                    : 'border-[#2B2721] bg-[#181614]'
              }`}
            >
              {shot ? (
                <img
                  src={shot}
                  alt={`Captured pose ${idx + 1}`}
                  className={`w-full h-full object-cover ${styleFilterClass}`}
                />
              ) : (
                <span className="font-mono text-lg text-[#7D7568] tabular-nums">
                  {idx + 1}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

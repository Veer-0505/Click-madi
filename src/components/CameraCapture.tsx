import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, Sun, SwitchCamera, Zap } from 'lucide-react';
import type { PhotoFilterPreset, PhotoStyle } from '../lib/kioskTypes';
import { playCountdownTick, playShutterSound, speakPrompt, stopSpeaking } from '../lib/sound';

const CAPTURE_FILTER_OPTIONS: {
  id: PhotoFilterPreset;
  label: string;
  swatchClass: string;
  videoClass: string;
}[] = [
  {
    id: 'original',
    label: 'Natural',
    swatchClass: 'from-amber-200 via-stone-300 to-stone-500',
    videoClass: '',
  },
  {
    id: 'bw',
    label: 'Classic B&W',
    swatchClass: 'from-white via-neutral-400 to-neutral-900',
    videoClass: 'grayscale contrast-125',
  },
  {
    id: 'noir',
    label: 'High-Contrast B&W',
    swatchClass: 'from-neutral-200 via-neutral-700 to-black',
    videoClass: 'grayscale contrast-[1.6] brightness-95',
  },
  {
    id: 'sepia',
    label: 'Vintage Sepia',
    swatchClass: 'from-amber-100 via-amber-700 to-stone-900',
    videoClass: 'sepia contrast-115 brightness-95 saturate-110',
  },
];

interface CameraCaptureProps {
  poseCount: number;
  countdownSeconds: number;
  mirrorPreview: boolean;
  cameraFacing: 'user' | 'environment';
  simulatedCamera: boolean;
  soundEnabled: boolean;
  voicePromptsEnabled?: boolean;
  photoStyle?: PhotoStyle;
  selectedFilter?: PhotoFilterPreset;
  onSelectFilter?: (filter: PhotoFilterPreset) => void;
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

function isWindowsPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent || '');
}

function isLikelySecondaryVirtualOrIrCamera(label: string): boolean {
  return /\b(ir|infrared|windows hello|virtual|obs|snap|manycam|splitcam|droidcam|epoccam|phone link|link to windows|iriun|camo|ndi|eos webcam|realsense|depth)\b/i.test(
    label
  );
}

function scoreCameraLabel(label: string): number {
  const lower = (label || '').toLowerCase();
  if (!lower) return 0;
  if (isLikelySecondaryVirtualOrIrCamera(lower)) return -100;
  if (
    /\b(integrated|webcam|uvc|usb|hd|fhd|logitech|brio|c920|c922|c270|lifecam|truevision|chicony|bison|realtek|azurewave|sunplus|microsoft camera)\b/i.test(
      lower
    )
  ) {
    return 50;
  }
  return 10;
}

function describeCameraError(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  const detail = err instanceof Error && err.message && err.message !== 'Cancelled' ? err.message : '';
  const win = isWindowsPlatform();
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return win
      ? 'Camera permission is blocked. Open Windows Settings → Privacy & security → Camera and turn ON "Camera access" and "Let desktop apps access your camera", then tap Retry Camera.'
      : 'Camera permission was blocked. Allow camera access in your browser settings, then tap Retry Camera.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was detected on this device. Connect a USB webcam or tap Use Test Camera Instead.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently busy in another app or tab (Windows Camera, Zoom, Teams, or another browser window). Close the other app, or pick a different camera below and tap Retry Camera.';
  }
  if (name === 'OverconstrainedError') {
    return 'Selected camera could not start with the requested resolution. Pick another camera below or tap Retry Camera.';
  }
  if (name === 'SecurityError') {
    return 'Camera access is blocked by browser security settings (requires HTTPS or localhost).';
  }
  const suffix = name || detail ? ` (${[name, detail].filter(Boolean).join(': ')})` : '';
  return `Could not start the camera${suffix}. ${win ? 'Check Windows Camera Privacy settings or pick another camera below.' : 'Check camera permissions or tap Retry Camera.'}`;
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
  selectedFilter,
  onSelectFilter,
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
  const activeDeviceIdRef = useRef<string>('');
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
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem('clickmadi_camera_device_id') || '';
    } catch {
      return '';
    }
  });
  const [localSimMode, setLocalSimMode] = useState<boolean>(simulatedCamera);

  const [initializing, setInitializing] = useState(true);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [poses, setPoses] = useState<string[]>([]);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flashActive, setFlashActive] = useState(false);
  const [started, setStarted] = useState(false);
  const [fillLightOn, setFillLightOn] = useState(studioFillLight);
  const defaultCaptureFilter: PhotoFilterPreset =
    selectedFilter ||
    (photoStyle === 'sepia' ? 'sepia' : photoStyle === 'bw' ? 'bw' : 'original');
  const [activeFilter, setActiveFilter] = useState<PhotoFilterPreset>(defaultCaptureFilter);

  useEffect(() => {
    if (selectedFilter) {
      setActiveFilter(selectedFilter);
    }
  }, [selectedFilter]);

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

  const refreshDevices = useCallback(async (): Promise<VideoDeviceItem[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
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
      return cams;
    } catch {
      return [];
    }
  }, []);

  const acquireStreamWithFallbacks = useCallback(
    async (
      attemptId: number,
      knownDevices: VideoDeviceItem[],
      explicitOverrideId?: string
    ): Promise<MediaStream> => {
      const candidates: MediaTrackConstraints[] = [];
      const targetId = explicitOverrideId || selectedDeviceId;
      const activeIdValid =
        targetId &&
        (knownDevices.length === 0 || knownDevices.some((d) => d.deviceId === targetId));

      if (activeIdValid) {
        candidates.push({
          deviceId: { exact: targetId },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        });
        candidates.push({
          deviceId: { exact: targetId },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        });
        candidates.push({ deviceId: { exact: targetId } });
      } else if (knownDevices.length > 1) {
        const sorted = [...knownDevices]
          .filter((d) => Boolean(d.deviceId))
          .sort((a, b) => scoreCameraLabel(b.label) - scoreCameraLabel(a.label));
        const preferred = sorted[0];
        if (preferred?.deviceId && scoreCameraLabel(preferred.label) > -50) {
          candidates.push({
            deviceId: { ideal: preferred.deviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          });
          candidates.push({ deviceId: { ideal: preferred.deviceId } });
        }
      }

      if (isWindowsPlatform()) {
        candidates.push({
          width: { ideal: 1280 },
          height: { ideal: 720 },
        });
      } else {
        candidates.push({
          facingMode: { ideal: activeFacing },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        });
        candidates.push({
          facingMode: { ideal: activeFacing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        });
      }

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

      // Final bare fallback (essential for Windows USB webcams that reject constraints)
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        if (!mountedRef.current || attemptIdRef.current !== attemptId) {
          stream.getTracks().forEach((t) => t.stop());
          throw new Error('Cancelled');
        }
        return stream;
      } catch (fallbackErr) {
        throw fallbackErr || lastErr;
      }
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

      const knownDevices = await refreshDevices();
      if (!mountedRef.current || attemptIdRef.current !== attemptId) return;

      let lastErr: unknown = null;
      for (let retry = 0; retry < 5; retry++) {
        try {
          let stream = await acquireStreamWithFallbacks(attemptId, knownDevices);

          // Once permission is granted, enumerate devices to see real labels & auto-escape virtual/IR cameras on Windows
          const unlockedDevices = await refreshDevices();
          if (!mountedRef.current || attemptIdRef.current !== attemptId) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }

          const initialTrack = stream.getVideoTracks()[0];
          const initialTrackId = initialTrack?.getSettings?.()?.deviceId || '';
          const initialTrackLabel = initialTrack?.label || '';

          if (!selectedDeviceId && unlockedDevices.length > 1) {
            const bestPhysical = [...unlockedDevices]
              .filter((d) => Boolean(d.deviceId))
              .sort((a, b) => scoreCameraLabel(b.label) - scoreCameraLabel(a.label))[0];

            if (
              bestPhysical?.deviceId &&
              bestPhysical.deviceId !== initialTrackId &&
              scoreCameraLabel(bestPhysical.label) > scoreCameraLabel(initialTrackLabel)
            ) {
              stream.getTracks().forEach((t) => t.stop());
              await new Promise((r) => setTimeout(r, 180));
              if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
              stream = await acquireStreamWithFallbacks(
                attemptId,
                unlockedDevices,
                bestPhysical.deviceId
              );
            }
          }

          streamRef.current = stream;
          const liveTrack = stream.getVideoTracks()[0];
          activeDeviceIdRef.current = liveTrack?.getSettings?.()?.deviceId || '';

          const video = videoRef.current;
          let gotVideoFrames = true;
          if (video) {
            video.muted = true;
            video.autoplay = true;
            video.playsInline = true;
            video.setAttribute('playsinline', '');
            video.setAttribute('autoplay', '');
            video.srcObject = stream;
            void video.play().catch(() => {});

            gotVideoFrames = await new Promise<boolean>((resolve) => {
              let settled = false;
              const done = (ok: boolean) => {
                if (settled) return;
                settled = true;
                video.removeEventListener('loadedmetadata', onMeta);
                video.removeEventListener('loadeddata', onMeta);
                video.removeEventListener('playing', onMeta);
                clearInterval(dimPoller);
                clearTimeout(timeout);
                resolve(ok);
              };
              const onMeta = () => {
                if (video.videoWidth > 0 && video.videoHeight > 0) done(true);
              };
              const dimPoller = setInterval(() => {
                if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) {
                  done(true);
                }
              }, 80);
              const timeout = setTimeout(() => {
                done(video.videoWidth > 0 && video.videoHeight > 0);
              }, 5000);
              if (video.readyState >= 2 && video.videoWidth > 0) {
                done(true);
              } else {
                video.addEventListener('loadedmetadata', onMeta);
                video.addEventListener('loadeddata', onMeta);
                video.addEventListener('playing', onMeta);
              }
            });
            await video.play().catch(() => {});
          }

          if (!mountedRef.current || attemptIdRef.current !== attemptId) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }

          if (!gotVideoFrames) {
            stream.getTracks().forEach((t) => t.stop());
            streamRef.current = null;
            if (video) video.srcObject = null;
            const err = new Error('Camera opened without video frames');
            err.name = 'NotReadableError';
            throw err;
          }

          setInitializing(false);
          setCameraReady(true);
          return;
        } catch (err) {
          if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
          lastErr = err;
          console.warn('[CameraCapture] init attempt failed:', err);
          const errName = err instanceof DOMException || err instanceof Error ? err.name : '';
          if (errName === 'OverconstrainedError' || errName === 'NotFoundError') {
            try {
              localStorage.removeItem('clickmadi_camera_device_id');
            } catch {
              // ignore
            }
          }
          if (
            errName === 'NotReadableError' ||
            errName === 'TrackStartError' ||
            errName === 'AbortError'
          ) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          break;
        }
      }

      if (!mountedRef.current || attemptIdRef.current !== attemptId) return;
      void refreshDevices();
      setInitializing(false);
      setCameraReady(false);
      setCameraError(describeCameraError(lastErr));
      onLiveFrameRef.current?.('', 'error');
    },
    [acquireStreamWithFallbacks, localSimMode, refreshDevices, selectedDeviceId, stopMedia]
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

  const handleSelectDeviceId = (deviceId: string) => {
    setLocalSimMode(false);
    setSelectedDeviceId(deviceId);
    try {
      if (deviceId) {
        localStorage.setItem('clickmadi_camera_device_id', deviceId);
      } else {
        localStorage.removeItem('clickmadi_camera_device_id');
      }
    } catch {
      // ignore
    }
  };

  const handleSwitchCamera = () => {
    setLocalSimMode(false);
    if (devices.length > 1) {
      const currentActive = selectedDeviceId || activeDeviceIdRef.current;
      const currentIdx = devices.findIndex((d) => d.deviceId === currentActive);
      const nextDevice = devices[(currentIdx + 1) % devices.length];
      handleSelectDeviceId(nextDevice.deviceId);
    } else {
      handleSelectDeviceId('');
      setActiveFacing((f) => (f === 'user' ? 'environment' : 'user'));
    }
  };

  const showMirror = !localSimMode && mirrorPreview && activeFacing === 'user';
  const activeFilterOption =
    CAPTURE_FILTER_OPTIONS.find((opt) => opt.id === activeFilter) ||
    CAPTURE_FILTER_OPTIONS.find((opt) =>
      photoStyle === 'sepia' ? opt.id === 'sepia' : photoStyle === 'bw' ? opt.id === 'bw' : opt.id === 'original'
    ) ||
    CAPTURE_FILTER_OPTIONS[0];
  const styleFilterClass = activeFilterOption.videoClass;

  const handleChooseFilter = (filter: PhotoFilterPreset) => {
    setActiveFilter(filter);
    onSelectFilter?.(filter);
  };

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

      {/* Live Filter Selector (applies instantly to viewfinder & carries into Preview) */}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <span className="text-xs font-semibold uppercase tracking-wider text-[#A89F91] mr-1">
          Live Filter
        </span>
        {CAPTURE_FILTER_OPTIONS.map((opt) => {
          const isSelected = activeFilterOption.id === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleChooseFilter(opt.id)}
              className={`min-h-[42px] px-3.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                isSelected
                  ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                  : 'border-[#2E2A24] bg-[#1C1A17] hover:bg-[#26231E] text-[#C8C0B2]'
              }`}
            >
              <span
                className={`w-4 h-4 rounded-full bg-gradient-to-br ${opt.swatchClass} border border-white/25 shrink-0`}
                aria-hidden="true"
              />
              <span>{opt.label}</span>
            </button>
          );
        })}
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
              {devices.length > 0 && (
                <label className="block text-left space-y-1.5">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#A89F91]">
                    Select Webcam / Camera Device
                  </span>
                  <select
                    value={selectedDeviceId}
                    onChange={(e) => handleSelectDeviceId(e.target.value)}
                    className="w-full h-11 px-3 rounded-xl bg-[#12110F] border border-[#363129] text-sm text-[#F5F2EB]"
                  >
                    <option value="">Automatic Default Camera</option>
                    {devices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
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

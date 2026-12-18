export type VideoQualityPreset = 'saver' | 'smooth' | 'hd';

export interface VideoQualityConfig {
  id: VideoQualityPreset;
  label: string;
  width: number;
  height: number;
  fps: number;
  jpegQuality: number;
}

export const VIDEO_QUALITY_PRESETS: Record<VideoQualityPreset, VideoQualityConfig> = {
  saver: {
    id: 'saver',
    label: 'Saver',
    width: 384,
    height: 288,
    fps: 10,
    jpegQuality: 0.52,
  },
  smooth: {
    id: 'smooth',
    label: 'Smooth',
    width: 640,
    height: 480,
    fps: 18,
    jpegQuality: 0.65,
  },
  hd: {
    id: 'hd',
    label: 'HD',
    width: 960,
    height: 720,
    fps: 15,
    jpegQuality: 0.76,
  },
};

export interface LiveVideoStatusMessage {
  type: 'status';
  boothOnline: boolean;
  viewerCount: number;
  source: 'idle' | 'live' | 'simulated' | 'error';
  width: number;
  height: number;
  quality: VideoQualityPreset;
  facing: 'user' | 'environment';
  error: string | null;
}

export interface LiveVideoControlMessage {
  type: 'control';
  action: 'set_quality' | 'flip_camera' | 'toggle_fill_light' | 'toggle_mirror' | 'request_keyframe';
  quality?: VideoQualityPreset;
}

export interface LiveVideoSourceOptions {
  element: HTMLVideoElement | HTMLCanvasElement | null;
  status: 'live' | 'simulated' | 'error' | 'idle';
  facing: 'user' | 'environment';
  mirror: boolean;
  error?: string | null;
}

export function buildLiveVideoWsUrl(role: 'booth' | 'admin', token?: string | null): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ role });
  if (token) {
    params.set('token', token);
  }
  return `${proto}//${window.location.host}/ws/live-video?${params.toString()}`;
}

const MAX_BUFFERED_BYTES = 256 * 1024;

export class LiveVideoPublisher {
  private ws: WebSocket | null = null;
  private destroyed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private rafId: number | null = null;
  private lastFrameAt = 0;
  private encoding = false;
  private viewerCount = 0;
  private quality: VideoQualityPreset = 'smooth';
  private source: LiveVideoSourceOptions = {
    element: null,
    status: 'idle',
    facing: 'user',
    mirror: true,
    error: null,
  };
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private onControl?: (msg: LiveVideoControlMessage) => void;
  private onViewerCount?: (count: number) => void;
  private forceNextFrame = false;

  constructor(options?: {
    initialQuality?: VideoQualityPreset;
    onControl?: (msg: LiveVideoControlMessage) => void;
    onViewerCount?: (count: number) => void;
  }) {
    if (options?.initialQuality && options.initialQuality in VIDEO_QUALITY_PRESETS) {
      this.quality = options.initialQuality;
    }
    this.onControl = options?.onControl;
    this.onViewerCount = options?.onViewerCount;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { alpha: false });
  }

  public start(): void {
    if (this.destroyed) return;
    this.connect();
    this.startLoop();
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  public setSource(next: LiveVideoSourceOptions): void {
    const metaChanged =
      this.source.status !== next.status ||
      this.source.facing !== next.facing ||
      this.source.error !== next.error;
    this.source = next;
    this.forceNextFrame = true;
    if (metaChanged) {
      this.sendMeta();
    }
  }

  public setQuality(quality: VideoQualityPreset): void {
    if (!(quality in VIDEO_QUALITY_PRESETS)) return;
    this.quality = quality;
    this.forceNextFrame = true;
    this.sendMeta();
  }

  public getViewerCount(): number {
    return this.viewerCount;
  }

  public getQuality(): VideoQualityPreset {
    return this.quality;
  }

  private connect(): void {
    if (this.destroyed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    try {
      const ws = new WebSocket(buildLiveVideoWsUrl('booth'));
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        if (this.destroyed) {
          ws.close();
          return;
        }
        this.reconnectAttempt = 0;
        this.forceNextFrame = true;
        this.sendMeta();
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as {
            type?: string;
            count?: number;
            action?: LiveVideoControlMessage['action'];
            quality?: VideoQualityPreset;
          };
          if (parsed.type === 'viewer_count' && typeof parsed.count === 'number') {
            this.viewerCount = Math.max(0, parsed.count);
            this.onViewerCount?.(this.viewerCount);
            if (this.viewerCount > 0) {
              this.forceNextFrame = true;
            }
          } else if (parsed.type === 'control' && parsed.action) {
            if (parsed.action === 'set_quality' && parsed.quality && parsed.quality in VIDEO_QUALITY_PRESETS) {
              this.quality = parsed.quality;
              this.forceNextFrame = true;
              this.sendMeta();
            } else if (parsed.action === 'request_keyframe') {
              this.forceNextFrame = true;
            }
            this.onControl?.({
              type: 'control',
              action: parsed.action,
              quality: parsed.quality,
            });
          }
        } catch {
          // ignore malformed control message
        }
      };

      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        if (!this.destroyed) {
          const delay = Math.min(4000, 700 * Math.pow(1.45, this.reconnectAttempt++));
          this.reconnectTimer = setTimeout(() => this.connect(), delay);
        }
      };

      ws.onerror = () => {
        // onclose handles reconnect
      };
    } catch {
      const delay = Math.min(4000, 900 * Math.pow(1.45, this.reconnectAttempt++));
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    }
  }

  private sendMeta(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const preset = VIDEO_QUALITY_PRESETS[this.quality];
    try {
      ws.send(
        JSON.stringify({
          type: 'meta',
          source: this.source.status,
          width: preset.width,
          height: preset.height,
          quality: this.quality,
          facing: this.source.facing,
          error: this.source.error || null,
        })
      );
    } catch {
      // ignore send errors
    }
  }

  private startLoop(): void {
    const tick = (now: number) => {
      if (this.destroyed) return;
      this.rafId = requestAnimationFrame(tick);

      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (this.viewerCount <= 0) return;
      if (this.encoding) return;
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) return;

      const el = this.source.element;
      if (!el) return;

      const preset = VIDEO_QUALITY_PRESETS[this.quality];
      const minIntervalMs = 1000 / preset.fps;
      if (!this.forceNextFrame && now - this.lastFrameAt < minIntervalMs - 2) {
        return;
      }

      const isVideo = el instanceof HTMLVideoElement;
      const srcW = isVideo ? el.videoWidth : el.width;
      const srcH = isVideo ? el.videoHeight : el.height;
      if (srcW <= 0 || srcH <= 0) return;
      if (isVideo && el.readyState < 2) return;

      const ctx = this.ctx;
      if (!ctx) return;

      // Preserve aspect ratio within target preset box
      const targetRatio = preset.width / preset.height;
      const srcRatio = srcW / srcH;
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (srcRatio > targetRatio) {
        sw = srcH * targetRatio;
        sx = (srcW - sw) / 2;
      } else {
        sh = srcW / targetRatio;
        sy = (srcH - sh) / 2;
      }

      if (this.canvas.width !== preset.width || this.canvas.height !== preset.height) {
        this.canvas.width = preset.width;
        this.canvas.height = preset.height;
      }

      ctx.save();
      if (isVideo && this.source.mirror && this.source.facing === 'user') {
        ctx.translate(this.canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(el, sx, sy, sw, sh, 0, 0, this.canvas.width, this.canvas.height);
      ctx.restore();

      this.forceNextFrame = false;
      this.lastFrameAt = now;
      this.encoding = true;

      this.canvas.toBlob(
        (blob) => {
          if (!blob || this.destroyed) {
            this.encoding = false;
            return;
          }
          blob
            .arrayBuffer()
            .then((buf) => {
              if (
                !this.destroyed &&
                this.ws &&
                this.ws.readyState === WebSocket.OPEN &&
                this.ws.bufferedAmount <= MAX_BUFFERED_BYTES &&
                this.viewerCount > 0
              ) {
                this.ws.send(buf);
              }
            })
            .catch(() => {
              // ignore conversion errors
            })
            .finally(() => {
              this.encoding = false;
            });
        },
        'image/jpeg',
        preset.jpegQuality
      );
    };

    this.rafId = requestAnimationFrame(tick);
  }
}

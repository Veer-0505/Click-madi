/**
 * Compact zero-dependency GIF89a animated boomerang encoder (6x6x6 web-safe RGB palette + LZW).
 * Generates genuine animated .gif files directly in the browser that play everywhere (iOS, Android, WhatsApp, desktop).
 */

function writeUint16LE(out: number[], v: number): void {
  out.push(v & 0xff, (v >> 8) & 0xff);
}

function buildWebSafePalette(): Uint8Array {
  const palette = new Uint8Array(256 * 3);
  const levels = [0, 51, 102, 153, 204, 255];
  let idx = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette[idx * 3] = levels[r];
        palette[idx * 3 + 1] = levels[g];
        palette[idx * 3 + 2] = levels[b];
        idx++;
      }
    }
  }
  // Fill slots 216..255 with smooth grayscale ramp for natural skin tones
  for (let i = 0; i < 40; i++) {
    const v = Math.round((i / 39) * 255);
    palette[idx * 3] = v;
    palette[idx * 3 + 1] = v;
    palette[idx * 3 + 2] = v;
    idx++;
  }
  return palette;
}

const GLOBAL_PALETTE = buildWebSafePalette();

function quantizeRgbToIndex(r: number, g: number, b: number): number {
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  if (maxC - minC <= 12) {
    const gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    return 216 + Math.min(39, Math.max(0, Math.round((gray / 255) * 39)));
  }
  const ri = Math.round((r / 255) * 5);
  const gi = Math.round((g / 255) * 5);
  const bi = Math.round((b / 255) * 5);
  return ri * 36 + gi * 6 + bi;
}

function lzwEncode(indices: Uint8Array, minCodeSize = 8): number[] {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;

  const bytes: number[] = [];
  let bitBuf = 0;
  let bitLen = 0;

  const emitCode = (code: number) => {
    bitBuf |= code << bitLen;
    bitLen += codeSize;
    while (bitLen >= 8) {
      bytes.push(bitBuf & 0xff);
      bitBuf >>= 8;
      bitLen -= 8;
    }
  };

  let dict = new Map<number, number>();
  const resetDict = () => {
    dict = new Map<number, number>();
    codeSize = minCodeSize + 1;
    nextCode = endCode + 1;
  };

  emitCode(clearCode);
  if (indices.length === 0) {
    emitCode(endCode);
    if (bitLen > 0) bytes.push(bitBuf & 0xff);
    return bytes;
  }

  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
    } else {
      emitCode(prefix);
      if (nextCode < 4096) {
        dict.set(key, nextCode);
        if (nextCode === 1 << codeSize && codeSize < 12) {
          codeSize++;
        }
        nextCode++;
      } else {
        emitCode(clearCode);
        resetDict();
      }
      prefix = k;
    }
  }

  emitCode(prefix);
  emitCode(endCode);
  if (bitLen > 0) bytes.push(bitBuf & 0xff);
  return bytes;
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load frame'));
    img.src = src;
  });
}

function encodeFramesToGifBytes(
  frames: Uint8Array[],
  width: number,
  height: number,
  delayCs = 42
): Uint8Array {
  const out: number[] = [];

  // Header GIF89a
  out.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);
  // Logical Screen Descriptor
  writeUint16LE(out, width);
  writeUint16LE(out, height);
  out.push(0xf7, 0x00, 0x00); // Global color table flag + 256 colors (size=7)

  // Global Color Table (256 * 3 = 768 bytes)
  for (let i = 0; i < GLOBAL_PALETTE.length; i++) {
    out.push(GLOBAL_PALETTE[i]);
  }

  // NETSCAPE 2.0 Application Extension (infinite loop)
  out.push(0x21, 0xff, 0x0b);
  const netscape = 'NETSCAPE2.0';
  for (let i = 0; i < netscape.length; i++) out.push(netscape.charCodeAt(i));
  out.push(0x03, 0x01, 0x00, 0x00, 0x00);

  for (const frameIndices of frames) {
    // Graphic Control Extension
    out.push(0x21, 0xf9, 0x04, 0x00);
    writeUint16LE(out, delayCs); // frame delay in centiseconds
    out.push(0x00, 0x00);

    // Image Descriptor
    out.push(0x2c);
    writeUint16LE(out, 0);
    writeUint16LE(out, 0);
    writeUint16LE(out, width);
    writeUint16LE(out, height);
    out.push(0x00); // no local color table

    // LZW Image Data
    const minCodeSize = 8;
    out.push(minCodeSize);
    const lzw = lzwEncode(frameIndices, minCodeSize);
    for (let offset = 0; offset < lzw.length; offset += 255) {
      const chunkLen = Math.min(255, lzw.length - offset);
      out.push(chunkLen);
      for (let j = 0; j < chunkLen; j++) {
        out.push(lzw[offset + j]);
      }
    }
    out.push(0x00); // block terminator
  }

  // GIF Trailer
  out.push(0x3b);
  return new Uint8Array(out);
}

/**
 * Generates a smooth boomerang animated GIF data URL (`data:image/gif;base64,...`) from captured pose frames.
 */
export async function generateBoomerangGifDataUrl(
  poseDataUrls: string[],
  options?: { width?: number; height?: number; delayMs?: number; caption?: string }
): Promise<string | null> {
  if (!poseDataUrls || poseDataUrls.length < 2) return null;
  try {
    const width = options?.width ?? 360;
    const height = options?.height ?? 270;
    const delayCs = Math.max(15, Math.round((options?.delayMs ?? 380) / 10));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const loaded = await Promise.all(poseDataUrls.slice(0, 6).map(loadImg));
    // Boomerang sequence: 0, 1, 2, ..., n-1, n-2, ..., 1
    const seq: HTMLImageElement[] = [...loaded];
    for (let i = loaded.length - 2; i >= 1; i--) {
      seq.push(loaded[i]);
    }

    const indexedFrames: Uint8Array[] = [];
    for (const img of seq) {
      const iw = img.naturalWidth || img.width || width;
      const ih = img.naturalHeight || img.height || height;
      const targetRatio = width / height;
      const srcRatio = iw / ih;
      let sx = 0;
      let sy = 0;
      let sw = iw;
      let sh = ih;
      if (srcRatio > targetRatio) {
        sw = ih * targetRatio;
        sx = (iw - sw) / 2;
      } else {
        sh = iw / targetRatio;
        sy = (ih - sh) / 2;
      }

      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);

      if (options?.caption && options.caption.trim()) {
        ctx.fillStyle = 'rgba(16, 15, 13, 0.55)';
        ctx.fillRect(0, height - 30, width, 30);
        ctx.fillStyle = '#F5F2EB';
        ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(options.caption.trim().slice(0, 36), width / 2, height - 10);
      }

      const rgba = ctx.getImageData(0, 0, width, height).data;
      const idxFrame = new Uint8Array(width * height);
      for (let p = 0; p < idxFrame.length; p++) {
        const o = p * 4;
        idxFrame[p] = quantizeRgbToIndex(rgba[o], rgba[o + 1], rgba[o + 2]);
      }
      indexedFrames.push(idxFrame);
    }

    const gifBytes = encodeFramesToGifBytes(indexedFrames, width, height, delayCs);
    let binary = '';
    for (let i = 0; i < gifBytes.length; i++) {
      binary += String.fromCharCode(gifBytes[i]);
    }
    return `data:image/gif;base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

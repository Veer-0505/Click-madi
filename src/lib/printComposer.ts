import QRCode from 'qrcode';
import type {
  NewspaperSize,
  PhotoEditAdjustments,
  PhotoFilterPreset,
  PhotoStyle,
  PrintFormat,
  StripTheme,
} from './kioskTypes';

function clampByte(val: number): number {
  return val < 0 ? 0 : val > 255 ? 255 : val;
}

function resolveFilterPreset(style: PhotoStyle, edits?: PhotoEditAdjustments): PhotoFilterPreset {
  if (edits?.filter) return edits.filter;
  if (style === 'bw') return 'bw';
  if (style === 'sepia') return 'sepia';
  return 'original';
}

/**
 * Isolated photo processing step behind one clean function signature.
 * Uses pixel-level ImageData transforms so filters and tone adjustments render
 * identically across the live Preview, Canon SELPHY CP1500 print, and QR download.
 */
export async function process(
  imageDataUrl: string,
  style: PhotoStyle,
  edits?: PhotoEditAdjustments
): Promise<HTMLCanvasElement> {
  const img = await loadImage(imageDataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width || 1280;
  canvas.height = img.naturalHeight || img.height || 960;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;

  const preset = resolveFilterPreset(style, edits);
  const brightnessOffset = (edits?.brightness ?? 0) * 1.45;
  const contrastFactor = Math.max(0.35, 1 + (edits?.contrast ?? 0) * 0.015);
  const saturationFactor = Math.max(0, 1 + (edits?.saturation ?? 0) * 0.016);
  const warmthShift = (edits?.warmth ?? 0) * 0.85;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];

    // 1. User warmth & brightness
    if (warmthShift !== 0) {
      r += warmthShift;
      g += warmthShift * 0.22;
      b -= warmthShift * 0.9;
    }
    if (brightnessOffset !== 0) {
      r += brightnessOffset;
      g += brightnessOffset;
      b += brightnessOffset;
    }

    // 2. User contrast
    if (contrastFactor !== 1) {
      r = (r - 128) * contrastFactor + 128;
      g = (g - 128) * contrastFactor + 128;
      b = (b - 128) * contrastFactor + 128;
    }

    // 3. User saturation (before monochrome/color-grade conversion)
    if (saturationFactor !== 1) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = lum + (r - lum) * saturationFactor;
      g = lum + (g - lum) * saturationFactor;
      b = lum + (b - lum) * saturationFactor;
    }

    // 4. Filter Preset grade
    if (preset === 'bw') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const mono = (lum - 128) * 1.16 + 132;
      r = mono;
      g = mono;
      b = mono;
    } else if (preset === 'noir') {
      const lum = 0.26 * r + 0.62 * g + 0.12 * b;
      const deep = (lum - 124) * 1.42 + 120;
      r = deep;
      g = deep;
      b = deep;
    } else if (preset === 'sepia') {
      const sr = 0.393 * r + 0.769 * g + 0.189 * b;
      const sg = 0.349 * r + 0.686 * g + 0.168 * b;
      const sb = 0.272 * r + 0.534 * g + 0.131 * b;
      r = (sr - 128) * 1.1 + 126;
      g = (sg - 128) * 1.1 + 124;
      b = (sb - 128) * 1.1 + 120;
    } else if (preset === 'warm') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = lum + (r - lum) * 1.12 + 16;
      g = lum + (g - lum) * 1.06 + 7;
      b = lum + (b - lum) * 0.94 - 16;
    } else if (preset === 'cool') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = (lum + (r - lum) * 0.96 - 12) * 0.98 + 2;
      g = lum + (g - lum) * 1.02 + 4;
      b = lum + (b - lum) * 1.1 + 18;
    } else if (preset === 'vivid') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = ((lum + (r - lum) * 1.32) - 128) * 1.1 + 130;
      g = ((lum + (g - lum) * 1.32) - 128) * 1.1 + 130;
      b = ((lum + (b - lum) * 1.32) - 128) * 1.1 + 130;
    } else if (preset === 'fade') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = ((lum + (r - lum) * 0.82) - 128) * 0.88 + 144;
      g = ((lum + (g - lum) * 0.82) - 128) * 0.88 + 142;
      b = ((lum + (b - lum) * 0.82) - 128) * 0.88 + 140;
    } else {
      // 'original' subtle studio colour lift
      r = (r - 128) * 1.06 + 130;
      g = (g - 128) * 1.06 + 130;
      b = (b - 128) * 1.06 + 130;
    }

    data[i] = clampByte(r);
    data[i + 1] = clampByte(g);
    data[i + 2] = clampByte(b);
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  zoom = 1
): void {
  const sw = source.width;
  const sh = source.height;
  const targetRatio = dw / dh;
  const sourceRatio = sw / sh;

  let sx = 0;
  let sy = 0;
  let sWidth = sw;
  let sHeight = sh;

  if (sourceRatio > targetRatio) {
    sWidth = sh * targetRatio;
    sx = (sw - sWidth) / 2;
  } else {
    sHeight = sw / targetRatio;
    sy = (sh - sHeight) / 2;
  }

  const clampedZoom = Math.min(1.6, Math.max(1, zoom));
  if (clampedZoom > 1) {
    const zW = sWidth / clampedZoom;
    const zH = sHeight / clampedZoom;
    sx += (sWidth - zW) / 2;
    sy += (sHeight - zH) / 2;
    sWidth = zW;
    sHeight = zH;
  }

  ctx.drawImage(source, sx, sy, sWidth, sHeight, dx, dy, dw, dh);
}

export interface ComposeOptions {
  format: PrintFormat;
  style: PhotoStyle;
  poses: string[];
  edits?: PhotoEditAdjustments;
  brandName: string;
  brandFooter: string;
  stripTheme?: StripTheme;
  newspaperMasthead: string;
  newspaperHeadline: string;
  newspaperSubheadline?: string;
  newspaperSize: NewspaperSize;
  galleryUrl?: string;
}

async function waitForFontsBriefly(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts?.ready) return;
  await Promise.race([
    document.fonts.ready,
    new Promise((resolve) => setTimeout(resolve, 300)),
  ]);
}

export async function composePrintDataUrl(opts: ComposeOptions): Promise<string> {
  await waitForFontsBriefly();
  if (opts.format === 'newspaper') {
    return composeNewspaper(opts);
  }
  return composeStrips(opts);
}

const STRIP_THEMES: Record<
  StripTheme,
  {
    bg: string;
    cut: string;
    slotBg: string;
    border: string;
    text: string;
    sub: string;
    qrBg: string;
    qrInk: string;
  }
> = {
  cream: {
    bg: '#FAF8F4',
    cut: '#DDD7CC',
    slotBg: '#E8E3D9',
    border: 'rgba(20, 19, 17, 0.14)',
    text: '#181614',
    sub: '#6B6459',
    qrBg: '#FFFFFF',
    qrInk: '#181614',
  },
  obsidian: {
    bg: '#141311',
    cut: '#3A342B',
    slotBg: '#221F1A',
    border: 'rgba(245, 242, 235, 0.18)',
    text: '#F5F2EB',
    sub: '#B8B1A3',
    qrBg: '#F5F2EB',
    qrInk: '#141311',
  },
  blush: {
    bg: '#F5EBE6',
    cut: '#DCCAC2',
    slotBg: '#E8D8D1',
    border: 'rgba(58, 37, 31, 0.16)',
    text: '#2C1D18',
    sub: '#745B53',
    qrBg: '#FFFFFF',
    qrInk: '#2C1D18',
  },
  sage: {
    bg: '#EAEFE9',
    cut: '#C9D5C7',
    slotBg: '#DAE3D8',
    border: 'rgba(26, 40, 29, 0.15)',
    text: '#18241A',
    sub: '#526554',
    qrBg: '#FFFFFF',
    qrInk: '#18241A',
  },
};

async function composeStrips(opts: ComposeOptions): Promise<string> {
  // 4x6 inch sheet at 300 DPI = 1800 x 1200 px (two 2x6 vertical strips side by side)
  const W = 1800;
  const H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const palette = STRIP_THEMES[opts.stripTheme || 'cream'] || STRIP_THEMES.cream;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.strokeStyle = palette.cut;
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 10]);
  ctx.beginPath();
  ctx.moveTo(W / 2, 24);
  ctx.lineTo(W / 2, H - 24);
  ctx.stroke();
  ctx.restore();

  const safePoses = opts.poses.length > 0 ? opts.poses : [];
  const processedFrames = await Promise.all(
    safePoses.map((pose) => process(pose, opts.style, opts.edits))
  );

  let stripQrImg: HTMLImageElement | null = null;
  if (opts.galleryUrl) {
    try {
      const qrDataUrl = await QRCode.toDataURL(opts.galleryUrl, {
        margin: 1,
        width: 96,
        color: { dark: palette.qrInk, light: palette.qrBg },
      });
      stripQrImg = await loadImage(qrDataUrl);
    } catch {
      stripQrImg = null;
    }
  }

  const dateStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const zoom = opts.edits?.zoom ?? 1;

  for (let stripIdx = 0; stripIdx < 2; stripIdx++) {
    const stripX = stripIdx * 900;
    const padX = 56;
    const topPad = 44;
    const slotGap = 22;
    const footerH = 124;
    const slotW = 900 - padX * 2;
    const availableH = H - topPad - footerH - slotGap * 2;
    const slotH = Math.floor(availableH / 3);

    for (let row = 0; row < 3; row++) {
      const poseIndex =
        processedFrames.length >= 6
          ? stripIdx * 3 + row
          : (stripIdx * 3 + row) % Math.max(1, processedFrames.length);
      const x = stripX + padX;
      const y = topPad + row * (slotH + slotGap);

      ctx.fillStyle = palette.slotBg;
      ctx.fillRect(x, y, slotW, slotH);

      if (processedFrames[poseIndex]) {
        drawCover(ctx, processedFrames[poseIndex], x, y, slotW, slotH, zoom);
      }

      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, slotW, slotH);
    }

    const footerTop = H - footerH + 14;
    if (stripQrImg) {
      const qrSize = 84;
      const qrX = stripX + 900 - padX - qrSize;
      const qrY = footerTop + 2;
      ctx.fillStyle = palette.qrBg;
      ctx.fillRect(qrX - 4, qrY - 4, qrSize + 8, qrSize + 8);
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(qrX - 4, qrY - 4, qrSize + 8, qrSize + 8);
      ctx.drawImage(stripQrImg, qrX, qrY, qrSize, qrSize);

      ctx.fillStyle = palette.text;
      ctx.textAlign = 'left';
      ctx.font = '700 30px "Fraunces", Georgia, serif';
      ctx.fillText(
        opts.brandFooter.toUpperCase(),
        stripX + padX,
        footerTop + 36,
        slotW - qrSize - 28
      );

      ctx.fillStyle = palette.sub;
      ctx.font = '500 17px "JetBrains Mono", monospace';
      ctx.fillText(
        `${dateStr}  ·  SCAN QR FOR DIGITAL COPY`,
        stripX + padX,
        footerTop + 70,
        slotW - qrSize - 28
      );
    } else {
      ctx.fillStyle = palette.text;
      ctx.textAlign = 'center';
      ctx.font = '700 32px "Fraunces", Georgia, serif';
      ctx.fillText(opts.brandFooter.toUpperCase(), stripX + 450, footerTop + 34);

      ctx.fillStyle = palette.sub;
      ctx.font = '500 18px "JetBrains Mono", monospace';
      ctx.fillText(`${dateStr}  ·  STRIP ${stripIdx + 1} OF 2`, stripX + 450, footerTop + 68);
    }
  }

  return canvas.toDataURL('image/png');
}

async function composeNewspaper(opts: ComposeOptions): Promise<string> {
  const W = opts.newspaperSize === '6x8' ? 1800 : 1500;
  const H = opts.newspaperSize === '6x8' ? 2400 : 2100;
  const scale = W / 1500;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#EDE6D6';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(60, 48, 30, 0.03)';
  for (let i = 0; i < 4500; i++) {
    const gx = Math.random() * W;
    const gy = Math.random() * H;
    ctx.fillRect(gx, gy, 2, 2);
  }

  const margin = Math.round(72 * scale);
  const contentW = W - margin * 2;

  ctx.strokeStyle = '#24201A';
  ctx.lineWidth = Math.round(4 * scale);
  ctx.strokeRect(
    margin - 14 * scale,
    margin - 14 * scale,
    contentW + 28 * scale,
    H - margin * 2 + 28 * scale
  );

  ctx.fillStyle = '#1C1914';
  ctx.textAlign = 'center';
  ctx.font = `800 ${Math.round(84 * scale)}px "Fraunces", Georgia, serif`;
  ctx.fillText(opts.newspaperMasthead.toUpperCase(), W / 2, margin + Math.round(78 * scale), contentW);

  const metaTop = margin + Math.round(108 * scale);
  ctx.strokeStyle = '#1C1914';
  ctx.lineWidth = Math.round(3 * scale);
  ctx.beginPath();
  ctx.moveTo(margin, metaTop);
  ctx.lineTo(W - margin, metaTop);
  ctx.stroke();

  const dateLine = new Date()
    .toLocaleDateString('en-IN', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
    .toUpperCase();

  ctx.font = `600 ${Math.round(20 * scale)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#4A4236';
  ctx.textAlign = 'left';
  ctx.fillText(`EDITION: ${opts.brandName.toUpperCase()}`, margin, metaTop + Math.round(32 * scale));
  ctx.textAlign = 'right';
  ctx.fillText(dateLine, W - margin, metaTop + Math.round(32 * scale));

  const metaBottom = metaTop + Math.round(48 * scale);
  ctx.lineWidth = Math.round(1.5 * scale);
  ctx.beginPath();
  ctx.moveTo(margin, metaBottom);
  ctx.lineTo(W - margin, metaBottom);
  ctx.stroke();

  ctx.fillStyle = '#1C1914';
  ctx.textAlign = 'center';
  ctx.font = `700 ${Math.round(54 * scale)}px "Fraunces", Georgia, serif`;
  const headlineY = metaBottom + Math.round(68 * scale);
  ctx.fillText(opts.newspaperHeadline.toUpperCase(), W / 2, headlineY, contentW);

  ctx.font = `italic 500 ${Math.round(26 * scale)}px "Fraunces", Georgia, serif`;
  ctx.fillStyle = '#433C31';
  ctx.fillText(
    opts.newspaperSubheadline?.trim() ||
      'Captured live in the private studio booth — keepsake broadsheet front page.',
    W / 2,
    headlineY + Math.round(42 * scale),
    contentW
  );

  const photoTop = headlineY + Math.round(74 * scale);
  const photoH = Math.round(1080 * scale);
  ctx.fillStyle = '#D7CEBC';
  ctx.fillRect(margin, photoTop, contentW, photoH);

  if (opts.poses[0]) {
    const hero = await process(opts.poses[0], 'sepia', opts.edits);
    drawCover(ctx, hero, margin, photoTop, contentW, photoH, opts.edits?.zoom ?? 1);
  }

  ctx.strokeStyle = '#1C1914';
  ctx.lineWidth = Math.round(3 * scale);
  ctx.strokeRect(margin, photoTop, contentW, photoH);

  const captionY = photoTop + photoH + Math.round(34 * scale);
  ctx.textAlign = 'left';
  ctx.font = `600 ${Math.round(19 * scale)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = '#4A4236';
  ctx.fillText('FIG. 1 — FRONT PAGE STUDIO PORTRAIT ARCHIVE', margin, captionY);

  const colsTop = captionY + Math.round(38 * scale);
  const qrBoxSize = Math.round(250 * scale);
  const textAreaW = contentW - qrBoxSize - Math.round(40 * scale);
  const colW = (textAreaW - Math.round(32 * scale)) / 2;

  const col1Lines = [
    'On this memorable occasion, guests stepped',
    'in front of the studio lens for a timeless',
    'broadsheet portrait. Printed on archival',
    'matte stock with vintage sepia toning,',
    'each edition preserves the evening in',
    'crisp newsprint detail.',
  ];
  const col2Lines = [
    'Scan the archival QR seal at right to',
    'save the high-resolution digital edition',
    'directly to your phone. Available for',
    'immediate download from the local',
    `${opts.brandName} gallery archive.`,
  ];

  ctx.font = `400 ${Math.round(22 * scale)}px "Fraunces", Georgia, serif`;
  ctx.fillStyle = '#2B261E';
  const lineStep = Math.round(34 * scale);
  col1Lines.forEach((line, idx) => {
    ctx.fillText(line, margin, colsTop + idx * lineStep, colW);
  });
  col2Lines.forEach((line, idx) => {
    ctx.fillText(line, margin + colW + Math.round(32 * scale), colsTop + idx * lineStep, colW);
  });

  const qrX = W - margin - qrBoxSize;
  const qrY = colsTop - Math.round(16 * scale);
  ctx.fillStyle = '#FAF6EC';
  ctx.fillRect(qrX, qrY, qrBoxSize, qrBoxSize);
  ctx.strokeStyle = '#1C1914';
  ctx.lineWidth = Math.round(2 * scale);
  ctx.strokeRect(qrX, qrY, qrBoxSize, qrBoxSize);

  const qrDataUrl = await QRCode.toDataURL(opts.galleryUrl || 'https://clickmadi.local', {
    margin: 1,
    width: qrBoxSize - Math.round(28 * scale),
    color: { dark: '#1C1914', light: '#FAF6EC' },
  });
  const qrImg = await loadImage(qrDataUrl);
  const innerPad = Math.round(14 * scale);
  ctx.drawImage(
    qrImg,
    qrX + innerPad,
    qrY + innerPad,
    qrBoxSize - innerPad * 2,
    qrBoxSize - innerPad * 2
  );

  ctx.textAlign = 'center';
  ctx.font = `600 ${Math.round(16 * scale)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#4A4236';
  ctx.fillText('SCAN FOR DIGITAL COPY', qrX + qrBoxSize / 2, qrY + qrBoxSize + Math.round(24 * scale));

  return canvas.toDataURL('image/png');
}

import QRCode from 'qrcode';
import type {
  NewspaperSize,
  PhotoEditAdjustments,
  PhotoFilterPreset,
  PhotoStyle,
  PrintBorderStyle,
  PrintFormat,
  PrintLayoutId,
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
  layout?: PrintLayoutId;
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
  eventLogoUrl?: string | null;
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
  const activeLayout: PrintLayoutId =
    opts.layout ||
    opts.edits?.layout ||
    (opts.format === 'newspaper' ? 'newspaper_4x6' : 'classic_strips');
  const resolvedTheme: StripTheme = opts.edits?.stripTheme || opts.stripTheme || 'cream';
  const mergedOpts: ComposeOptions = { ...opts, layout: activeLayout, stripTheme: resolvedTheme };

  switch (activeLayout) {
    case 'grid_2x2':
      return composeGrid2x2(mergedOpts);
    case 'hero_plus_strip':
      return composeHeroPlusStrip(mergedOpts);
    case 'polaroid_collage':
      return composePolaroidCollage(mergedOpts);
    case 'film_contact':
      return composeFilmContact(mergedOpts);
    case 'single_feature':
      return composeSingleFeature(mergedOpts);
    case 'newspaper_4x6':
      return composeNewspaper(mergedOpts, true);
    case 'classic_strips':
    default:
      return composeStrips(mergedOpts);
  }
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
  gold: {
    bg: '#FAF3E0',
    cut: '#D9C38E',
    slotBg: '#EFE3C2',
    border: '#C5A059',
    text: '#231A0B',
    sub: '#6F5829',
    qrBg: '#FFFFFF',
    qrInk: '#231A0B',
  },
  rose: {
    bg: '#F8EBEE',
    cut: '#DCBAC4',
    slotBg: '#EED8DE',
    border: '#DCBAC4',
    text: '#311920',
    sub: '#7B4C59',
    qrBg: '#FFFFFF',
    qrInk: '#311920',
  },
};

function drawLogoContain(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  align: 'left' | 'center' | 'right' = 'left'
): number {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const ratio = Math.min(maxW / iw, maxH / ih);
  const dw = Math.max(1, Math.round(iw * ratio));
  const dh = Math.max(1, Math.round(ih * ratio));
  let dx = x;
  if (align === 'center') dx = x + (maxW - dw) / 2;
  if (align === 'right') dx = x + (maxW - dw);
  const dy = y + (maxH - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
  return dw;
}

function drawStickersInRect(
  ctx: CanvasRenderingContext2D,
  stickers: PhotoEditAdjustments['stickers'],
  x: number,
  y: number,
  w: number,
  h: number
): void {
  if (!stickers || stickers.length === 0) return;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const baseSize = Math.max(26, Math.round(Math.min(w, h) * 0.14));
  for (const sticker of stickers) {
    if (!sticker?.symbol) continue;
    const sx = x + Math.max(0.06, Math.min(0.94, sticker.x)) * w;
    const sy = y + Math.max(0.06, Math.min(0.94, sticker.y)) * h;
    const scale = Math.max(0.5, Math.min(2.2, sticker.scale || 1));
    ctx.font = `${Math.round(baseSize * scale)}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ctx.fillText(sticker.symbol, sx, sy);
  }
  ctx.restore();
}

function getFrameInk(theme: StripTheme, palette: (typeof STRIP_THEMES)[StripTheme]): string {
  if (theme === 'gold') return '#A88132';
  if (theme === 'rose') return '#9B5768';
  if (theme === 'obsidian') return '#D4B26A';
  if (theme === 'blush') return '#6E4C43';
  if (theme === 'sage') return '#3A4F3D';
  return palette.text;
}

function drawFrameBorder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: StripTheme,
  palette: (typeof STRIP_THEMES)[StripTheme],
  style: PrintBorderStyle = 'double'
): void {
  if (style === 'none') return;
  const ink = getFrameInk(theme, palette);
  ctx.save();
  ctx.strokeStyle = ink;

  if (style === 'classic') {
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, w, h);
  } else if (style === 'double') {
    ctx.lineWidth = 4.5;
    ctx.strokeRect(x, y, w, h);
    ctx.lineWidth = 1.75;
    ctx.strokeRect(x + 9, y + 9, w - 18, h - 18);
  } else if (style === 'bold') {
    ctx.lineWidth = 11;
    ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);
  }
  ctx.restore();
}

async function composeStrips(opts: ComposeOptions): Promise<string> {
  // Exact 4x6 inch portrait sheet at 300 DPI = 1200 x 1800 px (two true tall 2x6 vertical strips side by side)
  const W = 1200;
  const H = 1800;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const assets = await prepareLayoutAssets(opts);
  const { palette, processedFrames, qrImg, eventLogoImg, dateStr, zoom, customCaption } = assets;
  const theme: StripTheme = opts.stripTheme || 'cream';
  const borderStyle: PrintBorderStyle = opts.edits?.borderStyle || 'double';
  const photoBorderInk = getFrameInk(theme, palette);

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle center cut guide separating the two exact 2x6 strips
  ctx.save();
  ctx.strokeStyle = palette.cut;
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 12]);
  ctx.beginPath();
  ctx.moveTo(W / 2, 16);
  ctx.lineTo(W / 2, H - 16);
  ctx.stroke();
  ctx.restore();

  const stripW = W / 2; // 600 px = 2.0 in
  const padX = 44; // generous breathing room inside each strip's 4-sided border
  const topPad = 60;
  const slotGap = 28;
  const slotW = stripW - padX * 2; // 512 px
  const slotH = 456; // 512 / 456 = 1.12:1 classic square-ish photobooth frame

  for (let stripIdx = 0; stripIdx < 2; stripIdx++) {
    const stripX = stripIdx * stripW;
    const centerX = stripX + stripW / 2;

    // Complete 4-sided strip border so both halves remain framed after cutting down the middle
    drawFrameBorder(ctx, stripX + 16, 18, stripW - 32, H - 36, theme, palette, borderStyle);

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

      if (row === 2 || row === 0) {
        drawStickersInRect(ctx, opts.edits?.stickers, x, y, slotW, slotH);
      }

      ctx.strokeStyle = borderStyle === 'none' ? palette.border : photoBorderInk;
      ctx.lineWidth = borderStyle === 'bold' ? 4 : borderStyle === 'none' ? 2 : 3;
      ctx.strokeRect(x, y, slotW, slotH);
    }

    // Centered editorial footer matching tall 2x6 reference strip
    const photosBottom = topPad + 3 * slotH + 2 * slotGap; // ~1520
    const footerCenterTop = photosBottom + 48;
    const headlineLine = (customCaption || opts.brandFooter).toUpperCase();
    const subLine = customCaption
      ? `${opts.brandFooter.toUpperCase()}  ·  ${dateStr}`
      : `4×6 DUAL STRIP  ·  ${dateStr}`;

    ctx.textAlign = 'center';
    ctx.fillStyle = palette.text;
    ctx.font = '800 32px "Fraunces", Georgia, serif';
    ctx.fillText(headlineLine, centerX, footerCenterTop + 14, slotW - 12);

    ctx.fillStyle = palette.sub;
    ctx.font = '600 17px "JetBrains Mono", monospace';
    ctx.fillText(subLine, centerX, footerCenterTop + 48, slotW - 12);

    // Optional compact logo & QR neatly centered below title
    const extrasY = footerCenterTop + 72;
    if (eventLogoImg && qrImg) {
      drawLogoContain(ctx, eventLogoImg, centerX - 110, extrasY + 4, 84, 84, 'center');
      const qrSize = 86;
      const qrX = centerX + 24;
      ctx.fillStyle = palette.qrBg;
      ctx.fillRect(qrX - 4, extrasY, qrSize + 8, qrSize + 8);
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(qrX - 4, extrasY, qrSize + 8, qrSize + 8);
      ctx.drawImage(qrImg, qrX, extrasY + 4, qrSize, qrSize);
    } else if (qrImg) {
      const qrSize = 86;
      const qrX = Math.round(centerX - qrSize / 2);
      ctx.fillStyle = palette.qrBg;
      ctx.fillRect(qrX - 4, extrasY, qrSize + 8, qrSize + 8);
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(qrX - 4, extrasY, qrSize + 8, qrSize + 8);
      ctx.drawImage(qrImg, qrX, extrasY + 4, qrSize, qrSize);
    } else if (eventLogoImg) {
      drawLogoContain(ctx, eventLogoImg, centerX - 48, extrasY + 2, 96, 84, 'center');
    }
  }

  return canvas.toDataURL('image/png');
}

export function printImageDirectly(
  imageSrc: string,
  paperSize: '4x6' | 'a4' = '4x6',
  copies = 1
): void {
  const safeCopies = Math.max(1, Math.min(6, Math.round(copies) || 1));
  const isA4 = paperSize === 'a4';
  const pageCss = isA4
    ? '@page { size: A4 portrait; margin: 6mm; }'
    : '@page { size: 4in 6in; margin: 0; }';

  try {
    let printFrame = document.getElementById('cm-print-frame') as HTMLIFrameElement | null;
    if (!printFrame) {
      printFrame = document.createElement('iframe');
      printFrame.id = 'cm-print-frame';
      printFrame.style.cssText =
        'position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0.01;pointer-events:none;border:none;';
      document.body.appendChild(printFrame);
    }

    const frameDoc = printFrame.contentDocument || printFrame.contentWindow?.document;
    if (frameDoc) {
      frameDoc.open();
      frameDoc.write(`<!DOCTYPE html>
<html>
  <head>
    <title>Click Madi Photo Print</title>
    <style>
      ${pageCss}
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        background: #ffffff;
      }
      .sheet {
        display: block;
        width: 100vw;
        height: 100vh;
        object-fit: contain;
        page-break-inside: avoid;
        break-inside: avoid;
        page-break-after: always;
        break-after: page;
      }
      .sheet:last-child {
        page-break-after: auto;
        break-after: auto;
      }
    </style>
  </head>
  <body>
    ${Array.from({ length: safeCopies })
      .map(
        (_, i) =>
          `<img src="${imageSrc}" alt="Print Sheet ${i + 1}" class="sheet" />`
      )
      .join('')}
  </body>
</html>`);
      frameDoc.close();

      const trigger = () => {
        try {
          printFrame?.contentWindow?.focus();
          printFrame?.contentWindow?.print();
        } catch {
          window.print();
        }
      };

      if (imageSrc.startsWith('data:')) {
        setTimeout(trigger, 40);
      } else {
        const img = frameDoc.querySelector('img');
        if (img && !img.complete) {
          img.onload = () => setTimeout(trigger, 40);
          img.onerror = () => window.print();
        } else {
          setTimeout(trigger, 40);
        }
      }
      return;
    }
  } catch (err) {
    console.warn('Iframe print failed, falling back to window.print():', err);
  }

  window.print();
}


interface SharedLayoutAssets {
  palette: (typeof STRIP_THEMES)[StripTheme];
  processedFrames: HTMLCanvasElement[];
  qrImg: HTMLImageElement | null;
  eventLogoImg: HTMLImageElement | null;
  dateStr: string;
  zoom: number;
  customCaption: string;
}

async function prepareLayoutAssets(opts: ComposeOptions): Promise<SharedLayoutAssets> {
  const palette = STRIP_THEMES[opts.stripTheme || 'cream'] || STRIP_THEMES.cream;
  const safePoses = opts.poses.length > 0 ? opts.poses : [];
  const processedFrames = await Promise.all(
    safePoses.map((pose) => process(pose, opts.style, opts.edits))
  );

  let qrImg: HTMLImageElement | null = null;
  if (opts.galleryUrl) {
    try {
      const qrDataUrl = await QRCode.toDataURL(opts.galleryUrl, {
        margin: 1,
        width: 140,
        color: { dark: palette.qrInk, light: palette.qrBg },
      });
      qrImg = await loadImage(qrDataUrl);
    } catch {
      qrImg = null;
    }
  }

  let eventLogoImg: HTMLImageElement | null = null;
  if (opts.eventLogoUrl) {
    try {
      eventLogoImg = await loadImage(opts.eventLogoUrl);
    } catch {
      eventLogoImg = null;
    }
  }

  const dateStr = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  return {
    palette,
    processedFrames,
    qrImg,
    eventLogoImg,
    dateStr,
    zoom: opts.edits?.zoom ?? 1,
    customCaption: opts.edits?.caption?.trim() || '',
  };
}

function drawFooterBar(
  ctx: CanvasRenderingContext2D,
  opts: ComposeOptions,
  assets: SharedLayoutAssets,
  x: number,
  y: number,
  w: number,
  h: number,
  qrSize = 90
): void {
  const { palette, qrImg, eventLogoImg, dateStr, customCaption } = assets;
  const headlineLine = (customCaption || opts.brandFooter).toUpperCase();
  const subLine = customCaption
    ? `${opts.brandFooter.toUpperCase()}  ·  ${dateStr}`
    : `${dateStr}  ·  ${opts.brandName.toUpperCase()}`;

  let leftX = x;
  let maxTextW = w;

  if (qrImg) {
    const qrX = x + w - qrSize;
    const qrY = y + Math.round((h - qrSize) / 2);
    ctx.fillStyle = palette.qrBg;
    ctx.fillRect(qrX - 4, qrY - 4, qrSize + 8, qrSize + 8);
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(qrX - 4, qrY - 4, qrSize + 8, qrSize + 8);
    ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);
    maxTextW -= qrSize + 28;
  }

  if (eventLogoImg) {
    const logoMaxH = Math.min(78, h - 18);
    const logoW = drawLogoContain(
      ctx,
      eventLogoImg,
      leftX,
      y + Math.round((h - logoMaxH) / 2),
      96,
      logoMaxH,
      'left'
    );
    leftX += logoW + 22;
    maxTextW -= logoW + 22;
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = palette.text;
  ctx.font = '700 34px "Fraunces", Georgia, serif';
  ctx.fillText(headlineLine, leftX, y + Math.round(h * 0.44), Math.max(100, maxTextW));

  ctx.fillStyle = palette.sub;
  ctx.font = '500 18px "JetBrains Mono", monospace';
  ctx.fillText(subLine, leftX, y + Math.round(h * 0.74), Math.max(100, maxTextW));
}

async function composeGrid2x2(opts: ComposeOptions): Promise<string> {
  // Exact 4x6 portrait (300 DPI)
  const W = 1200;
  const H = 1800;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const assets = await prepareLayoutAssets(opts);
  const { palette, processedFrames, zoom } = assets;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);
  drawFrameBorder(
    ctx,
    22,
    22,
    W - 44,
    H - 44,
    opts.stripTheme || 'cream',
    palette,
    opts.edits?.borderStyle || 'double'
  );

  const padX = 56;
  const topPad = 92;
  const footerH = 220;
  const gap = 28;
  const gridW = W - padX * 2;
  const cellW = Math.floor((gridW - gap) / 2); // 530 px
  const cellH = Math.floor((H - topPad - footerH - gap - 36) / 2); // ~712 px (flattering portrait 3:4)

  // Minimal editorial top header
  ctx.fillStyle = palette.sub;
  ctx.textAlign = 'center';
  ctx.font = '600 20px "JetBrains Mono", monospace';
  ctx.fillText(`${opts.brandName.toUpperCase()}  ·  4×6 EDITION`, W / 2, 56);

  for (let i = 0; i < 4; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = padX + col * (cellW + gap);
    const y = topPad + row * (cellH + gap);

    ctx.fillStyle = palette.slotBg;
    ctx.fillRect(x, y, cellW, cellH);

    if (processedFrames.length > 0) {
      const frame = processedFrames[i % processedFrames.length];
      drawCover(ctx, frame, x, y, cellW, cellH, zoom);
    }

    if (i === 1) {
      drawStickersInRect(ctx, opts.edits?.stickers, x, y, cellW, cellH);
    }

    ctx.strokeStyle =
      (opts.edits?.borderStyle || 'double') === 'none'
        ? palette.border
        : getFrameInk(opts.stripTheme || 'cream', palette);
    ctx.lineWidth = (opts.edits?.borderStyle || 'double') === 'none' ? 2.5 : 3;
    ctx.strokeRect(x, y, cellW, cellH);
  }

  ctx.strokeStyle = palette.cut;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, H - footerH - 10);
  ctx.lineTo(W - padX, H - footerH - 10);
  ctx.stroke();

  drawFooterBar(ctx, opts, assets, padX, H - footerH + 14, gridW, footerH - 44, 114);
  return canvas.toDataURL('image/png');
}

async function composeHeroPlusStrip(opts: ComposeOptions): Promise<string> {
  // Exact 4x6 portrait (300 DPI): big hero frame on top + 2 side-by-side mini portraits below
  const W = 1200;
  const H = 1800;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const assets = await prepareLayoutAssets(opts);
  const { palette, processedFrames, zoom } = assets;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);
  drawFrameBorder(
    ctx,
    22,
    22,
    W - 44,
    H - 44,
    opts.stripTheme || 'cream',
    palette,
    opts.edits?.borderStyle || 'double'
  );

  const padX = 56;
  const topPad = 60;
  const footerH = 220;
  const gap = 28;
  const contentW = W - padX * 2; // 1088 px
  const heroH = 850; // 1088 / 850 = 1.28:1 (near 4:3 natural frame!)
  const miniW = Math.floor((contentW - gap) / 2); // 530 px
  const miniH = H - topPad - heroH - gap - footerH - 26; // ~616 px

  // Top hero portrait
  ctx.fillStyle = palette.slotBg;
  ctx.fillRect(padX, topPad, contentW, heroH);
  if (processedFrames.length > 0) {
    drawCover(ctx, processedFrames[0], padX, topPad, contentW, heroH, zoom);
  }
  drawStickersInRect(ctx, opts.edits?.stickers, padX, topPad, contentW, heroH);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 3;
  ctx.strokeRect(padX, topPad, contentW, heroH);

  // Bottom side-by-side mini frames
  for (let c = 0; c < 2; c++) {
    const mx = padX + c * (miniW + gap);
    const my = topPad + heroH + gap;
    ctx.fillStyle = palette.slotBg;
    ctx.fillRect(mx, my, miniW, miniH);
    if (processedFrames.length > 0) {
      const idx = Math.min(processedFrames.length - 1, (c + 1) % processedFrames.length);
      drawCover(ctx, processedFrames[idx], mx, my, miniW, miniH, zoom);
    }
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(mx, my, miniW, miniH);
  }

  ctx.strokeStyle = palette.cut;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, H - footerH - 10);
  ctx.lineTo(W - padX, H - footerH - 10);
  ctx.stroke();

  drawFooterBar(ctx, opts, assets, padX, H - footerH + 14, contentW, footerH - 44, 114);
  return canvas.toDataURL('image/png');
}

async function composePolaroidCollage(opts: ComposeOptions): Promise<string> {
  // Exact 4x6 portrait (300 DPI): three staggered instant-film Polaroids vertically
  const W = 1200;
  const H = 1800;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const assets = await prepareLayoutAssets(opts);
  const { palette, processedFrames, zoom, dateStr, customCaption } = assets;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  drawFrameBorder(
    ctx,
    24,
    24,
    W - 48,
    H - 48,
    opts.stripTheme || 'cream',
    palette,
    opts.edits?.borderStyle || 'double'
  );

  const cards = [
    { cx: 430, cy: 365, angle: -0.06, poseIdx: 0, label: '01' },
    { cx: 775, cy: 825, angle: 0.055, poseIdx: 1, label: '02' },
    { cx: 445, cy: 1275, angle: -0.035, poseIdx: 2, label: '03' },
  ];

  const cardW = 540;
  const cardH = 560;
  const borderSide = 28;
  const borderTop = 28;
  const chinH = 98;
  const photoW = cardW - borderSide * 2;
  const photoH = cardH - borderTop - chinH;

  for (const card of cards) {
    ctx.save();
    ctx.translate(card.cx, card.cy);
    ctx.rotate(card.angle);

    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 16;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(-cardW / 2, -cardH / 2, cardW, cardH);

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    ctx.strokeStyle = 'rgba(24,22,20,0.12)';
    ctx.lineWidth = 2;
    ctx.strokeRect(-cardW / 2, -cardH / 2, cardW, cardH);

    const px = -cardW / 2 + borderSide;
    const py = -cardH / 2 + borderTop;
    ctx.fillStyle = '#ECE7DF';
    ctx.fillRect(px, py, photoW, photoH);

    if (processedFrames.length > 0) {
      const frame = processedFrames[card.poseIdx % processedFrames.length];
      drawCover(ctx, frame, px, py, photoW, photoH, zoom);
    }

    if (card.poseIdx === 0) {
      drawStickersInRect(ctx, opts.edits?.stickers, px, py, photoW, photoH);
    }

    ctx.textAlign = 'center';
    if (card.poseIdx === 2) {
      ctx.fillStyle = '#2A2622';
      ctx.font = 'italic 600 26px "Fraunces", Georgia, serif';
      ctx.fillText(customCaption || opts.brandName, 0, cardH / 2 - 42, cardW - 60);
    } else {
      ctx.fillStyle = '#787066';
      ctx.font = '500 17px "JetBrains Mono", monospace';
      ctx.fillText(`POSE ${card.label}  ·  ${dateStr}`, 0, cardH / 2 - 42, cardW - 60);
    }

    ctx.restore();
  }

  drawFooterBar(ctx, opts, assets, 56, H - 196, W - 112, 150, 108);
  return canvas.toDataURL('image/png');
}

async function composeFilmContact(opts: ComposeOptions): Promise<string> {
  // Exact 4x6 portrait (300 DPI): vertical 35mm cinema filmstrip with side sprockets
  const W = 1200;
  const H = 1800;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const assets = await prepareLayoutAssets(opts);
  const { palette, processedFrames, zoom } = assets;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);
  drawFrameBorder(
    ctx,
    22,
    22,
    W - 44,
    H - 44,
    opts.stripTheme || 'cream',
    palette,
    opts.edits?.borderStyle || 'double'
  );

  // Vertical dark cinema film band
  const bandX = 110;
  const bandW = W - bandX * 2; // 980 px
  const bandY = 44;
  const bandH = 1528;
  ctx.fillStyle = '#11100E';
  ctx.fillRect(bandX, bandY, bandW, bandH);

  // Left & right sprocket holes running top-to-bottom
  const holeW = 44;
  const holeH = 54;
  const holeRadius = 10;
  const holePitch = 86;
  ctx.fillStyle = '#FAF8F4';
  const drawRoundRect = (rx: number, ry: number, rw: number, rh: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(rx + r, ry);
    ctx.arcTo(rx + rw, ry, rx + rw, ry + rh, r);
    ctx.arcTo(rx + rw, ry + rh, rx, ry + rh, r);
    ctx.arcTo(rx, ry + rh, rx, ry, r);
    ctx.arcTo(rx, ry, rx + rw, ry, r);
    ctx.closePath();
    ctx.fill();
  };
  for (let hy = bandY + 30; hy < bandY + bandH - 40; hy += holePitch) {
    drawRoundRect(bandX + 26, hy, holeW, holeH, holeRadius);
    drawRoundRect(bandX + bandW - 26 - holeW, hy, holeW, holeH, holeRadius);
  }

  // Subtle film edge amber stamp at top
  ctx.fillStyle = '#D99B38';
  ctx.font = '600 17px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText('CLICK MADI 400TX', bandX + 108, bandY + 46);
  ctx.textAlign = 'right';
  ctx.fillText('35MM  ·  4×6', bandX + bandW - 108, bandY + 46);

  // Three vertically stacked cinema frames (~1.54:1 classic 35mm frame proportion)
  const frameW = 680;
  const frameX = Math.round(bandX + (bandW - frameW) / 2);
  const frameTop = bandY + 72;
  const frameGap = 58;
  const actualFrameH = Math.floor((bandH - 130 - frameGap * 2) / 3);

  for (let i = 0; i < 3; i++) {
    const fy = frameTop + i * (actualFrameH + frameGap);
    ctx.fillStyle = '#1E1C19';
    ctx.fillRect(frameX, fy, frameW, actualFrameH);

    if (processedFrames.length > 0) {
      drawCover(ctx, processedFrames[i % processedFrames.length], frameX, fy, frameW, actualFrameH, zoom);
    }

    if (i === 1) {
      drawStickersInRect(ctx, opts.edits?.stickers, frameX, fy, frameW, actualFrameH);
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(frameX, fy, frameW, actualFrameH);

    ctx.fillStyle = '#D99B38';
    ctx.textAlign = 'center';
    ctx.font = '600 18px "JetBrains Mono", monospace';
    ctx.fillText(`▲ 0${i + 1}A`, frameX + frameW / 2, fy + actualFrameH + 34);
  }

  drawFooterBar(ctx, opts, assets, 64, bandY + bandH + 22, W - 128, H - (bandY + bandH) - 42, 108);
  return canvas.toDataURL('image/png');
}

async function composeSingleFeature(opts: ComposeOptions): Promise<string> {
  // Exact 4x6 portrait (300 DPI): gallery full-frame vertical postcard
  const W = 1200;
  const H = 1800;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const assets = await prepareLayoutAssets(opts);
  const { palette, processedFrames, zoom } = assets;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  const margin = 64;
  const topPad = 70;
  const footerH = 210;
  const photoW = W - margin * 2;
  const photoH = H - topPad - footerH - 28;

  // Outer gallery frame border
  drawFrameBorder(
    ctx,
    24,
    24,
    W - 48,
    H - 48,
    opts.stripTheme || 'cream',
    palette,
    opts.edits?.borderStyle || 'double'
  );

  ctx.fillStyle = palette.slotBg;
  ctx.fillRect(margin, topPad, photoW, photoH);

  if (processedFrames.length > 0) {
    drawCover(ctx, processedFrames[0], margin, topPad, photoW, photoH, zoom);
  }

  drawStickersInRect(ctx, opts.edits?.stickers, margin, topPad, photoW, photoH);

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 3;
  ctx.strokeRect(margin, topPad, photoW, photoH);

  drawFooterBar(ctx, opts, assets, margin, H - footerH + 14, photoW, footerH - 50, 114);
  return canvas.toDataURL('image/png');
}

async function composeNewspaper(opts: ComposeOptions, force4x6 = false): Promise<string> {
  const isExact4x6 = force4x6;
  const W = isExact4x6 ? 1200 : opts.newspaperSize === '6x8' ? 1800 : 1500;
  const H = isExact4x6 ? 1800 : opts.newspaperSize === '6x8' ? 2400 : 2100;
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

  if (opts.eventLogoUrl) {
    try {
      const eventLogoImg = await loadImage(opts.eventLogoUrl);
      drawLogoContain(
        ctx,
        eventLogoImg,
        margin,
        margin + Math.round(6 * scale),
        Math.round(86 * scale),
        Math.round(86 * scale),
        'left'
      );
    } catch {
      // ignore logo load failures
    }
  }

  ctx.fillStyle = '#1C1914';
  ctx.textAlign = 'center';
  ctx.font = `800 ${Math.round(84 * scale)}px "Fraunces", Georgia, serif`;
  ctx.fillText(
    opts.newspaperMasthead.toUpperCase(),
    W / 2,
    margin + Math.round(78 * scale),
    contentW - (opts.eventLogoUrl ? Math.round(180 * scale) : 0)
  );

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
  const photoH = isExact4x6 ? Math.round(1340 * scale) : Math.round(1080 * scale);
  ctx.fillStyle = '#D7CEBC';
  ctx.fillRect(margin, photoTop, contentW, photoH);

  if (opts.poses[0]) {
    const hero = await process(opts.poses[0], 'sepia', opts.edits);
    drawCover(ctx, hero, margin, photoTop, contentW, photoH, opts.edits?.zoom ?? 1);
  }

  drawStickersInRect(ctx, opts.edits?.stickers, margin, photoTop, contentW, photoH);

  ctx.strokeStyle = '#1C1914';
  ctx.lineWidth = Math.round(3 * scale);
  ctx.strokeRect(margin, photoTop, contentW, photoH);

  const captionY = photoTop + photoH + Math.round(34 * scale);
  ctx.textAlign = 'left';
  ctx.font = `600 ${Math.round(19 * scale)}px "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = '#4A4236';
  const customCaption = opts.edits?.caption?.trim();
  ctx.fillText(
    customCaption
      ? `FIG. 1 — ${customCaption.toUpperCase()}`
      : 'FIG. 1 — FRONT PAGE STUDIO PORTRAIT ARCHIVE',
    margin,
    captionY,
    contentW
  );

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

export function generateTestPrintCardDataUrl(
  brandName: string,
  printerLabel = '4×6 Dye-Sub Calibration'
): string {
  const W = 1800;
  const H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#FAF8F4';
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = '#181614';
  ctx.lineWidth = 8;
  ctx.strokeRect(36, 36, W - 72, H - 72);

  // Center cut guide
  ctx.save();
  ctx.strokeStyle = '#999080';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 10]);
  ctx.beginPath();
  ctx.moveTo(W / 2, 56);
  ctx.lineTo(W / 2, H - 56);
  ctx.stroke();
  ctx.restore();

  // Corner registration targets
  const corners: [number, number][] = [
    [90, 90],
    [W - 90, 90],
    [90, H - 90],
    [W - 90, H - 90],
  ];
  for (const [cx, cy] of corners) {
    ctx.strokeStyle = '#181614';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 34, cy);
    ctx.lineTo(cx + 34, cy);
    ctx.moveTo(cx, cy - 34);
    ctx.lineTo(cx, cy + 34);
    ctx.stroke();
  }

  ctx.fillStyle = '#181614';
  ctx.textAlign = 'center';
  ctx.font = '800 68px "Fraunces", Georgia, serif';
  ctx.fillText(brandName.toUpperCase(), W / 2, 230);

  ctx.font = '600 32px "JetBrains Mono", monospace';
  ctx.fillStyle = '#554E43';
  ctx.fillText('PRINTER TEST & CALIBRATION CARD', W / 2, 290);

  const swatches = [
    { label: 'CYAN', color: '#00AEEF' },
    { label: 'MAGENTA', color: '#EC008C' },
    { label: 'YELLOW', color: '#FFF200' },
    { label: 'KEY / BLK', color: '#181614' },
    { label: 'GOLD', color: '#C5A059' },
    { label: 'ROSE', color: '#C88D9A' },
  ];
  const barW = 220;
  const gap = 28;
  const startX = (W - (swatches.length * barW + (swatches.length - 1) * gap)) / 2;
  swatches.forEach((s, i) => {
    const x = startX + i * (barW + gap);
    ctx.fillStyle = s.color;
    ctx.fillRect(x, 380, barW, 240);
    ctx.strokeStyle = '#181614';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, 380, barW, 240);
    ctx.fillStyle = '#181614';
    ctx.font = '600 22px "JetBrains Mono", monospace';
    ctx.fillText(s.label, x + barW / 2, 658);
  });

  // Grayscale step wedge
  const steps = 10;
  const stepW = 140;
  const gsStartX = (W - steps * stepW) / 2;
  for (let i = 0; i < steps; i++) {
    const v = Math.round((i / (steps - 1)) * 255);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(gsStartX + i * stepW, 730, stepW, 130);
  }
  ctx.strokeStyle = '#181614';
  ctx.lineWidth = 2;
  ctx.strokeRect(gsStartX, 730, steps * stepW, 130);

  ctx.fillStyle = '#181614';
  ctx.font = '600 28px "JetBrains Mono", monospace';
  ctx.fillText(printerLabel, W / 2, 955);

  ctx.fillStyle = '#6B6459';
  ctx.font = '500 24px "JetBrains Mono", monospace';
  ctx.fillText(`PRINTED: ${new Date().toLocaleString('en-IN')}`, W / 2, 1005);
  ctx.fillText('4×6 BORDERLESS · 300 DPI · OK', W / 2, 1050);

  return canvas.toDataURL('image/png');
}


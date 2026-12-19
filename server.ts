import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import dotenv from 'dotenv';
import QRCode from 'qrcode';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_KIOSK_SETTINGS,
  getSessionPriceAndSheets,
  type AnalyticsReport,
  type BoothDevice,
  type CouponCode,
  type CouponDiscountType,
  type KioskSession,
  type KioskSettings,
  type LiveKioskTelemetry,
  type PaymentMethod,
  type PaymentRecord,
  type PhotoStyle,
  type PrintFormat,
  type PrintJobRecord,
  type RemoteCommand,
  type RemoteCommandType,
  type SessionStatus,
  type StripQuantity,
} from './src/lib/kioskTypes.ts';
import {
  diagnoseRazorpayConnection,
  getPaymentGateway,
  getRazorpayPublicKeyId,
  isRazorpayConfigured,
  normalizeUpiVpa,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayPaymentLinkSignature,
  verifyRazorpaySignature,
} from './src/server/paymentGateway.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const IMAGES_DIR = path.join(DATA_DIR, 'images');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const STORE_BACKUP_PATH = path.join(DATA_DIR, 'store.json.bak');
const BOOTH_COOKIE_NAME = 'cm_booth_session';
const ADMIN_COOKIE_NAME = 'cm_admin_session';
const BOOT_AUTH_SECRET = crypto.randomBytes(32).toString('hex');
let boothLockEpoch = 1;
let pendingRemoteUnlockUntil = 0;
let remoteWatchCamera = false;

interface ActivityLogItem {
  id: string;
  type: string;
  message: string;
  sessionId?: string;
  createdAt: string;
}

interface PersistedStore {
  settings: KioskSettings;
  adminPasscodeHash?: string;
  adminSecret?: string;
  eventLogoFile?: string | null;
  eventLogoUpdatedAt?: string | null;
  sessions: KioskSession[];
  payments: PaymentRecord[];
  coupons: CouponCode[];
  printJobs: PrintJobRecord[];
  booths: BoothDevice[];
  activity: ActivityLogItem[];
}

function ensureStorageDirs(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(IMAGES_DIR)) {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
  }
}

function loadStore(): PersistedStore {
  ensureStorageDirs();
  if (!fs.existsSync(STORE_PATH)) {
    const initial: PersistedStore = {
      settings: { ...DEFAULT_KIOSK_SETTINGS },
      adminSecret: crypto.randomBytes(32).toString('hex'),
      eventLogoFile: null,
      eventLogoUpdatedAt: null,
      sessions: [],
      payments: [],
      coupons: [],
      printJobs: [],
      booths: [],
      activity: [],
    };
    writeJsonAtomicSync(STORE_PATH, initial);
    return initial;
  }

  const parseStoreFile = (filePath: string): PersistedStore | null => {
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      if (!raw.trim()) return null;
      const parsed = JSON.parse(raw) as Partial<PersistedStore>;
      if (!parsed || typeof parsed !== 'object') return null;
      const mergedSettings: KioskSettings = {
        ...DEFAULT_KIOSK_SETTINGS,
        ...(parsed.settings || {}),
        prices: {
          ...DEFAULT_KIOSK_SETTINGS.prices,
          ...(parsed.settings?.prices || {}),
        },
      };
      const allowedGateways = ['mock', 'upi_direct', 'razorpay'] as const;
      if (!allowedGateways.includes(mergedSettings.paymentGateway)) {
        mergedSettings.paymentGateway = 'mock';
      }
      const adminSecret =
        typeof parsed.adminSecret === 'string' && parsed.adminSecret.length >= 32
          ? parsed.adminSecret
          : crypto.randomBytes(32).toString('hex');
      return {
        settings: mergedSettings,
        adminPasscodeHash: parsed.adminPasscodeHash,
        adminSecret,
        eventLogoFile: typeof parsed.eventLogoFile === 'string' ? parsed.eventLogoFile : null,
        eventLogoUpdatedAt:
          typeof parsed.eventLogoUpdatedAt === 'string' ? parsed.eventLogoUpdatedAt : null,
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        payments: Array.isArray(parsed.payments) ? parsed.payments : [],
        coupons: Array.isArray(parsed.coupons) ? parsed.coupons : [],
        printJobs: Array.isArray(parsed.printJobs) ? parsed.printJobs : [],
        booths: Array.isArray(parsed.booths) ? parsed.booths : [],
        activity: Array.isArray(parsed.activity) ? parsed.activity : [],
      };
    } catch {
      return null;
    }
  };

  const primary = parseStoreFile(STORE_PATH);
  if (primary) {
    return primary;
  }

  // Automatic crash recovery from rolling backup if primary store.json is corrupt
  if (fs.existsSync(STORE_BACKUP_PATH)) {
    const recovered = parseStoreFile(STORE_BACKUP_PATH);
    if (recovered) {
      console.warn('[ClickMadi] Recovered store from backup after primary store read failure.');
      try {
        writeJsonAtomicSync(STORE_PATH, recovered);
      } catch {
        // continue with recovered in-memory state
      }
      return recovered;
    }
  }

  return {
    settings: { ...DEFAULT_KIOSK_SETTINGS },
    adminSecret: crypto.randomBytes(32).toString('hex'),
    eventLogoFile: null,
    eventLogoUpdatedAt: null,
    sessions: [],
    payments: [],
    coupons: [],
    printJobs: [],
    booths: [],
    activity: [],
  };
}

let store: PersistedStore = loadStore();
const TOKEN_SECRET =
  process.env.SESSION_SECRET || store.adminSecret || crypto.randomBytes(32).toString('hex');

const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILURES = 12;
const authFailureBuckets = new Map<string, number[]>();

function getClientKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function isAuthRateLimited(req: Request): boolean {
  const key = getClientKey(req);
  const cutoff = Date.now() - AUTH_WINDOW_MS;
  const recent = (authFailureBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length > 0) {
    authFailureBuckets.set(key, recent);
  } else {
    authFailureBuckets.delete(key);
  }
  return recent.length >= AUTH_MAX_FAILURES;
}

function recordAuthFailure(req: Request): void {
  const key = getClientKey(req);
  const cutoff = Date.now() - AUTH_WINDOW_MS;
  const recent = (authFailureBuckets.get(key) || []).filter((ts) => ts > cutoff);
  recent.push(Date.now());
  authFailureBuckets.set(key, recent);
}

function clearAuthFailures(req: Request): void {
  authFailureBuckets.delete(getClientKey(req));
}

function writeJsonAtomicSync(targetPath: string, data: unknown): void {
  ensureStorageDirs();
  const payload = JSON.stringify(data);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmpPath, 'w', 0o600);
  try {
    fs.writeFileSync(fd, payload, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  // Keep previous valid store as rolling backup before atomic replace
  if (targetPath === STORE_PATH && fs.existsSync(STORE_PATH)) {
    try {
      const stat = fs.statSync(STORE_PATH);
      if (stat.size > 2) {
        fs.copyFileSync(STORE_PATH, STORE_BACKUP_PATH);
      }
    } catch {
      // ignore backup copy failure so primary atomic rename still proceeds
    }
  }
  fs.renameSync(tmpPath, targetPath);
}

let pendingStoreSaveTimer: ReturnType<typeof setTimeout> | null = null;
let storeDirty = false;

function saveStore(): void {
  if (pendingStoreSaveTimer) {
    clearTimeout(pendingStoreSaveTimer);
    pendingStoreSaveTimer = null;
  }
  storeDirty = false;
  try {
    writeJsonAtomicSync(STORE_PATH, store);
  } catch (err) {
    console.error('[ClickMadi] Atomic store save failed:', err);
  }
}

function saveStoreSoon(delayMs = 250): void {
  storeDirty = true;
  if (pendingStoreSaveTimer) return;
  pendingStoreSaveTimer = setTimeout(() => {
    pendingStoreSaveTimer = null;
    if (storeDirty) {
      saveStore();
    }
  }, delayMs);
}

const flushOnShutdown = () => {
  if (storeDirty) {
    saveStore();
  }
};
process.once('SIGINT', () => {
  flushOnShutdown();
  process.exit(0);
});
process.once('SIGTERM', () => {
  flushOnShutdown();
  process.exit(0);
});

function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyScryptHash(passcode: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(passcode, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function verifyEnvOrClaimedAdminPasscode(passcode: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    const a = Buffer.from(passcode, 'utf-8');
    const b = Buffer.from(envPass, 'utf-8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (store.adminPasscodeHash) {
    return verifyScryptHash(passcode, store.adminPasscodeHash);
  }
  return false;
}

function signAdminToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      iat: Date.now(),
      exp: Date.now() + 12 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', TOKEN_SECRET)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig, 'utf-8');
  const b = Buffer.from(expectedSig, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      exp?: number;
    };
    return typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function verifyOperatorPin(pin: string): boolean {
  if (!store.settings.operatorPin) return true;
  const a = Buffer.from(pin.trim(), 'utf-8');
  const b = Buffer.from(store.settings.operatorPin, 'utf-8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isAdminAuthenticated(req: Request): boolean {
  const auth = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/.exec(auth);
  if (match && verifyAdminToken(match[1])) {
    return true;
  }
  const cookies = parseCookies(req);
  const adminCookie = cookies[ADMIN_COOKIE_NAME];
  if (adminCookie && verifyAdminToken(adminCookie)) {
    return true;
  }
  return false;
}

function setAdminSessionCookie(req: Request, res: Response, token: string | null): void {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const isHttps =
    req.secure ||
    (typeof forwardedProto === 'string' && forwardedProto.split(',')[0].trim() === 'https');
  const parts = [
    `${ADMIN_COOKIE_NAME}=${token ? encodeURIComponent(token) : ''}`,
    'Path=/',
    'HttpOnly',
    token ? 'Max-Age=43200' : 'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/.exec(auth);
  if (match && verifyAdminToken(match[1])) {
    next();
    return;
  }
  const cookies = parseCookies(req);
  const adminCookie = cookies[ADMIN_COOKIE_NAME];
  if (adminCookie && verifyAdminToken(adminCookie)) {
    const method = req.method.toUpperCase();
    const isStateChanging =
      method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    if (isStateChanging && !isValidCookieOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin' });
      return;
    }
    next();
    return;
  }
  res.status(401).json({ error: 'Admin authentication required' });
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function signBoothCookieToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'booth',
      epoch: boothLockEpoch,
      iat: Date.now(),
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', BOOT_AUTH_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyBoothCookieToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', BOOT_AUTH_SECRET)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig, 'utf-8');
  const b = Buffer.from(expectedSig, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      role?: string;
      epoch?: number;
    };
    return parsed.role === 'booth' && parsed.epoch === boothLockEpoch;
  } catch {
    return false;
  }
}

function setBoothSessionCookie(req: Request, res: Response, token: string | null): void {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const isHttps =
    req.secure ||
    (typeof forwardedProto === 'string' && forwardedProto.split(',')[0].trim() === 'https');
  const parts = [
    `${BOOTH_COOKIE_NAME}=${token ? encodeURIComponent(token) : ''}`,
    'Path=/',
    'HttpOnly',
  ];
  if (!token) {
    parts.push('Max-Age=0');
  }
  if (isHttps) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function isValidCookieOrigin(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'ClickMadi') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  const forwardedHost = req.headers['x-forwarded-host'];
  const expectedHost =
    typeof forwardedHost === 'string' && forwardedHost.trim()
      ? forwardedHost.split(',')[0].trim()
      : req.get('host') || '';
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host === expectedHost;
  } catch {
    return false;
  }
}

function isBoothAuthenticated(req: Request): boolean {
  const cookies = parseCookies(req);
  const boothToken = cookies[BOOTH_COOKIE_NAME];
  if (boothToken && verifyBoothCookieToken(boothToken)) return true;
  const auth = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/.exec(auth);
  if (match && verifyAdminToken(match[1])) return true;
  return false;
}

function requireBoothOrAdminAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isBoothAuthenticated(req)) {
    res.status(401).json({ error: 'Booth login required' });
    return;
  }
  const method = req.method.toUpperCase();
  const isStateChanging =
    method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
  const hasBearer = /^Bearer\s+.+$/.test(req.headers.authorization || '');
  if (isStateChanging && !hasBearer && !isValidCookieOrigin(req)) {
    res.status(403).json({ error: 'Invalid request origin' });
    return;
  }
  next();
}

function resolveEventLogoPath(filename: string | null | undefined): string | null {
  if (!filename || !/^event-logo\.(png|jpg|webp)$/i.test(filename)) return null;
  const resolved = path.resolve(IMAGES_DIR, filename);
  if (!resolved.startsWith(IMAGES_DIR + path.sep)) return null;
  return fs.existsSync(resolved) ? resolved : null;
}

function getEventLogoMime(filePath: string): string {
  if (filePath.endsWith('.jpg')) return 'image/jpeg';
  if (filePath.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

function resolveBoomerangPath(token: string): string | null {
  if (!/^[a-f0-9]+$/i.test(token)) return null;
  const resolved = path.resolve(IMAGES_DIR, `${token}-boomerang.gif`);
  if (!resolved.startsWith(IMAGES_DIR + path.sep)) return null;
  return resolved;
}

function publicSettings(settings: KioskSettings) {
  const { operatorPin, ...rest } = settings;
  const hasEventLogo = Boolean(resolveEventLogoPath(store.eventLogoFile));
  return {
    ...rest,
    hasPin: Boolean(operatorPin && operatorPin.length > 0),
    razorpayConfigured: isRazorpayConfigured(),
    remoteWatchCamera,
    hasEventLogo,
    eventLogoUpdatedAt: hasEventLogo ? store.eventLogoUpdatedAt || null : null,
  };
}

function resolveImagePath(token: string): string | null {
  if (!/^[a-f0-9]+$/i.test(token)) return null;
  const resolved = path.resolve(IMAGES_DIR, `${token}.png`);
  if (!resolved.startsWith(IMAGES_DIR + path.sep)) return null;
  return resolved;
}

function resolveBtsImagePath(
  token: string,
  index: number,
  ext: 'jpg' | 'png' | 'webp' = 'jpg'
): string | null {
  if (!/^[a-f0-9]+$/i.test(token)) return null;
  if (!Number.isInteger(index) || index < 0 || index >= 12) return null;
  const safeExt = ext === 'png' || ext === 'webp' ? ext : 'jpg';
  const resolved = path.resolve(IMAGES_DIR, `${token}-bts-${index}.${safeExt}`);
  if (!resolved.startsWith(IMAGES_DIR + path.sep)) return null;
  return resolved;
}

function findBtsFile(
  token: string,
  index: number
): { filePath: string; ext: 'jpg' | 'png' | 'webp'; mime: string } | null {
  const candidates: Array<{ ext: 'jpg' | 'png' | 'webp'; mime: string }> = [
    { ext: 'jpg', mime: 'image/jpeg' },
    { ext: 'png', mime: 'image/png' },
    { ext: 'webp', mime: 'image/webp' },
  ];
  for (const c of candidates) {
    const p = resolveBtsImagePath(token, index, c.ext);
    if (p && fs.existsSync(p)) {
      return { filePath: p, ext: c.ext, mime: c.mime };
    }
  }
  return null;
}

function findBtsFiles(token: string, maxCount = 12): Array<{ index: number; filePath: string; ext: 'jpg' | 'png' | 'webp'; mime: string }> {
  const results: Array<{ index: number; filePath: string; ext: 'jpg' | 'png' | 'webp'; mime: string }> = [];
  for (let i = 0; i < maxCount; i++) {
    const found = findBtsFile(token, i);
    if (found) results.push({ index: i, ...found });
  }
  return results;
}

function deleteSessionImages(token: string): void {
  const mainPath = resolveImagePath(token);
  if (mainPath && fs.existsSync(mainPath)) {
    try {
      fs.unlinkSync(mainPath);
    } catch {
      // ignore
    }
  }
  const gifPath = resolveBoomerangPath(token);
  if (gifPath && fs.existsSync(gifPath)) {
    try {
      fs.unlinkSync(gifPath);
    } catch {
      // ignore
    }
  }
  for (const bts of findBtsFiles(token)) {
    try {
      fs.unlinkSync(bts.filePath);
    } catch {
      // ignore
    }
  }
}

function sanitizeBoothId(raw: unknown): string {
  if (typeof raw !== 'string') return 'booth-1';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  return cleaned || 'booth-1';
}

function normalizeCouponCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
}

function computeCouponDiscount(
  coupon: CouponCode,
  amountInr: number
): { discountInr: number; finalInr: number } {
  const safeAmount = Math.max(0, Math.round(amountInr));
  let discountInr = 0;
  if (coupon.type === 'free') {
    discountInr = safeAmount;
  } else if (coupon.type === 'percent') {
    const pct = Math.max(0, Math.min(100, Number(coupon.value) || 0));
    discountInr = Math.round((safeAmount * pct) / 100);
  } else {
    discountInr = Math.round(Math.max(0, Number(coupon.value) || 0));
  }
  discountInr = Math.min(safeAmount, discountInr);
  return { discountInr, finalInr: Math.max(0, safeAmount - discountInr) };
}

function inferPaymentMethod(payment: PaymentRecord): PaymentMethod {
  if (payment.paymentMethod) return payment.paymentMethod;
  if (payment.amountInr <= 0 && payment.couponCode) return 'coupon';
  if (payment.amountInr <= 0) return 'free';
  if (payment.gatewayPaymentId?.startsWith('cash_')) return 'cash';
  if (payment.gateway === 'razorpay') return 'razorpay';
  if (payment.gateway === 'upi_direct') return 'upi_direct';
  return 'mock';
}

function buildAnalyticsReport(tzShiftMs: number): AnalyticsReport {
  const toLocalDate = (iso: string) => new Date(new Date(iso).getTime() + tzShiftMs);
  const toLocalKey = (iso: string) => toLocalDate(iso).toISOString().slice(0, 10);

  const dayMap = new Map<string, { date: string; label: string; revenueInr: number; prints: number }>();
  const nowShifted = Date.now() + tzShiftMs;
  for (let i = 6; i >= 0; i--) {
    const d = new Date(nowShifted - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
    dayMap.set(key, { date: key, label, revenueInr: 0, prints: 0 });
  }

  const hourCounts = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  const formatSplit = { strips: 0, newspaper: 0 };

  for (const s of store.sessions) {
    if (s.status === 'printed') {
      if (s.format === 'newspaper') formatSplit.newspaper += 1;
      else formatSplit.strips += 1;
      const dayEntry = dayMap.get(toLocalKey(s.createdAt));
      if (dayEntry) dayEntry.prints += 1;
    }
    if (s.status === 'printed' || s.status === 'paid' || s.status === 'capturing') {
      const hr = toLocalDate(s.createdAt).getUTCHours();
      if (hr >= 0 && hr < 24) hourCounts[hr].count += 1;
    }
  }

  const methodTotals = new Map<PaymentMethod, { count: number; revenueInr: number }>();
  let grossInr = 0;

  for (const p of store.payments) {
    if (p.status !== 'paid') continue;
    const method = inferPaymentMethod(p);
    const prev = methodTotals.get(method) || { count: 0, revenueInr: 0 };
    prev.count += 1;
    prev.revenueInr += p.amountInr;
    methodTotals.set(method, prev);
    grossInr += p.amountInr;

    const dayEntry = dayMap.get(toLocalKey(p.paidAt || p.createdAt));
    if (dayEntry) dayEntry.revenueInr += p.amountInr;
  }

  const methodBreakdown = Array.from(methodTotals.entries())
    .map(([method, stats]) => ({ method, count: stats.count, revenueInr: stats.revenueInr }))
    .sort((a, b) => b.revenueInr - a.revenueInr || b.count - a.count);

  const gstPercent = Math.max(0, Math.min(50, Number(store.settings.gstPercent) || 0));
  const taxableInr =
    gstPercent > 0 ? Math.round((grossInr / (1 + gstPercent / 100)) * 100) / 100 : grossInr;
  const gstInr = Math.round((grossInr - taxableInr) * 100) / 100;

  return {
    last7Days: Array.from(dayMap.values()),
    formatSplit,
    peakHours: hourCounts,
    methodBreakdown,
    gstSummary: {
      grossInr,
      taxableInr,
      gstInr,
      gstPercent,
      gstin: store.settings.gstin || '',
    },
  };
}

function validateLanPrinterHost(rawHost: string): { host: string } | { error: string } {
  const sanitizedHost = rawHost
    .trim()
    .replace(/^ipps?:\/\//i, '')
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split(':')[0]
    .trim();
  const isIpv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(sanitizedHost);
  const isMdns = /^[a-z0-9-]+\.local$/i.test(sanitizedHost);
  const blockedHost =
    !sanitizedHost ||
    sanitizedHost.startsWith('127.') ||
    sanitizedHost.startsWith('169.254.') ||
    sanitizedHost === '0.0.0.0' ||
    sanitizedHost.toLowerCase() === 'localhost';
  if (blockedHost || (!isIpv4 && !isMdns)) {
    return { error: 'Enter a valid LAN IPv4 address (e.g. 192.168.1.50) or .local hostname.' };
  }
  if (isIpv4) {
    const octets = sanitizedHost.split('.').map(Number);
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return { error: 'Invalid IPv4 address.' };
    }
    const isPrivate =
      octets[0] === 10 ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168);
    if (!isPrivate) {
      return { error: 'Only local LAN printer addresses (192.168.x.x, 10.x.x.x, 172.16–31.x.x, or .local) are allowed.' };
    }
  }
  return { host: sanitizedHost };
}

function probeTcpPort(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try {
      socket.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Authoritative Live Telemetry & SSE Subscribers
let liveTelemetry: LiveKioskTelemetry = {
  online: false,
  lastSeen: new Date().toISOString(),
  screen: 'ATTRACT',
  activeSessionId: null,
  pendingAmountInr: null,
  format: null,
  quantity: null,
  style: null,
  poseIndex: 0,
  poseTotal: 0,
  cameraStatus: 'idle',
  cameraError: null,
  cameraMonitorActive: false,
  liveFrameDataUrl: null,
  retakeUsed: false,
  outOfService: store.settings.outOfService,
};

const kioskSseClients = new Set<Response>();
const adminSseClients = new Set<Response>();
const appLockSseClients = new Set<Response>();

function broadcastSse(clients: Set<Response>, event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

function pushActivity(type: string, message: string, sessionId?: string): void {
  const item: ActivityLogItem = {
    id: crypto.randomUUID(),
    type,
    message,
    sessionId,
    createdAt: new Date().toISOString(),
  };
  store.activity.unshift(item);
  if (store.activity.length > 200) {
    store.activity = store.activity.slice(0, 200);
  }
  broadcastSse(adminSseClients, 'activity', item);
}

function sendRemoteCommandToKiosk(
  type: RemoteCommandType,
  payload?: Record<string, unknown>
): RemoteCommand {
  const cmd: RemoteCommand = {
    id: crypto.randomUUID(),
    type,
    payload,
    issuedAt: new Date().toISOString(),
  };
  broadcastSse(kioskSseClients, 'command', cmd);
  return cmd;
}

function markPaymentPaid(
  payment: PaymentRecord,
  gatewayPaymentId: string,
  source: string,
  paymentMethod?: PaymentMethod
): { session: KioskSession | undefined; latePayment: boolean } {
  const session = store.sessions.find((s) => s.id === payment.sessionId);
  if (
    payment.status === 'paid' ||
    payment.status === 'needs_refund' ||
    payment.status === 'refunded'
  ) {
    return { session, latePayment: payment.status === 'needs_refund' };
  }

  const nowIso = new Date().toISOString();
  const GRACE_MS = 5 * 60 * 1000;
  const expiresAtMs = new Date(payment.expiresAt).getTime();
  const pastGrace = expiresAtMs + GRACE_MS <= Date.now();
  const isCancelledOrClosed =
    session?.status === 'cancelled' ||
    session?.status === 'printed' ||
    session?.status === 'refunded';

  const isExpired =
    source === 'sandbox_late' ||
    isCancelledOrClosed ||
    pastGrace;

  if (isExpired) {
    payment.status = 'needs_refund';
    payment.gatewayPaymentId = gatewayPaymentId;
    payment.paidAt = nowIso;
    if (session) {
      session.status = 'needs_refund';
      session.updatedAt = nowIso;
      session.events.push({
        id: crypto.randomUUID(),
        type: 'late_payment_needs_refund',
        payload: { gatewayPaymentId, source },
        createdAt: nowIso,
      });
    }
    saveStore();
    pushActivity(
      'payment_warning',
      `Late payment ₹${payment.amountInr} flagged for refund (${source})`,
      payment.sessionId
    );
    broadcastSse(adminSseClients, 'payment_update', { payment, session });
    return { session, latePayment: true };
  }

  payment.status = 'paid';
  payment.gatewayPaymentId = gatewayPaymentId;
  payment.paymentMethod = paymentMethod || inferPaymentMethod(payment);
  payment.paidAt = nowIso;

  if (session) {
    session.status = 'paid';
    session.updatedAt = nowIso;
    session.events.push({
      id: crypto.randomUUID(),
      type: 'payment_confirmed',
      payload: {
        amountInr: payment.amountInr,
        gatewayPaymentId,
        source,
        paymentMethod: payment.paymentMethod,
      },
      createdAt: nowIso,
    });
  }
  saveStore();
  pushActivity(
    'payment_paid',
    `Payment confirmed: ₹${payment.amountInr} via ${payment.gateway} (${source})`,
    payment.sessionId
  );
  broadcastSse(adminSseClients, 'payment_update', { payment, session });
  sendRemoteCommandToKiosk('CONFIRM_PAYMENT', { sessionId: payment.sessionId });
  if (payment.gateway === 'razorpay' && payment.orderId.startsWith('qr_') && isRazorpayConfigured()) {
    void getPaymentGateway('razorpay').closeQrCode?.(payment.orderId);
  }
  return { session, latePayment: false };
}

function purgeExpiredImagesAndOrders(): void {
  const now = Date.now();
  let changed = false;

  for (const session of store.sessions) {
    if ((session.hasImage || session.hasBoomerang) && new Date(session.expiresAt).getTime() <= now) {
      deleteSessionImages(session.galleryToken);
      session.hasImage = false;
      session.hasBoomerang = false;
      session.btsCount = 0;
      changed = true;
    }
  }

  for (const payment of store.payments) {
    if (payment.status === 'pending' && new Date(payment.expiresAt).getTime() <= now) {
      payment.status = 'expired';
      if (payment.gateway === 'razorpay' && isRazorpayConfigured()) {
        void getPaymentGateway('razorpay').closeQrCode?.(payment.orderId);
      }
      const session = store.sessions.find((s) => s.id === payment.sessionId);
      if (session && session.status === 'awaiting_payment') {
        session.status = 'expired';
        session.updatedAt = new Date().toISOString();
        session.events.push({
          id: crypto.randomUUID(),
          type: 'payment_expired',
          createdAt: session.updatedAt,
        });
        broadcastSse(adminSseClients, 'payment_update', { payment, session });
      }
      changed = true;
    }
  }

  // Mark kiosk offline if no heartbeat for 15s
  if (liveTelemetry.online && now - new Date(liveTelemetry.lastSeen).getTime() > 15000) {
    liveTelemetry = { ...liveTelemetry, online: false };
    broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
  }
  for (const booth of store.booths) {
    if (booth.online && now - new Date(booth.lastSeen).getTime() > 15000) {
      booth.online = false;
    }
  }

  if (changed) {
    saveStore();
  }
}

function getPublicOrigin(req: Request): string {
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    return process.env.APP_URL.replace(/\/$/, '');
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto =
    typeof forwardedProto === 'string' && forwardedProto.trim()
      ? forwardedProto.split(',')[0].trim()
      : req.protocol;
  return `${proto}://${req.get('host')}`;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  // Private application headers: block search indexing, hide referrer leakage, enforce strict MIME handling
  app.use((req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
    res.setHeader(
      'Referrer-Policy',
      req.path.startsWith('/pay/') ? 'strict-origin-when-cross-origin' : 'no-referrer'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Permissions-Policy', 'camera=(self), fullscreen=(self)');
    if (req.path.startsWith('/api/') && !req.path.startsWith('/api/gallery/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.get('/robots.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send('User-agent: *\nDisallow: /\n');
  });

  // Android APK direct download endpoints
  app.get(
    ['/api/download/apk', '/download/clickmadi.apk', '/ClickMadi-Kiosk.apk', '/clickmadi.apk'],
    (_req, res) => {
      const candidates = [
        path.resolve(process.cwd(), 'public', 'ClickMadi-Kiosk.apk'),
        path.resolve(process.cwd(), 'public', 'download', 'clickmadi.apk'),
        path.resolve(process.cwd(), 'android', 'bin', 'ClickMadi-Kiosk.apk'),
      ];
      const apkPath = candidates.find((p) => fs.existsSync(p));
      if (!apkPath) {
        res.status(404).json({ error: 'APK file not found. Run bash scripts/build-apk.sh to build.' });
        return;
      }
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="ClickMadi-Kiosk.apk"');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(apkPath);
    }
  );

  // Windows 10/11 App Package (.zip) — pure Edge/Chrome desktop app launcher with auto-granted camera permissions
  app.get(['/api/download/windows-kiosk', '/download/ClickMadi-Windows-App.zip'], (req, res) => {
    const rawHost = String(req.get('x-forwarded-host') || req.get('host') || 'localhost:3000').trim();
    const safeHost = /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHost) ? rawHost : 'localhost:3000';
    const protoHeader = String(req.get('x-forwarded-proto') || '').toLowerCase();
    const safeProto = req.secure || protoHeader.includes('https') || !safeHost.startsWith('localhost') ? 'https' : 'http';
    const targetUrl = `${safeProto}://${safeHost}/`;
    const originUrl = `${safeProto}://${safeHost}`;

    const cmdContent = [
      '@echo off',
      'title Click Madi Photo Booth Kiosk',
      `set "KIOSK_URL=${targetUrl}"`,
      `set "KIOSK_ORIGIN=${originUrl}"`,
      'set "PROFILE_DIR=%LOCALAPPDATA%\\ClickMadiKioskApp"',
      '',
      'if not exist "%PROFILE_DIR%\\Default" mkdir "%PROFILE_DIR%\\Default" >nul 2>&1',
      'if not exist "%PROFILE_DIR%\\Default\\Preferences" (',
      '  > "%PROFILE_DIR%\\Default\\Preferences" echo {"profile":{"default_content_setting_values":{"media_stream_camera":1,"media_stream_mic":1,"notifications":2},"content_settings":{"exceptions":{"media_stream_camera":{"%KIOSK_ORIGIN%,*":{"setting":1}}}}}}',
      ')',
      '',
      'set "COMMON_FLAGS=--start-fullscreen --kiosk-printing --use-fake-ui-for-media-stream --no-first-run --no-default-browser-check --disable-pinch --overscroll-history-navigation=0 --autoplay-policy=no-user-gesture-required"',
      '',
      'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" (',
      '  start "" "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%KIOSK_URL%" --user-data-dir="%PROFILE_DIR%" %COMMON_FLAGS%',
      '  exit /b 0',
      ')',
      'if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" (',
      '  start "" "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%KIOSK_URL%" --user-data-dir="%PROFILE_DIR%" %COMMON_FLAGS%',
      '  exit /b 0',
      ')',
      'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --app="%KIOSK_URL%" --user-data-dir="%PROFILE_DIR%" %COMMON_FLAGS%',
      '  exit /b 0',
      ')',
      'if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" --app="%KIOSK_URL%" --user-data-dir="%PROFILE_DIR%" %COMMON_FLAGS%',
      '  exit /b 0',
      ')',
      'if exist "%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe" (',
      '  start "" "%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe" --app="%KIOSK_URL%" --user-data-dir="%PROFILE_DIR%" %COMMON_FLAGS%',
      '  exit /b 0',
      ')',
      'echo Microsoft Edge or Google Chrome is required to run Click Madi Kiosk.',
      'pause',
      '',
    ].join('\r\n');

    const readmeContent = [
      'Click Madi Photo Booth Kiosk — Windows 10 / 11',
      '===========================================',
      '',
      '1. Right-click this ZIP -> Extract All... to a folder (or Desktop).',
      '2. Plug in your USB or Wi-Fi printer and set it as Windows Default Printer',
      '   (with 4x6 or A4 saved in Printing Preferences).',
      '3. Double-click "Click Madi Kiosk.cmd" to launch full-screen touch booth mode.',
      '   (If Windows SmartScreen asks once: click "More info" -> "Run anyway".)',
      '4. Tapping Save & Print sends the photo straight to your Windows Default Printer',
      '   in 1 click with zero popups!',
      '5. Camera Trouble on Windows?',
      '   Open Windows Settings -> Privacy & security -> Camera and ensure',
      '   "Camera access" and "Let desktop apps access your camera" are turned ON.',
      '6. To close the booth anytime: press Alt + F4 (or F11 to toggle fullscreen).',
      '',
    ].join('\r\n');

    const files = [
      { name: 'Click Madi Kiosk.cmd', data: Buffer.from(cmdContent, 'utf8') },
      { name: 'README.txt', data: Buffer.from(readmeContent, 'utf8') },
    ];

    const localParts: Buffer[] = [];
    const cdParts: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
      const nameBuf = Buffer.from(file.name, 'utf8');
      const crc = zlib.crc32(file.data) >>> 0;

      const localHeader = Buffer.alloc(30 + nameBuf.length);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);
      localHeader.writeUInt16LE(0x0800, 6);
      localHeader.writeUInt16LE(0, 8);
      localHeader.writeUInt32LE(0, 10);
      localHeader.writeUInt32LE(crc, 14);
      localHeader.writeUInt32LE(file.data.length, 18);
      localHeader.writeUInt32LE(file.data.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28);
      nameBuf.copy(localHeader, 30);

      localParts.push(localHeader, file.data);

      const cdHeader = Buffer.alloc(46 + nameBuf.length);
      cdHeader.writeUInt32LE(0x02014b50, 0);
      cdHeader.writeUInt16LE(20, 4);
      cdHeader.writeUInt16LE(20, 6);
      cdHeader.writeUInt16LE(0x0800, 8);
      cdHeader.writeUInt16LE(0, 10);
      cdHeader.writeUInt32LE(0, 12);
      cdHeader.writeUInt32LE(crc, 16);
      cdHeader.writeUInt32LE(file.data.length, 20);
      cdHeader.writeUInt32LE(file.data.length, 24);
      cdHeader.writeUInt16LE(nameBuf.length, 28);
      cdHeader.writeUInt16LE(0, 30);
      cdHeader.writeUInt16LE(0, 32);
      cdHeader.writeUInt16LE(0, 34);
      cdHeader.writeUInt16LE(0, 36);
      cdHeader.writeUInt32LE(0, 38);
      cdHeader.writeUInt32LE(offset, 42);
      nameBuf.copy(cdHeader, 46);

      cdParts.push(cdHeader);
      offset += localHeader.length + file.data.length;
    }

    const cdBuffer = Buffer.concat(cdParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cdBuffer.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    const zipBuffer = Buffer.concat([...localParts, cdBuffer, eocd]);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="ClickMadi-Windows-App.zip"');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.send(zipBuffer);
  });

  // Android Trusted Web Activity (TWA / APK) verification endpoint
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const packageName = (process.env.ANDROID_PACKAGE_NAME || 'com.clickmadi.kiosk').trim();
    const fingerprintsRaw = (process.env.ANDROID_SHA256_CERT || '').trim();
    const fingerprints = fingerprintsRaw
      ? fingerprintsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : ['9B:71:B1:10:3E:08:F2:A4:FF:A9:E4:2F:9D:48:2A:B6:96:FA:9C:07:6C:70:70:2F:37:FC:8D:67:52:E4:80:D6'];

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: packageName,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ]);
  });

  // Razorpay webhook needs raw body for HMAC verification
  app.post(
    '/api/v1/webhooks/payment',
    express.raw({ type: 'application/json' }),
    (req, res) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
      const signature =
        typeof req.headers['x-razorpay-signature'] === 'string'
          ? req.headers['x-razorpay-signature']
          : '';

      if (!verifyRazorpaySignature(rawBody, signature)) {
        res.status(401).json({ error: 'Invalid webhook signature' });
        return;
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawBody.toString('utf-8')) as Record<string, unknown>;
      } catch {
        res.status(400).json({ error: 'Invalid JSON payload' });
        return;
      }

      const eventName = typeof payload.event === 'string' ? payload.event : '';
      if (
        eventName !== 'qr_code.credited' &&
        eventName !== 'payment.captured' &&
        eventName !== 'payment_link.paid' &&
        eventName !== 'order.paid'
      ) {
        res.json({ ok: true, ignored: eventName });
        return;
      }

      const payloadObj = (payload.payload || {}) as Record<string, Record<string, Record<string, unknown>>>;
      const paymentEntity = payloadObj.payment?.entity;
      const qrEntity = payloadObj.qr_code?.entity;
      const plinkEntity = payloadObj.payment_link?.entity;
      const orderEntity = payloadObj.order?.entity;

      const gatewayPaymentId = typeof paymentEntity?.id === 'string' ? paymentEntity.id : '';
      const qrId =
        (typeof qrEntity?.id === 'string' && qrEntity.id) ||
        (typeof plinkEntity?.id === 'string' && plinkEntity.id) ||
        (typeof orderEntity?.id === 'string' && orderEntity.id) ||
        (typeof paymentEntity?.order_id === 'string' ? paymentEntity.order_id : '') ||
        (typeof paymentEntity?.qr_code_id === 'string' ? paymentEntity.qr_code_id : '');
      const amountPaise =
        typeof paymentEntity?.amount === 'number'
          ? paymentEntity.amount
          : typeof qrEntity?.payments_amount_received === 'number'
            ? qrEntity.payments_amount_received
            : typeof plinkEntity?.amount_paid === 'number'
              ? plinkEntity.amount_paid
              : typeof orderEntity?.amount_paid === 'number'
                ? orderEntity.amount_paid
                : 0;

      if (!gatewayPaymentId) {
        res.status(400).json({ error: 'Missing payment id' });
        return;
      }

      // Idempotency check
      const existingByGatewayId = store.payments.find(
        (p) => p.gatewayPaymentId === gatewayPaymentId
      );
      if (existingByGatewayId) {
        res.json({ ok: true, idempotent: true });
        return;
      }

      const notes = (
        paymentEntity?.notes ||
        qrEntity?.notes ||
        plinkEntity?.notes ||
        orderEntity?.notes ||
        {}
      ) as Record<string, unknown>;
      const sessionIdFromNotes = typeof notes.session_id === 'string' ? notes.session_id : '';
      // Prefer exact order/QR/link ID match first, then fall back to the newest matching session payment
      const payment =
        (qrId ? store.payments.find((p) => p.orderId === qrId) : undefined) ||
        (sessionIdFromNotes
          ? store.payments.find(
              (p) => p.sessionId === sessionIdFromNotes && p.status === 'pending'
            ) || store.payments.find((p) => p.sessionId === sessionIdFromNotes)
          : undefined);

      if (!payment) {
        res.status(404).json({ error: 'Matching payment order not found' });
        return;
      }

      if (amountPaise > 0 && Math.round(payment.amountInr * 100) !== amountPaise) {
        pushActivity(
          'payment_mismatch',
          `Webhook amount mismatch: expected ₹${payment.amountInr}, got ₹${amountPaise / 100}`,
          payment.sessionId
        );
        saveStoreSoon();
        res.status(400).json({ error: 'Amount mismatch' });
        return;
      }

      markPaymentPaid(payment, gatewayPaymentId, 'razorpay_webhook');
      res.json({ ok: true });
    }
  );

  app.use(express.json({ limit: '30mb' }));

  setInterval(purgeExpiredImagesAndOrders, 10000);
  purgeExpiredImagesAndOrders();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  // --- Private Application One-Time Login (resets on switch-off / restart / lock) ---
  app.get('/api/app/auth-status', (req, res) => {
    const envManaged = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const needsSetup = !envManaged && !store.adminPasscodeHash;
    res.json({
      authenticated: isBoothAuthenticated(req),
      needsSetup,
      envManaged,
      privateApp: true,
      brandName: store.settings.brandName,
      remoteUnlockReady: Date.now() < pendingRemoteUnlockUntil,
    });
  });

  app.get('/api/app/lock-events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    appLockSseClients.add(res);
    if (Date.now() < pendingRemoteUnlockUntil) {
      res.write(`event: unlock\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    }

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      appLockSseClients.delete(res);
    });
  });

  app.post('/api/app/claim-remote-unlock', (req, res) => {
    if (!isValidCookieOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin' });
      return;
    }
    if (Date.now() >= pendingRemoteUnlockUntil) {
      res.status(403).json({ error: 'No pending remote unlock' });
      return;
    }
    pendingRemoteUnlockUntil = 0;
    store.settings.kioskLocked = true;
    saveStore();
    setBoothSessionCookie(req, res, signBoothCookieToken());
    pushActivity('app_unlocked', 'Private booth turned ON remotely (kiosk screen locked)');
    res.json({ ok: true });
  });

  app.post('/api/app/bootstrap', (req, res) => {
    if (!isValidCookieOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin' });
      return;
    }
    if (process.env.ADMIN_PASSCODE?.trim() || store.adminPasscodeHash) {
      res.status(409).json({ error: 'App passcode already configured' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 4) {
      res.status(400).json({ error: 'Passcode must be at least 4 characters' });
      return;
    }
    store.adminPasscodeHash = hashPasscode(passcode);
    store.settings.kioskLocked = true;
    saveStore();
    setBoothSessionCookie(req, res, signBoothCookieToken());
    pushActivity('app_unlocked', 'Private booth passcode claimed and kiosk locked to screen');
    res.json({ ok: true });
  });

  app.post('/api/app/login', (req, res) => {
    if (!isValidCookieOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin' });
      return;
    }
    if (isAuthRateLimited(req)) {
      res.status(429).json({ error: 'Too many failed attempts. Try again in 5 minutes.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!verifyEnvOrClaimedAdminPasscode(passcode)) {
      recordAuthFailure(req);
      res.status(401).json({ error: 'Invalid passcode' });
      return;
    }
    clearAuthFailures(req);
    pendingRemoteUnlockUntil = 0;
    store.settings.kioskLocked = true;
    saveStore();
    setBoothSessionCookie(req, res, signBoothCookieToken());
    pushActivity('app_unlocked', 'Private booth unlocked in fixed kiosk mode');
    res.json({ ok: true });
  });

  app.post('/api/app/logout', requireBoothOrAdminAuth, (req, res) => {
    boothLockEpoch += 1;
    pendingRemoteUnlockUntil = 0;
    remoteWatchCamera = false;
    setBoothSessionCookie(req, res, null);
    liveTelemetry = {
      ...liveTelemetry,
      online: false,
      screen: 'ATTRACT',
      activeSessionId: null,
      pendingAmountInr: null,
      cameraStatus: 'idle',
      cameraError: null,
      cameraMonitorActive: false,
      liveFrameDataUrl: null,
    };
    sendRemoteCommandToKiosk('LOCK_BOOTH');
    broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
    pushActivity('booth_locked', 'Booth switched off / locked (re-login required)');
    res.json({ ok: true });
  });

  app.get('/api/config', requireBoothOrAdminAuth, (_req, res) => {
    res.json(publicSettings(store.settings));
  });

  app.get('/api/event-logo', (_req, res) => {
    const logoPath = resolveEventLogoPath(store.eventLogoFile);
    if (!logoPath) {
      res.status(404).send('No event logo uploaded');
      return;
    }
    res.setHeader('Content-Type', getEventLogoMime(logoPath));
    res.setHeader('Cache-Control', 'public, max-age=300');
    fs.createReadStream(logoPath).pipe(res);
  });

  // --- Kiosk Tablet Real-Time Endpoints ---
  app.get('/api/realtime/kiosk', requireBoothOrAdminAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    kioskSseClients.add(res);
    res.write(`event: config\ndata: ${JSON.stringify(publicSettings(store.settings))}\n\n`);

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      kioskSseClients.delete(res);
    });
  });

  app.post('/api/kiosk/telemetry', requireBoothOrAdminAuth, (req, res) => {
    const body = req.body as Partial<LiveKioskTelemetry>;
    const frame =
      typeof body.liveFrameDataUrl === 'string' &&
      /^data:image\/(jpeg|png|webp);base64,/.test(body.liveFrameDataUrl) &&
      body.liveFrameDataUrl.length < 450000
        ? body.liveFrameDataUrl
        : body.liveFrameDataUrl === null
          ? null
          : liveTelemetry.liveFrameDataUrl;

    const cameraError =
      body.cameraError === null
        ? null
        : typeof body.cameraError === 'string'
          ? body.cameraError.slice(0, 180)
          : liveTelemetry.cameraError;

    const boothId = sanitizeBoothId(body.boothId);
    const nowIso = new Date().toISOString();
    const screen = body.screen || liveTelemetry.screen;
    let boothRecord = store.booths.find((b) => b.id === boothId);
    if (!boothRecord) {
      boothRecord = {
        id: boothId,
        label: `Booth ${store.booths.length + 1}`,
        online: true,
        lastSeen: nowIso,
        screen,
      };
      store.booths.push(boothRecord);
      if (store.booths.length > 20) {
        store.booths = store.booths.slice(-20);
      }
      saveStoreSoon(500);
    } else {
      boothRecord.online = true;
      boothRecord.lastSeen = nowIso;
      boothRecord.screen = screen;
    }
    if (typeof (body as { appVersion?: unknown }).appVersion === 'string') {
      boothRecord.appVersion = ((body as { appVersion?: string }).appVersion || '').slice(0, 32);
    }

    liveTelemetry = {
      online: true,
      lastSeen: nowIso,
      boothId,
      screen,
      activeSessionId:
        body.activeSessionId !== undefined ? body.activeSessionId : liveTelemetry.activeSessionId,
      pendingAmountInr:
        body.pendingAmountInr !== undefined
          ? body.pendingAmountInr
          : body.screen && body.screen !== 'PAYMENT'
            ? null
            : liveTelemetry.pendingAmountInr,
      format: body.format !== undefined ? body.format : liveTelemetry.format,
      quantity: body.quantity !== undefined ? body.quantity : liveTelemetry.quantity,
      style: body.style !== undefined ? body.style : liveTelemetry.style,
      poseIndex: typeof body.poseIndex === 'number' ? body.poseIndex : liveTelemetry.poseIndex,
      poseTotal: typeof body.poseTotal === 'number' ? body.poseTotal : liveTelemetry.poseTotal,
      cameraStatus: body.cameraStatus || liveTelemetry.cameraStatus,
      cameraError: body.cameraStatus === 'live' || body.cameraStatus === 'simulated' ? null : cameraError,
      cameraMonitorActive:
        typeof body.cameraMonitorActive === 'boolean'
          ? body.cameraMonitorActive
          : liveTelemetry.cameraMonitorActive,
      liveFrameDataUrl: frame,
      retakeUsed: typeof body.retakeUsed === 'boolean' ? body.retakeUsed : liveTelemetry.retakeUsed,
      outOfService: store.settings.outOfService,
    };

    broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
    res.json({ ok: true, config: publicSettings(store.settings) });
  });

  // --- Remote Admin Authentication ---
  app.get('/api/admin/auth-status', (req, res) => {
    const envManaged = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const needsSetup = !envManaged && !store.adminPasscodeHash;
    res.json({
      authenticated: isAdminAuthenticated(req),
      needsSetup,
      envManaged,
      privateApp: true,
    });
  });

  app.post('/api/admin/bootstrap', (req, res) => {
    if (process.env.ADMIN_PASSCODE?.trim() || store.adminPasscodeHash) {
      res.status(409).json({ error: 'Admin passcode already configured' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 4) {
      res.status(400).json({ error: 'Passcode must be at least 4 characters' });
      return;
    }
    store.adminPasscodeHash = hashPasscode(passcode);
    saveStore();
    const token = signAdminToken();
    setAdminSessionCookie(req, res, token);
    pushActivity('admin_setup', 'Remote operator passcode claimed');
    res.json({ token });
  });

  app.post('/api/admin/login', (req, res) => {
    if (isAuthRateLimited(req)) {
      res.status(429).json({ error: 'Too many failed attempts. Try again in 5 minutes.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!verifyEnvOrClaimedAdminPasscode(passcode)) {
      recordAuthFailure(req);
      res.status(401).json({ error: 'Invalid operator passcode' });
      return;
    }
    clearAuthFailures(req);
    const token = signAdminToken();
    setAdminSessionCookie(req, res, token);
    res.json({ token });
  });

  app.post('/api/admin/logout', (req, res) => {
    setAdminSessionCookie(req, res, null);
    res.json({ ok: true });
  });

  // --- Protected Remote Admin SSE & Control Routes ---
  app.get('/api/realtime/admin', requireAdminAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    adminSseClients.add(res);
    res.write(
      `event: init\ndata: ${JSON.stringify({
        telemetry: liveTelemetry,
        config: publicSettings(store.settings),
        activity: store.activity.slice(0, 40),
      })}\n\n`
    );

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      adminSseClients.delete(res);
    });
  });

  app.get('/api/admin/overview', requireAdminAuth, (req, res) => {
    const rawTzOffset = Number(req.query.tzOffset);
    const tzShiftMs = Number.isFinite(rawTzOffset) && Math.abs(rawTzOffset) <= 840 ? -rawTzOffset * 60 * 1000 : 0;
    const toLocalKey = (iso: string) => new Date(new Date(iso).getTime() + tzShiftMs).toISOString().slice(0, 10);
    const todayKey = toLocalKey(new Date().toISOString());

    const todaySessions = store.sessions.filter((s) => toLocalKey(s.createdAt) === todayKey);
    const printedToday = todaySessions.filter((s) => s.status === 'printed');
    const paidPayments = store.payments.filter((p) => p.status === 'paid');
    const todayRevenueInr = paidPayments
      .filter((p) => toLocalKey(p.paidAt || p.createdAt) === todayKey)
      .reduce((acc, p) => acc + p.amountInr, 0);
    const totalRevenueInr = paidPayments.reduce((acc, p) => acc + p.amountInr, 0);

    res.json({
      telemetry: liveTelemetry,
      config: publicSettings(store.settings),
      sessions: store.sessions,
      payments: store.payments,
      coupons: store.coupons,
      printJobs: store.printJobs.slice(0, 60),
      booths: store.booths,
      analytics: buildAnalyticsReport(tzShiftMs),
      activity: store.activity.slice(0, 60),
      summary: {
        totalSessions: store.sessions.length,
        todayCount: printedToday.length,
        totalSheetsPrinted: store.sessions
          .filter((s) => s.status === 'printed')
          .reduce((acc, s) => acc + s.sheetsCount, 0),
        todayRevenueInr,
        totalRevenueInr,
        pendingRefundsCount: store.payments.filter((p) => p.status === 'needs_refund').length,
        mediaRemaining: store.settings.mediaRemaining,
        mediaCapacity: store.settings.mediaCapacity,
      },
    });
  });

  app.post('/api/admin/command', requireAdminAuth, (req, res) => {
    const type = req.body?.type as RemoteCommandType;
    const payload = (req.body?.payload || {}) as Record<string, unknown>;
    const allowed: RemoteCommandType[] = [
      'RESET_TO_ATTRACT',
      'START_FREE_SESSION',
      'START_CUSTOM_SESSION',
      'CONFIRM_PAYMENT',
      'TRIGGER_SNAP',
      'TRIGGER_RETAKE',
      'FORCE_PRINT',
      'REPRINT_SESSION',
      'TEST_PRINT',
      'SET_OUT_OF_SERVICE',
      'SET_ANNOUNCEMENT',
      'TOGGLE_CAMERA_MONITOR',
      'LOCK_BOOTH',
      'UNLOCK_BOOTH',
      'ENTER_KIOSK',
      'EXIT_KIOSK',
      'RELOAD_CONFIG',
    ];
    if (!allowed.includes(type)) {
      res.status(400).json({ error: 'Unsupported command' });
      return;
    }

    if (
      (type === 'START_FREE_SESSION' || type === 'START_CUSTOM_SESSION') &&
      store.settings.outOfService
    ) {
      store.settings.outOfService = false;
      liveTelemetry.outOfService = false;
      saveStore();
      broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
    }

    if (type === 'SET_OUT_OF_SERVICE') {
      store.settings.outOfService = Boolean(payload.outOfService);
      if (typeof payload.message === 'string' && payload.message.trim()) {
        store.settings.outOfServiceMessage = payload.message.trim();
      }
      liveTelemetry.outOfService = store.settings.outOfService;
      saveStore();
      broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
    }

    if (type === 'SET_ANNOUNCEMENT') {
      store.settings.announcement =
        typeof payload.announcement === 'string' ? payload.announcement.trim().slice(0, 140) : '';
      saveStore();
      broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    }

    if (type === 'TOGGLE_CAMERA_MONITOR') {
      remoteWatchCamera =
        typeof payload.enabled === 'boolean' ? payload.enabled : !remoteWatchCamera;
      liveTelemetry.cameraMonitorActive = remoteWatchCamera;
      if (!remoteWatchCamera) {
        liveTelemetry.cameraError = null;
        if (liveTelemetry.screen !== 'CAPTURE' && liveTelemetry.screen !== 'PREVIEW') {
          liveTelemetry.liveFrameDataUrl = null;
        }
      }
      broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
    }

    if (type === 'LOCK_BOOTH') {
      boothLockEpoch += 1;
      pendingRemoteUnlockUntil = 0;
      remoteWatchCamera = false;
      liveTelemetry = {
        ...liveTelemetry,
        online: false,
        screen: 'ATTRACT',
        activeSessionId: null,
        cameraStatus: 'idle',
        cameraError: null,
        cameraMonitorActive: false,
        liveFrameDataUrl: null,
      };
      broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
    }

    if (type === 'UNLOCK_BOOTH') {
      store.settings.kioskLocked = true;
      saveStore();
      pendingRemoteUnlockUntil = Date.now() + 45_000;
      broadcastSse(appLockSseClients, 'unlock', { ok: true });
      broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
      pushActivity('remote_command', 'Turn Booth ON armed (booth will unlock in kiosk mode)');
      res.json({
        ok: true,
        command: {
          id: crypto.randomUUID(),
          type,
          issuedAt: new Date().toISOString(),
        },
      });
      return;
    }

    if (type === 'ENTER_KIOSK' || type === 'EXIT_KIOSK') {
      const locked = type === 'ENTER_KIOSK';
      store.settings.kioskLocked = locked;
      saveStore();
      broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
      broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
      const cmd = sendRemoteCommandToKiosk(type);
      pushActivity(
        'remote_command',
        locked ? 'Admin locked booth to fixed kiosk screen' : 'Admin exited kiosk screen lock'
      );
      res.json({ ok: true, command: cmd, config: publicSettings(store.settings) });
      return;
    }

    if (type === 'CONFIRM_PAYMENT') {
      const sid = typeof payload.sessionId === 'string' ? payload.sessionId : '';
      const isCash = payload.method === 'cash';
      const payment =
        (sid
          ? store.payments.find((p) => p.sessionId === sid && p.status === 'pending')
          : undefined) || store.payments.find((p) => p.status === 'pending');
      if (!payment) {
        res.status(404).json({ ok: false, error: 'No pending payment found to approve.' });
        return;
      }
      const prefix = isCash ? 'cash_' : 'remote_';
      markPaymentPaid(
        payment,
        `${prefix}${crypto.randomBytes(4).toString('hex')}`,
        isCash ? 'cash_override' : 'remote_operator',
        isCash ? 'cash' : undefined
      );
      pushActivity(
        'remote_command',
        isCash
          ? `Cash received approved (₹${payment.amountInr})`
          : `Remote operator confirmed payment`
      );
      res.json({
        ok: true,
        command: {
          id: crypto.randomUUID(),
          type,
          payload,
          issuedAt: new Date().toISOString(),
        },
      });
      return;
    }

    if (type === 'REPRINT_SESSION') {
      const requestedToken =
        typeof payload.galleryToken === 'string' ? payload.galleryToken.trim() : '';
      const targetSession = requestedToken
        ? store.sessions.find((s) => s.galleryToken === requestedToken && s.hasImage)
        : store.sessions.find((s) => s.hasImage);
      if (!targetSession) {
        res.status(404).json({ error: 'No saved photo available to reprint' });
        return;
      }
      const cmd = sendRemoteCommandToKiosk('REPRINT_SESSION', {
        galleryToken: targetSession.galleryToken,
        format: targetSession.format,
      });
      pushActivity(
        'remote_command',
        `Remote reprint triggered (${targetSession.format})`,
        targetSession.id
      );
      res.json({ ok: true, command: cmd });
      return;
    }

    const cmd = sendRemoteCommandToKiosk(type, payload);
    pushActivity('remote_command', `Remote operator sent: ${type}`);
    res.json({ ok: true, command: cmd });
  });

  app.put('/api/admin/remote-config', requireAdminAuth, (req, res) => {
    const patch = (req.body?.settings ?? req.body ?? {}) as Partial<KioskSettings>;
    const validationErr = validatePaymentPatch(patch);
    if (validationErr) {
      res.status(400).json({ error: validationErr });
      return;
    }
    const prevGateway = store.settings.paymentGateway;
    applySettingsPatch(patch);
    const nextGateway = store.settings.paymentGateway;
    broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    if (prevGateway !== nextGateway) {
      const label =
        nextGateway === 'razorpay'
          ? 'Razorpay UPI QR'
          : nextGateway === 'upi_direct'
            ? 'Direct UPI VPA'
            : 'Sandbox Test Mode';
      pushActivity('config_updated', `Payment method locked to ${label} by Admin`);
    } else {
      pushActivity('config_updated', 'Booth configuration updated remotely');
    }
    res.json(publicSettings(store.settings));
  });

  app.post('/api/admin/remote-reset-media', requireAdminAuth, (_req, res) => {
    store.settings.mediaRemaining = store.settings.mediaCapacity;
    saveStore();
    broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    pushActivity('media_reset', `Media counter reset to ${store.settings.mediaCapacity} sheets`);
    res.json(publicSettings(store.settings));
  });

  app.post('/api/admin/clear-data', requireAdminAuth, (req, res) => {
    const scope = req.body?.scope === 'all' ? 'all' : 'test_and_expired';

    if (scope === 'all') {
      store.sessions = [];
      store.payments = [];
      store.activity = [];
      liveTelemetry.activeSessionId = null;
      liveTelemetry.pendingAmountInr = null;

      try {
        if (fs.existsSync(IMAGES_DIR)) {
          for (const file of fs.readdirSync(IMAGES_DIR)) {
            if (/\.(png|jpe?g|webp|gif)$/i.test(file) && !/^event-logo\./i.test(file)) {
              fs.unlinkSync(path.join(IMAGES_DIR, file));
            }
          }
        }
      } catch {
        // ignore cleanup error
      }

      saveStore();
      pushActivity('data_cleared', 'Cleared all session & payment history');
      broadcastSse(adminSseClients, 'session_update', { cleared: true });
      broadcastSse(adminSseClients, 'payment_update', { cleared: true });
      broadcastSse(adminSseClients, 'telemetry', liveTelemetry);
      res.json({ ok: true, scope, remainingSessions: 0, remainingPayments: 0 });
      return;
    }

    const beforeSessions = store.sessions.length;
    const beforePayments = store.payments.length;

    const mockSessionIds = new Set(
      store.payments.filter((p) => p.gateway === 'mock').map((p) => p.sessionId)
    );

    store.sessions = store.sessions.filter((s) => {
      if (mockSessionIds.has(s.id)) return false;
      if ((s.status === 'expired' || s.status === 'cancelled') && !s.hasImage) return false;
      return true;
    });

    const keptSessionIds = new Set(store.sessions.map((s) => s.id));

    store.payments = store.payments.filter((p) => {
      if (p.gateway === 'mock') return false;
      if (p.status === 'expired') return false;
      if (!keptSessionIds.has(p.sessionId) && p.status !== 'paid' && p.status !== 'refunded' && p.status !== 'needs_refund') {
        return false;
      }
      return true;
    });

    store.activity = store.activity.filter((item) => {
      if (item.type === 'payment_error') return false;
      if (/sandbox/i.test(item.message)) return false;
      if (item.sessionId && !keptSessionIds.has(item.sessionId)) return false;
      return true;
    });

    // Clean orphaned image files (main prints and BTS captures) not belonging to any kept session
    const activeTokens = new Set(
      store.sessions.filter((s) => s.hasImage).map((s) => s.galleryToken.toLowerCase())
    );
    try {
      if (fs.existsSync(IMAGES_DIR)) {
        for (const file of fs.readdirSync(IMAGES_DIR)) {
          if (/^event-logo\./i.test(file)) continue;
          if (!/\.(png|jpe?g|webp|gif)$/i.test(file)) continue;
          const tokenMatch = /^([a-f0-9]+)(?:-bts-\d+|-boomerang)?\.(?:png|jpe?g|webp|gif)$/i.exec(file);
          if (!tokenMatch || !activeTokens.has(tokenMatch[1].toLowerCase())) {
            fs.unlinkSync(path.join(IMAGES_DIR, file));
          }
        }
      }
    } catch {
      // ignore cleanup error
    }

    saveStore();
    const removedCount =
      beforeSessions - store.sessions.length + (beforePayments - store.payments.length);
    pushActivity(
      'data_cleared',
      `Cleaned ${removedCount} test/expired record${removedCount === 1 ? '' : 's'}`
    );
    broadcastSse(adminSseClients, 'session_update', { cleared: true });
    broadcastSse(adminSseClients, 'payment_update', { cleared: true });
    res.json({
      ok: true,
      scope,
      removedCount,
      remainingSessions: store.sessions.length,
      remainingPayments: store.payments.length,
    });
  });

  // Admin-only endpoint to exit or re-enter fixed kiosk mode (requires Admin session or Admin passcode)
  app.post('/api/admin/kiosk-mode', (req, res) => {
    const action = req.body?.action === 'enter' ? 'enter' : req.body?.action === 'exit' ? 'exit' : null;
    if (!action) {
      res.status(400).json({ error: 'Invalid action' });
      return;
    }
    const adminAuthed = isAdminAuthenticated(req);
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!adminAuthed && isAuthRateLimited(req)) {
      res.status(429).json({ error: 'Too many failed attempts. Try again in 5 minutes.' });
      return;
    }
    const authorized =
      adminAuthed || (passcode.length > 0 && verifyEnvOrClaimedAdminPasscode(passcode));
    if (!authorized) {
      if (passcode.length > 0) recordAuthFailure(req);
      res.status(401).json({ error: 'Admin portal passcode required to change kiosk lock.' });
      return;
    }
    clearAuthFailures(req);
    const locked = action === 'enter';
    store.settings.kioskLocked = locked;
    saveStore();
    broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    sendRemoteCommandToKiosk(locked ? 'ENTER_KIOSK' : 'EXIT_KIOSK');
    pushActivity(
      'remote_command',
      locked ? 'Admin locked booth to fixed kiosk screen' : 'Admin exited kiosk screen lock'
    );
    res.json({ ok: true, kioskLocked: locked, config: publicSettings(store.settings) });
  });

  app.post('/api/admin/razorpay-test', requireAdminAuth, async (_req, res) => {
    const result = await diagnoseRazorpayConnection();
    res.json(result);
  });

  app.post('/api/admin/payments/:id/confirm', requireAdminAuth, (req, res) => {
    const payment = store.payments.find((p) => p.id === req.params.id);
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    if (payment.status === 'paid') {
      res.json({ ok: true, payment });
      return;
    }
    const result = markPaymentPaid(
      payment,
      `manual_${crypto.randomBytes(4).toString('hex')}`,
      'remote_admin_approval'
    );
    res.json({ ok: true, payment, ...result });
  });

  app.post('/api/admin/payments/:id/simulate-test', requireAdminAuth, (req, res) => {
    const payment = store.payments.find((p) => p.id === req.params.id);
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    const scenario = typeof req.body?.scenario === 'string' ? req.body.scenario : 'success';
    if (scenario === 'late') {
      payment.expiresAt = new Date(Date.now() - 1000).toISOString();
    }
    const result = markPaymentPaid(
      payment,
      `sandbox_${crypto.randomBytes(4).toString('hex')}`,
      `sandbox_${scenario}`
    );
    res.json({ ok: true, payment, ...result });
  });

  app.post('/api/admin/payments/:id/refund', requireAdminAuth, async (req, res) => {
    const payment = store.payments.find((p) => p.id === req.params.id);
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : 'Refunded by operator';

    if (payment.gateway === 'razorpay' && payment.gatewayPaymentId && isRazorpayConfigured()) {
      const adapter = getPaymentGateway('razorpay');
      if (adapter.refundPayment) {
        const result = await adapter.refundPayment(payment.gatewayPaymentId, payment.amountInr, note);
        if (!result.ok) {
          res.status(502).json({ error: result.error || 'Razorpay refund failed' });
          return;
        }
      }
    }

    payment.status = 'refunded';
    payment.refundNote = note;
    payment.refundedAt = new Date().toISOString();

    const session = store.sessions.find((s) => s.id === payment.sessionId);
    if (session) {
      session.status = 'refunded';
      session.updatedAt = payment.refundedAt;
      session.events.push({
        id: crypto.randomUUID(),
        type: 'payment_refunded',
        payload: { note },
        createdAt: payment.refundedAt,
      });
    }
    saveStore();
    pushActivity('payment_refunded', `Refunded ₹${payment.amountInr}: ${note}`, payment.sessionId);
    broadcastSse(adminSseClients, 'payment_update', { payment, session });
    res.json({ ok: true, payment, session });
  });

  // --- Event Branding Logo Upload ---
  app.post('/api/admin/event-logo', requireAdminAuth, (req, res) => {
    const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Upload a PNG, JPG, or WebP image logo.' });
      return;
    }
    const rawFmt = match[1].toLowerCase();
    const ext = rawFmt === 'jpeg' || rawFmt === 'jpg' ? 'jpg' : rawFmt === 'webp' ? 'webp' : 'png';
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length === 0 || buf.length > 2 * 1024 * 1024) {
      res.status(400).json({ error: 'Logo image must be under 2 MB.' });
      return;
    }
    ensureStorageDirs();
    for (const old of ['event-logo.png', 'event-logo.jpg', 'event-logo.webp']) {
      const p = path.resolve(IMAGES_DIR, old);
      if (p.startsWith(IMAGES_DIR + path.sep) && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
    const filename = `event-logo.${ext}`;
    const targetPath = path.resolve(IMAGES_DIR, filename);
    if (!targetPath.startsWith(IMAGES_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid logo path.' });
      return;
    }
    fs.writeFileSync(targetPath, buf);
    store.eventLogoFile = filename;
    store.eventLogoUpdatedAt = new Date().toISOString();
    store.settings.eventLogoEnabled = true;
    saveStore();
    broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    pushActivity('config_updated', 'Uploaded custom event logo');
    res.json({ ok: true, config: publicSettings(store.settings) });
  });

  app.delete('/api/admin/event-logo', requireAdminAuth, (_req, res) => {
    for (const old of ['event-logo.png', 'event-logo.jpg', 'event-logo.webp']) {
      const p = path.resolve(IMAGES_DIR, old);
      if (p.startsWith(IMAGES_DIR + path.sep) && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
    store.eventLogoFile = null;
    store.eventLogoUpdatedAt = null;
    store.settings.eventLogoEnabled = false;
    saveStore();
    broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    pushActivity('config_updated', 'Removed custom event logo');
    res.json({ ok: true, config: publicSettings(store.settings) });
  });

  // --- Promo Codes & Coupons (Admin CRUD + Guest Validation) ---
  app.get('/api/admin/coupons', requireAdminAuth, (_req, res) => {
    res.json({ coupons: store.coupons });
  });

  app.post('/api/admin/coupons', requireAdminAuth, (req, res) => {
    const code = normalizeCouponCode(req.body?.code);
    if (code.length < 3) {
      res.status(400).json({ error: 'Coupon code must be at least 3 letters/numbers.' });
      return;
    }
    if (store.coupons.some((c) => c.code === code)) {
      res.status(409).json({ error: `Coupon code "${code}" already exists.` });
      return;
    }
    const rawType = req.body?.type;
    const type: CouponDiscountType =
      rawType === 'percent' || rawType === 'flat' ? rawType : 'free';
    const rawValue = Number(req.body?.value);
    const value =
      type === 'free'
        ? 100
        : type === 'percent'
          ? Math.max(1, Math.min(100, Math.round(rawValue || 0)))
          : Math.max(1, Math.min(10000, Math.round(rawValue || 0)));
    const maxUsesRaw = Number(req.body?.maxUses);
    const maxUses =
      Number.isFinite(maxUsesRaw) && maxUsesRaw > 0 ? Math.min(100000, Math.round(maxUsesRaw)) : null;

    const coupon: CouponCode = {
      id: crypto.randomUUID(),
      code,
      type,
      value,
      maxUses,
      usedCount: 0,
      active: req.body?.active !== false,
      note: typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 80) : undefined,
      createdAt: new Date().toISOString(),
    };
    store.coupons.unshift(coupon);
    saveStore();
    pushActivity('coupon_created', `Created promo code ${coupon.code}`);
    res.status(201).json({ coupon, coupons: store.coupons });
  });

  app.patch('/api/admin/coupons/:id', requireAdminAuth, (req, res) => {
    const coupon = store.coupons.find((c) => c.id === req.params.id);
    if (!coupon) {
      res.status(404).json({ error: 'Coupon not found' });
      return;
    }
    if (typeof req.body?.active === 'boolean') coupon.active = req.body.active;
    if (typeof req.body?.note === 'string') coupon.note = req.body.note.trim().slice(0, 80);
    if (req.body?.maxUses === null) {
      coupon.maxUses = null;
    } else if (req.body?.maxUses !== undefined) {
      const m = Number(req.body.maxUses);
      if (Number.isFinite(m) && m > 0) coupon.maxUses = Math.round(m);
    }
    saveStore();
    res.json({ coupon, coupons: store.coupons });
  });

  app.delete('/api/admin/coupons/:id', requireAdminAuth, (req, res) => {
    const idx = store.coupons.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Coupon not found' });
      return;
    }
    const [removed] = store.coupons.splice(idx, 1);
    saveStore();
    pushActivity('coupon_deleted', `Deleted promo code ${removed.code}`);
    res.json({ ok: true, coupons: store.coupons });
  });

  app.post('/api/coupons/validate', requireBoothOrAdminAuth, (req, res) => {
    const code = normalizeCouponCode(req.body?.code);
    const amountInr = Number(req.body?.amountInr) || 0;
    const coupon = store.coupons.find((c) => c.code === code && c.active);
    if (!coupon) {
      res.status(404).json({ valid: false, error: 'Invalid or inactive promo code.' });
      return;
    }
    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      res.status(400).json({ valid: false, error: 'This promo code has reached its usage limit.' });
      return;
    }
    const { discountInr, finalInr } = computeCouponDiscount(coupon, amountInr);
    res.json({
      valid: true,
      code: coupon.code,
      type: coupon.type,
      value: coupon.value,
      discountInr,
      finalInr,
    });
  });

  app.post('/api/sessions/:id/apply-coupon', requireBoothOrAdminAuth, (req, res) => {
    const session = store.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (session.status === 'paid' || session.status === 'printed') {
      res.status(400).json({ error: 'Session is already paid.' });
      return;
    }
    if (session.couponCode) {
      res.status(400).json({ error: `Promo code ${session.couponCode} is already applied.` });
      return;
    }
    const code = normalizeCouponCode(req.body?.code);
    const coupon = store.coupons.find((c) => c.code === code && c.active);
    if (!coupon) {
      res.status(404).json({ error: 'Invalid or inactive promo code.' });
      return;
    }
    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      res.status(400).json({ error: 'This promo code has reached its usage limit.' });
      return;
    }

    const basePrice = session.originalPriceInr ?? session.priceInr;
    const { discountInr, finalInr } = computeCouponDiscount(coupon, basePrice);
    coupon.usedCount += 1;
    session.originalPriceInr = basePrice;
    session.discountInr = discountInr;
    session.couponCode = coupon.code;
    session.priceInr = finalInr;
    session.updatedAt = new Date().toISOString();
    session.events.push({
      id: crypto.randomUUID(),
      type: 'coupon_applied',
      payload: { code: coupon.code, discountInr, finalInr },
      createdAt: session.updatedAt,
    });

    // Expire any stale pending payment generated for the old higher amount
    for (const old of store.payments) {
      if (old.sessionId === session.id && old.status === 'pending') {
        old.status = 'expired';
        if (old.gateway === 'razorpay' && isRazorpayConfigured()) {
          void getPaymentGateway('razorpay').closeQrCode?.(old.orderId);
        }
      }
    }

    let freeUnlocked = false;
    if (finalInr === 0) {
      freeUnlocked = true;
      session.status = 'paid';
      const nowIso = new Date().toISOString();
      const freePayment: PaymentRecord = {
        id: crypto.randomUUID(),
        sessionId: session.id,
        gateway: store.settings.paymentGateway,
        paymentMethod: 'coupon',
        orderId: `coupon_${crypto.randomBytes(4).toString('hex')}`,
        amountInr: 0,
        discountInr,
        couponCode: coupon.code,
        status: 'paid',
        gatewayPaymentId: `cpn_${coupon.code}`,
        qrPayload: '',
        createdAt: nowIso,
        paidAt: nowIso,
        expiresAt: nowIso,
      };
      store.payments.unshift(freePayment);
      session.paymentId = freePayment.id;
      broadcastSse(adminSseClients, 'payment_update', { payment: freePayment, session });
    }

    saveStore();
    pushActivity(
      'coupon_applied',
      `Applied code ${coupon.code} (−₹${discountInr}${freeUnlocked ? ', free session unlocked' : ''})`,
      session.id
    );
    broadcastSse(adminSseClients, 'session_update', session);
    res.json({ ok: true, freeUnlocked, discountInr, finalInr, couponCode: coupon.code, session });
  });

  // --- Cash / Manual Override ---
  app.post('/api/admin/payments/cash-approve', requireAdminAuth, (req, res) => {
    const paymentId = typeof req.body?.paymentId === 'string' ? req.body.paymentId : '';
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    let payment = paymentId
      ? store.payments.find((p) => p.id === paymentId)
      : sessionId
        ? store.payments.find((p) => p.sessionId === sessionId && p.status === 'pending')
        : store.payments.find((p) => p.status === 'pending');

    if (payment) {
      const result = markPaymentPaid(
        payment,
        `cash_${crypto.randomBytes(4).toString('hex')}`,
        'cash_received',
        'cash'
      );
      res.json({ ok: true, payment, ...result });
      return;
    }

    const session = sessionId
      ? store.sessions.find((s) => s.id === sessionId)
      : store.sessions.find((s) => s.status === 'awaiting_payment');
    if (!session) {
      res.status(404).json({ error: 'No pending cash payment or session found.' });
      return;
    }
    const nowIso = new Date().toISOString();
    payment = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      gateway: store.settings.paymentGateway,
      paymentMethod: 'cash',
      orderId: `cash_${crypto.randomBytes(4).toString('hex')}`,
      amountInr: session.priceInr,
      status: 'paid',
      gatewayPaymentId: `cash_${crypto.randomBytes(4).toString('hex')}`,
      qrPayload: '',
      createdAt: nowIso,
      paidAt: nowIso,
      expiresAt: nowIso,
    };
    store.payments.unshift(payment);
    session.paymentId = payment.id;
    session.status = 'paid';
    session.updatedAt = nowIso;
    saveStore();
    pushActivity('payment_paid', `Cash received: ₹${payment.amountInr}`, session.id);
    broadcastSse(adminSseClients, 'payment_update', { payment, session });
    sendRemoteCommandToKiosk('CONFIRM_PAYMENT', { sessionId: session.id });
    res.json({ ok: true, payment, session });
  });

  // --- Printer Safeguards (Ping, Queue & Retry) ---
  app.post('/api/admin/printer-status', requireAdminAuth, async (req, res) => {
    const rawIp =
      typeof req.body?.ip === 'string' && req.body.ip.trim()
        ? req.body.ip.trim()
        : (store.settings.selphyPrinterIp || '').trim();
    if (store.settings.printerProfile === 'system_default' || !rawIp) {
      res.json({
        status: 'system_print',
        ip: '',
        message:
          'USB Cable (OTG) / Universal Print mode active (no IP needed). Works with NokoPrint USB OTG, Mopria, AirPrint, or System Print.',
        checkedAt: new Date().toISOString(),
      });
      return;
    }
    const validated = validateLanPrinterHost(rawIp);
    if ('error' in validated) {
      res.status(400).json({ status: 'error', ip: rawIp, message: validated.error });
      return;
    }
    const reachable = await probeTcpPort(validated.host, 631, 2000);
    res.json({
      status: reachable ? 'reachable' : 'unreachable_cloud_or_lan',
      ip: validated.host,
      message: reachable
        ? `Printer ${validated.host}:631 is ONLINE and accepting IPP jobs.`
        : `Could not reach ${validated.host}:631 from the server (normal if printer is on local kiosk Wi-Fi).`,
      checkedAt: new Date().toISOString(),
    });
  });

  app.post('/api/print-jobs', requireBoothOrAdminAuth, (req, res) => {
    const job: PrintJobRecord = {
      id: crypto.randomUUID(),
      sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined,
      galleryToken: typeof req.body?.galleryToken === 'string' ? req.body.galleryToken : undefined,
      format: req.body?.format === 'newspaper' ? 'newspaper' : 'strips',
      copies: Math.max(1, Math.min(10, Math.round(Number(req.body?.copies) || 1))),
      mode: typeof req.body?.mode === 'string' ? req.body.mode.slice(0, 32) : 'browser_print',
      status:
        req.body?.status === 'failed' || req.body?.status === 'queued' ? req.body.status : 'sent',
      error: typeof req.body?.error === 'string' ? req.body.error.slice(0, 180) : undefined,
      createdAt: new Date().toISOString(),
      boothId: req.body?.boothId ? sanitizeBoothId(req.body.boothId) : undefined,
    };
    store.printJobs.unshift(job);
    if (store.printJobs.length > 80) {
      store.printJobs = store.printJobs.slice(0, 80);
    }
    saveStoreSoon(300);
    broadcastSse(adminSseClients, 'print_job', job);
    res.status(201).json({ job });
  });

  app.get('/api/admin/print-jobs', requireAdminAuth, (_req, res) => {
    res.json({ printJobs: store.printJobs.slice(0, 60) });
  });

  app.post('/api/admin/print-jobs/:id/retry', requireAdminAuth, (req, res) => {
    const job = store.printJobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Print job not found' });
      return;
    }
    if (job.galleryToken) {
      sendRemoteCommandToKiosk('REPRINT_SESSION', {
        galleryToken: job.galleryToken,
        format: job.format,
        copies: job.copies,
      });
    } else {
      sendRemoteCommandToKiosk('TEST_PRINT', { targetBoothId: job.boothId });
    }
    job.status = 'queued';
    job.error = undefined;
    saveStore();
    broadcastSse(adminSseClients, 'print_job', job);
    pushActivity('remote_command', `Retried print job (${job.format})`);
    res.json({ ok: true, job });
  });

  // --- Multi-Booth Registry Rename ---
  app.patch('/api/admin/booths/:id', requireAdminAuth, (req, res) => {
    const id = sanitizeBoothId(req.params.id);
    const booth = store.booths.find((b) => b.id === id);
    if (!booth) {
      res.status(404).json({ error: 'Booth not found' });
      return;
    }
    const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 40) : '';
    if (!label) {
      res.status(400).json({ error: 'Enter a valid booth name.' });
      return;
    }
    booth.label = label;
    saveStore();
    res.json({ booth, booths: store.booths });
  });

  // --- On-Tablet Local Operator Endpoints (Booth session + PIN authenticated) ---
  app.post('/api/admin/verify-pin', requireBoothOrAdminAuth, (req, res) => {
    if (isAuthRateLimited(req)) {
      res.status(429).json({ valid: false, error: 'Too many attempts. Wait 5 minutes.' });
      return;
    }
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    const valid = verifyOperatorPin(pin);
    if (valid) {
      clearAuthFailures(req);
    } else {
      recordAuthFailure(req);
    }
    res.json({ valid });
  });

  app.put('/api/admin/config', requireBoothOrAdminAuth, (req, res) => {
    const pin =
      typeof req.headers['x-operator-pin'] === 'string'
        ? req.headers['x-operator-pin'].trim()
        : '';

    if (!verifyOperatorPin(pin)) {
      res.status(401).json({ error: 'Invalid operator PIN' });
      return;
    }

    const rawPatch = (req.body?.settings ?? req.body ?? {}) as Partial<KioskSettings>;
    if (
      rawPatch.paymentGateway !== undefined &&
      rawPatch.paymentGateway !== store.settings.paymentGateway
    ) {
      res.status(403).json({
        error: 'Payment method is locked. Sign in to the Admin Portal to change it.',
      });
      return;
    }
    const { paymentGateway: _lockedGw, ...patch } = rawPatch;
    const validationErr = validatePaymentPatch(patch);
    if (validationErr) {
      res.status(400).json({ error: validationErr });
      return;
    }
    applySettingsPatch(patch);
    broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    pushActivity('config_updated', 'Booth settings updated from Operator Console');
    res.json(publicSettings(store.settings));
  });

  app.post('/api/admin/reset-media', requireBoothOrAdminAuth, (req, res) => {
    const pin =
      typeof req.headers['x-operator-pin'] === 'string'
        ? req.headers['x-operator-pin'].trim()
        : '';
    if (!verifyOperatorPin(pin)) {
      res.status(401).json({ error: 'Invalid operator PIN' });
      return;
    }
    store.settings.mediaRemaining = store.settings.mediaCapacity;
    saveStore();
    broadcastSse(kioskSseClients, 'config', publicSettings(store.settings));
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));
    res.json(publicSettings(store.settings));
  });

  // --- Sessions & Payment Creation ---
  app.post('/api/sessions', requireBoothOrAdminAuth, (req, res) => {
    const format: PrintFormat = req.body?.format === 'newspaper' ? 'newspaper' : 'strips';
    const rawQty = Number(req.body?.quantity);
    const quantity: StripQuantity | 1 =
      format === 'newspaper' ? 1 : rawQty === 12 || rawQty === 18 ? rawQty : 6;
    const style: PhotoStyle =
      format === 'newspaper' ? 'sepia' : req.body?.style === 'bw' ? 'bw' : 'colour';
    const forceFree = Boolean(req.body?.forceFree);

    const { priceInr, sheetsCount } = getSessionPriceAndSheets(
      format,
      quantity === 1 ? 6 : quantity,
      store.settings.prices,
      store.settings.privateMode || forceFree
    );

    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + store.settings.galleryRetentionHours * 60 * 60 * 1000
    );
    const id = crypto.randomUUID();
    const galleryToken = crypto.randomBytes(6).toString('hex');
    const initialStatus: SessionStatus =
      store.settings.privateMode || forceFree ? 'capturing' : 'awaiting_payment';

    const boothId = req.body?.boothId ? sanitizeBoothId(req.body.boothId) : liveTelemetry.boothId || 'booth-1';
    const session: KioskSession = {
      id,
      format,
      quantity,
      style,
      priceInr,
      originalPriceInr: priceInr,
      discountInr: 0,
      sheetsCount,
      boothId,
      status: initialStatus,
      retakeUsed: false,
      galleryToken,
      hasImage: false,
      hasBoomerang: false,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      events: [
        {
          id: crypto.randomUUID(),
          type: 'session_created',
          payload: { format, quantity, style, priceInr, boothId, privateMode: store.settings.privateMode || forceFree },
          createdAt: now.toISOString(),
        },
      ],
    };

    store.sessions.unshift(session);
    if (store.sessions.length > 250) {
      store.sessions = store.sessions.slice(0, 250);
    }
    saveStore();
    pushActivity(
      'session_created',
      `New ${format} session (${style}${priceInr > 0 ? `, ₹${priceInr}` : ', free'})`,
      session.id
    );
    broadcastSse(adminSseClients, 'session_update', session);
    res.status(201).json(session);
  });

  app.post('/api/sessions/:id/payment', requireBoothOrAdminAuth, async (req, res) => {
    const session = store.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (session.status === 'paid' || session.priceInr <= 0) {
      res.json({ alreadyPaid: true, session });
      return;
    }

    const mode = store.settings.paymentGateway;
    const adapter = getPaymentGateway(mode);

    // Reuse existing non-expired pending payment only if gateway matches current config
    const existing = store.payments.find(
      (p) =>
        p.sessionId === session.id &&
        p.status === 'pending' &&
        p.gateway === mode &&
        new Date(p.expiresAt).getTime() > Date.now()
    );
    if (existing) {
      res.json({ payment: existing, session });
      return;
    }

    try {
      const qrResult = await adapter.createQrOrder({
        sessionId: session.id,
        amountInr: session.priceInr,
        description: `${store.settings.brandName} · ${session.format} (${session.quantity})`,
        expiresInSeconds: store.settings.paymentTimeoutSeconds,
        upiVpa: store.settings.upiVpa,
        upiMerchantName: store.settings.upiMerchantName || store.settings.brandName,
        publicOrigin: getPublicOrigin(req),
      });

      const now = new Date();
      const expiresAt = new Date(
        now.getTime() + store.settings.paymentTimeoutSeconds * 1000
      );

      const qrImageApiUrl =
        qrResult.gateway === 'razorpay' && qrResult.qrImageUrl
          ? `/api/payments/${encodeURIComponent(qrResult.orderId)}/qr-image`
          : undefined;

      const payment: PaymentRecord = {
        id: crypto.randomUUID(),
        sessionId: session.id,
        gateway: qrResult.gateway,
        orderId: qrResult.orderId,
        amountInr: session.priceInr,
        status: 'pending',
        qrPayload: qrResult.qrPayload,
        qrImageUrl: qrImageApiUrl,
        createdAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
      };

      // Expire & best-effort close any stale pending payments on this session so guest never pays two active QRs
      for (const old of store.payments) {
        if (old.sessionId === session.id && old.status === 'pending') {
          old.status = 'expired';
          if (old.gateway === 'razorpay' && isRazorpayConfigured()) {
            void getPaymentGateway('razorpay').closeQrCode?.(old.orderId);
          }
        }
      }

      store.payments.unshift(payment);
      if (store.payments.length > 300) {
        store.payments = store.payments.slice(0, 300);
      }
      session.paymentId = payment.id;
      session.status = 'awaiting_payment';
      session.updatedAt = now.toISOString();
      saveStore();

      pushActivity(
        'payment_created',
        `Awaiting ₹${payment.amountInr} via ${payment.gateway}`,
        session.id
      );
      broadcastSse(adminSseClients, 'payment_update', { payment, session });
      res.status(201).json({ payment, session });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Payment initialization failed';
      pushActivity('payment_error', `Payment QR failed (${mode}): ${message}`, session.id);
      res.status(400).json({ error: message });
    }
  });

  // Safe server-side QR image proxy (handles Razorpay rzp.io/i/... landing URLs cleanly as PNG)
  app.get('/api/payments/:orderId/qr-image', async (req, res) => {
    const payment = store.payments.find(
      (p) => p.orderId === req.params.orderId || p.id === req.params.orderId
    );
    if (!payment) {
      res.status(404).send('Payment not found');
      return;
    }

    res.setHeader('Cache-Control', 'no-store');

    if (payment.gateway === 'razorpay' && payment.qrPayload.startsWith('https://rzp.io/')) {
      try {
        const upstream = await fetch(payment.qrPayload, {
          redirect: 'follow',
          headers: {
            Accept: 'image/png,image/svg+xml,image/*;q=0.9,text/html;q=0.8',
            'User-Agent': 'ClickMadiKiosk/1.0',
          },
        });
        const contentType = upstream.headers.get('content-type') || '';
        if (upstream.ok && contentType.startsWith('image/')) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.setHeader('Content-Type', contentType);
          res.send(buf);
          return;
        }
        if (upstream.ok && contentType.includes('text/html')) {
          const html = await upstream.text();
          const dataImg = /src=["'](data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,([^"']+))["']/i.exec(
            html
          );
          if (dataImg?.[3]) {
            const mime = dataImg[2] === 'jpg' ? 'image/jpeg' : `image/${dataImg[2]}`;
            res.setHeader('Content-Type', mime);
            res.send(Buffer.from(dataImg[3], 'base64'));
            return;
          }

          const upiMatch = /(upi:\/\/pay\?[^"'<\s]+)/i.exec(html);
          if (upiMatch?.[1]) {
            const cleanUpi = upiMatch[1].replaceAll('&amp;', '&');
            const upiPng = await QRCode.toBuffer(cleanUpi, { margin: 1, width: 360 });
            res.setHeader('Content-Type', 'image/png');
            res.send(upiPng);
            return;
          }

          const imgUrls = Array.from(
            html.matchAll(/<img[^>]+src=["'](https:\/\/[^"']+)["']/gi),
            (m) => m[1]
          );
          const candidateUrl =
            imgUrls.find((u) => /qr/i.test(u)) ||
            imgUrls.find((u) => !/logo|icon|favicon/i.test(u));
          if (candidateUrl) {
            try {
              const parsed = new URL(candidateUrl);
              const allowedHost =
                parsed.hostname.endsWith('.razorpay.com') ||
                parsed.hostname === 'rzp.io' ||
                parsed.hostname.endsWith('.rzp.io') ||
                parsed.hostname.endsWith('.cloudfront.net') ||
                parsed.hostname.endsWith('.amazonaws.com');
              if (allowedHost) {
                const imgRes = await fetch(parsed.toString(), {
                  headers: { Accept: 'image/*' },
                });
                const imgType = imgRes.headers.get('content-type') || '';
                if (imgRes.ok && imgType.startsWith('image/')) {
                  res.setHeader('Content-Type', imgType);
                  res.send(Buffer.from(await imgRes.arrayBuffer()));
                  return;
                }
              }
            } catch {
              // ignore malformed candidate URL
            }
          }
        }
      } catch {
        // fallback below
      }
    }

    const pngBuffer = await QRCode.toBuffer(payment.qrPayload, {
      margin: 1,
      width: 360,
    });
    res.setHeader('Content-Type', 'image/png');
    res.send(pngBuffer);
  });

  app.post('/api/payments/:orderId/verify-checkout', (req, res) => {
    const payment = store.payments.find((p) => p.orderId === req.params.orderId);
    if (!payment) {
      res.status(404).json({ error: 'Payment not found' });
      return;
    }
    if (payment.status === 'paid' || payment.status === 'needs_refund' || payment.status === 'refunded') {
      res.json({ ok: true, alreadyPaid: payment.status === 'paid' });
      return;
    }
    const razorpayOrderId =
      typeof req.body?.razorpay_order_id === 'string' ? req.body.razorpay_order_id : payment.orderId;
    const razorpayPaymentId =
      typeof req.body?.razorpay_payment_id === 'string' ? req.body.razorpay_payment_id : '';
    const razorpaySignature =
      typeof req.body?.razorpay_signature === 'string' ? req.body.razorpay_signature : '';

    if (
      razorpayOrderId !== payment.orderId ||
      !verifyRazorpayCheckoutSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)
    ) {
      res.status(400).json({ error: 'Invalid payment verification signature' });
      return;
    }

    markPaymentPaid(payment, razorpayPaymentId, 'razorpay_checkout');
    res.json({ ok: true });
  });

  app.get('/pay/plink-complete', async (req, res) => {
    const paymentLinkId =
      typeof req.query.razorpay_payment_link_id === 'string'
        ? req.query.razorpay_payment_link_id
        : '';
    const referenceId =
      typeof req.query.razorpay_payment_link_reference_id === 'string'
        ? req.query.razorpay_payment_link_reference_id
        : '';
    const linkStatus =
      typeof req.query.razorpay_payment_link_status === 'string'
        ? req.query.razorpay_payment_link_status
        : '';
    const paymentId =
      typeof req.query.razorpay_payment_id === 'string' ? req.query.razorpay_payment_id : '';
    const signature =
      typeof req.query.razorpay_signature === 'string' ? req.query.razorpay_signature : '';

    const brand = escapeHtml(store.settings.brandName);
    const payment = paymentLinkId
      ? store.payments.find((p) => p.orderId === paymentLinkId)
      : undefined;

    let confirmed = false;
    let latePayment = false;

    if (payment) {
      const sigValid = verifyRazorpayPaymentLinkSignature(
        paymentLinkId,
        referenceId,
        linkStatus,
        paymentId,
        signature
      );

      if (sigValid && linkStatus === 'paid') {
        const result = markPaymentPaid(
          payment,
          paymentId || `plink_${paymentLinkId.slice(-8)}`,
          'razorpay_plink_callback'
        );
        confirmed = !result.latePayment;
        latePayment = result.latePayment;
      } else if (isRazorpayConfigured()) {
        try {
          const check = await getPaymentGateway('razorpay').checkOrderStatus?.(paymentLinkId);
          if (check?.paid) {
            const result = markPaymentPaid(
              payment,
              check.gatewayPaymentId || paymentId || `plink_${paymentLinkId.slice(-8)}`,
              'razorpay_plink_callback'
            );
            confirmed = !result.latePayment;
            latePayment = result.latePayment;
          }
        } catch {
          // ignore transient check failure
        }
      }
    }

    if (confirmed) {
      res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${brand} — Payment Confirmed</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0F0E0C; color:#f5f2eb; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center; }
    .card { max-width:420px; width:100%; background:#1A1815; border:1px solid #10b981; border-radius:20px; padding:34px 26px; display:flex; flex-direction:column; gap:14px; box-shadow:0 24px 60px rgba(0,0,0,0.55); }
    .check { width:56px; height:56px; margin:0 auto 4px; border-radius:50%; background:rgba(16,185,129,0.16); border:1px solid rgba(52,211,153,0.5); color:#34d399; font-size:28px; display:flex; align-items:center; justify-content:center; }
    h1 { margin:0; font-size:26px; color:#34d399; }
    p { margin:0; color:#d7d0c3; line-height:1.55; font-size:15px; }
    .hint { font-size:13px; color:#9d9587; padding-top:8px; border-top:1px solid #2b2721; }
  </style>
</head>
<body>
  <div class="card">
    <div class="check">✓</div>
    <h1>Payment Confirmed!</h1>
    <p>Look up at the ${brand} booth screen — your camera session is starting automatically.</p>
    <p class="hint">You can close this tab or switch back to your phone home screen.</p>
  </div>
</body>
</html>`);
      return;
    }

    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${brand} — Payment Status</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0F0E0C; color:#f5f2eb; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center; }
    .card { max-width:420px; width:100%; background:#1A1815; border:1px solid #2e2a24; border-radius:20px; padding:34px 26px; display:flex; flex-direction:column; gap:14px; }
    h1 { margin:0; font-size:24px; color:#fbbf24; }
    p { margin:0; color:#d7d0c3; line-height:1.55; font-size:15px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${latePayment ? 'Session Closed' : 'Payment Check Pending'}</h1>
    <p>${
      latePayment
        ? 'This session closed before payment completed and has been flagged for refund.'
        : `Check the ${brand} booth screen — if you just paid, tap "I Have Paid" on the booth.`
    }</p>
  </div>
</body>
</html>`);
  });

  app.get('/pay/:orderId', (req, res) => {
    purgeExpiredImagesAndOrders();
    const orderId = req.params.orderId;
    const payment = store.payments.find((p) => p.orderId === orderId);
    const brand = escapeHtml(store.settings.brandName);
    const keyId = getRazorpayPublicKeyId();
    const pastGrace = payment
      ? new Date(payment.expiresAt).getTime() + 5 * 60 * 1000 <= Date.now()
      : true;

    if (!payment || (payment.status === 'expired' && pastGrace) || !keyId) {
      res.status(404).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${brand} — Payment Expired</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0F0E0C; color:#f5f2eb; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center; }
    .card { max-width:420px; width:100%; background:#1A1815; border:1px solid #2e2a24; border-radius:16px; padding:32px 24px; }
    h1 { margin:0 0 12px; font-size:24px; }
    p { margin:0; color:#b8b1a3; line-height:1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Payment Session Expired</h1>
    <p>Please tap Generate New QR on the ${brand} kiosk and start a fresh payment.</p>
  </div>
</body>
</html>`);
      return;
    }

    if (payment.status === 'paid') {
      res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${brand} — Payment Confirmed</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0F0E0C; color:#f5f2eb; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center; }
    .card { max-width:420px; width:100%; background:#1A1815; border:1px solid #10b981; border-radius:20px; padding:34px 26px; display:flex; flex-direction:column; gap:14px; }
    .check { width:56px; height:56px; margin:0 auto 4px; border-radius:50%; background:rgba(16,185,129,0.16); border:1px solid rgba(52,211,153,0.5); color:#34d399; font-size:28px; display:flex; align-items:center; justify-content:center; }
    h1 { margin:0; font-size:24px; color:#34d399; }
    p { margin:0; color:#d7d0c3; line-height:1.5; }
    .hint { font-size:13px; color:#9d9587; padding-top:8px; border-top:1px solid #2b2721; }
  </style>
</head>
<body>
  <div class="card">
    <div class="check">✓</div>
    <h1>Payment Confirmed</h1>
    <p>Your photo booth is starting automatically! Look up at the ${brand} screen.</p>
    <p class="hint">You can close this page now.</p>
  </div>
</body>
</html>`);
      return;
    }

    const session = store.sessions.find((s) => s.id === payment.sessionId);
    const amountPaise = Math.round(payment.amountInr * 100);
    const description = session
      ? `${store.settings.brandName} · ${session.format === 'newspaper' ? 'Newspaper Edition' : 'Photo Strips'}`
      : `${store.settings.brandName} Photo Session`;

    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pay ₹${payment.amountInr} — ${brand}</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    * { box-sizing: border-box; }
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0F0E0C; color:#f5f2eb; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; }
    .card { max-width:420px; width:100%; background:#1A1815; border:1px solid #2e2a24; border-radius:20px; padding:30px 24px; text-align:center; display:flex; flex-direction:column; gap:18px; }
    .brand { font-size:13px; text-transform:uppercase; letter-spacing:0.14em; color:#a89f91; }
    h1 { margin:0; font-size:42px; font-weight:800; color:#f5f2eb; }
    p { margin:0; color:#c8c0b2; font-size:15px; line-height:1.5; }
    .btn { width:100%; border:0; border-radius:12px; padding:16px 20px; font-size:17px; font-weight:700; background:#fbbf24; color:#141311; cursor:pointer; }
    .status { font-size:16px; font-weight:600; color:#34d399; display:none; padding:14px; border-radius:12px; background:rgba(16,185,129,0.12); border:1px solid rgba(52,211,153,0.4); }
    .hint { font-size:13px; color:#9d9587; display:none; }
    .err { font-size:14px; color:#fca5a5; display:none; }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">${brand}</div>
    <h1>₹${payment.amountInr}</h1>
    <p>${escapeHtml(description)}. Tap below to pay securely via GPay, PhonePe, Paytm or UPI.</p>
    <button id="payBtn" class="btn" type="button">Pay ₹${payment.amountInr} Now</button>
    <div id="statusMsg" class="status">✓ Payment verified! Look up at the ${brand} booth screen — your camera is starting.</div>
    <div id="closeHint" class="hint">You can close this browser tab now.</div>
    <div id="errMsg" class="err"></div>
  </div>
  <script>
    (function () {
      var btn = document.getElementById('payBtn');
      var statusMsg = document.getElementById('statusMsg');
      var closeHint = document.getElementById('closeHint');
      var errMsg = document.getElementById('errMsg');
      function openCheckout() {
        if (!window.Razorpay) {
          errMsg.textContent = 'Loading payment window... tap Pay again in a second.';
          errMsg.style.display = 'block';
          return;
        }
        errMsg.style.display = 'none';
        var options = {
          key: ${JSON.stringify(keyId)},
          amount: ${amountPaise},
          currency: 'INR',
          name: ${JSON.stringify(store.settings.brandName)},
          description: ${JSON.stringify(description)},
          order_id: ${JSON.stringify(orderId)},
          theme: { color: '#FBBF24' },
          handler: function (response) {
            btn.disabled = true;
            btn.textContent = 'Confirming...';
            fetch('/api/payments/' + encodeURIComponent(${JSON.stringify(orderId)}) + '/verify-checkout', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(response)
            }).then(function (r) {
              if (!r.ok) throw new Error('Verification failed');
              btn.style.display = 'none';
              statusMsg.style.display = 'block';
              closeHint.style.display = 'block';
            }).catch(function () {
              btn.disabled = false;
              btn.textContent = 'Pay ₹${payment.amountInr} Now';
              errMsg.textContent = 'Payment recorded — check the kiosk screen in a moment.';
              errMsg.style.display = 'block';
            });
          }
        };
        var rzp = new window.Razorpay(options);
        rzp.on('payment.failed', function (resp) {
          errMsg.textContent = (resp && resp.error && resp.error.description) || 'Payment failed. Please try again.';
          errMsg.style.display = 'block';
        });
        rzp.open();
      }
      btn.addEventListener('click', openCheckout);
      window.addEventListener('load', function () {
        setTimeout(openCheckout, 350);
      });
    })();
  </script>
</body>
</html>`);
  });

  const inFlightPaymentChecks = new Map<string, Promise<void>>();
  const lastPaymentCheckAt = new Map<string, number>();

  app.get('/api/sessions/:id/payment-status', requireBoothOrAdminAuth, async (req, res) => {
    const session = store.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const payment =
      (session.paymentId ? store.payments.find((p) => p.id === session.paymentId) : undefined) ||
      store.payments.find((p) => p.sessionId === session.id);
    const withinGrace = payment
      ? Date.now() <= new Date(payment.expiresAt).getTime() + 5 * 60 * 1000
      : false;
    const forceCheck = req.query.force === '1';

    if (
      payment &&
      (payment.status === 'pending' || (payment.status === 'expired' && withinGrace)) &&
      payment.gateway === 'razorpay' &&
      isRazorpayConfigured()
    ) {
      const now = Date.now();
      const lastCheck = lastPaymentCheckAt.get(payment.orderId) || 0;
      const inFlight = inFlightPaymentChecks.get(payment.orderId);
      if (inFlight) {
        await inFlight;
      } else if (forceCheck || now - lastCheck >= 1500) {
        lastPaymentCheckAt.set(payment.orderId, now);
        const task = (async () => {
          try {
            const adapter = getPaymentGateway('razorpay');
            const check = await adapter.checkOrderStatus?.(payment.orderId);
            if (check?.paid && check.gatewayPaymentId) {
              if (
                typeof check.amountInr === 'number' &&
                check.amountInr > 0 &&
                Math.round(check.amountInr * 100) !== Math.round(payment.amountInr * 100)
              ) {
                pushActivity(
                  'payment_mismatch',
                  `Poll amount mismatch: expected ₹${payment.amountInr}, got ₹${check.amountInr}`,
                  payment.sessionId
                );
                saveStoreSoon();
                return;
              }
              markPaymentPaid(payment, check.gatewayPaymentId, 'razorpay_poll');
            }
          } catch {
            // ignore transient poll error
          } finally {
            inFlightPaymentChecks.delete(payment.orderId);
          }
        })();
        inFlightPaymentChecks.set(payment.orderId, task);
        await task;
      }
    }

    const isSessionPaid =
      session.status === 'paid' ||
      session.status === 'capturing' ||
      (payment?.status === 'paid' &&
        session.status !== 'printed' &&
        session.status !== 'printing' &&
        session.status !== 'refunded' &&
        session.status !== 'needs_refund');

    res.json({
      status: session.status,
      paymentStatus: payment?.status || null,
      paid: isSessionPaid,
      expired: session.status === 'expired' || payment?.status === 'expired',
      session: {
        id: session.id,
        format: session.format,
        quantity: session.quantity,
        style: session.style,
        priceInr: session.priceInr,
        sheetsCount: session.sheetsCount,
        status: session.status,
        retakeUsed: session.retakeUsed,
        galleryToken: session.galleryToken,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        expiresAt: session.expiresAt,
      },
      payment: payment
        ? {
            id: payment.id,
            sessionId: payment.sessionId,
            gateway: payment.gateway,
            orderId: payment.orderId,
            amountInr: payment.amountInr,
            status: payment.status,
            qrPayload: payment.qrPayload,
            qrImageUrl: payment.qrImageUrl,
            expiresAt: payment.expiresAt,
          }
        : null,
    });
  });

  app.post('/api/sessions/:id/confirm-payment', requireBoothOrAdminAuth, (req, res) => {
    const session = store.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const payment = store.payments.find((p) => p.sessionId === session.id);
    if (payment && payment.gateway !== 'mock') {
      res.status(403).json({
        error: 'Live UPI/Razorpay payments must be confirmed via webhook or Remote Admin Console',
      });
      return;
    }
    if (payment) {
      const result = markPaymentPaid(
        payment,
        `sandbox_${crypto.randomBytes(4).toString('hex')}`,
        'kiosk_sandbox_confirm'
      );
      res.json(result.session);
      return;
    }
    session.status = 'paid';
    session.updatedAt = new Date().toISOString();
    saveStore();
    res.json(session);
  });

  app.post('/api/sessions/:id/events', requireBoothOrAdminAuth, (req, res) => {
    const session = store.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const type = typeof req.body?.type === 'string' ? req.body.type : 'state_change';
    const nextStatus = req.body?.status as SessionStatus | undefined;
    if (nextStatus) {
      session.status = nextStatus;
    }
    if (req.body?.retakeUsed === true) {
      session.retakeUsed = true;
    }
    session.updatedAt = new Date().toISOString();
    session.events.push({
      id: crypto.randomUUID(),
      type,
      payload: req.body?.payload,
      createdAt: session.updatedAt,
    });
    saveStore();
    pushActivity(type, `Session ${session.id.slice(0, 6)}: ${type}`, session.id);
    broadcastSse(adminSseClients, 'session_update', session);
    res.json(session);
  });

  app.post('/api/sessions/:id/final', requireBoothOrAdminAuth, (req, res) => {
    const session = store.sessions.find((s) => s.id === req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
    const match = /^data:image\/png;base64,(.+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Invalid PNG dataUrl' });
      return;
    }

    const imgPath = resolveImagePath(session.galleryToken);
    if (!imgPath) {
      res.status(400).json({ error: 'Invalid gallery token' });
      return;
    }

    const buffer = Buffer.from(match[1], 'base64');
    fs.writeFileSync(imgPath, buffer);

    // Save optional behind-the-scenes (individual pose) photos
    const rawBts = Array.isArray(req.body?.btsPhotos) ? req.body.btsPhotos : [];
    const maxBts = 8;
    const savedBtsUrls: string[] = [];
    // Clear any previous BTS files for this token before writing fresh set
    for (const existing of findBtsFiles(session.galleryToken)) {
      try {
        fs.unlinkSync(existing.filePath);
      } catch {
        // ignore
      }
    }
    let savedBtsCount = 0;
    for (const item of rawBts.slice(0, maxBts)) {
      if (typeof item !== 'string') continue;
      const btsMatch = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(item);
      if (!btsMatch) continue;
      const rawFmt = btsMatch[1].toLowerCase();
      const ext: 'jpg' | 'png' | 'webp' =
        rawFmt === 'png' ? 'png' : rawFmt === 'webp' ? 'webp' : 'jpg';
      const btsPath = resolveBtsImagePath(session.galleryToken, savedBtsCount, ext);
      if (!btsPath) continue;
      try {
        const btsBuf = Buffer.from(btsMatch[2], 'base64');
        if (btsBuf.length > 0 && btsBuf.length <= 6 * 1024 * 1024) {
          fs.writeFileSync(btsPath, btsBuf);
          savedBtsUrls.push(`/api/gallery/${session.galleryToken}/bts/${savedBtsCount}`);
          savedBtsCount += 1;
        }
      } catch {
        // skip individual corrupted BTS item
      }
    }

    // Save optional animated Boomerang GIF
    let hasBoomerang = false;
    const rawBoomerang = typeof req.body?.boomerangGif === 'string' ? req.body.boomerangGif : '';
    const gifMatch = /^data:image\/gif;base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawBoomerang);
    if (gifMatch) {
      const gifPath = resolveBoomerangPath(session.galleryToken);
      if (gifPath) {
        try {
          const gifBuf = Buffer.from(gifMatch[1], 'base64');
          if (gifBuf.length > 0 && gifBuf.length <= 8 * 1024 * 1024) {
            fs.writeFileSync(gifPath, gifBuf);
            hasBoomerang = true;
          }
        } catch {
          hasBoomerang = false;
        }
      }
    }

    session.hasImage = true;
    session.hasBoomerang = hasBoomerang;
    session.btsCount = savedBtsCount;
    session.status = 'printed';
    session.updatedAt = new Date().toISOString();
    session.events.push({
      id: crypto.randomUUID(),
      type: 'print_completed',
      payload: {
        sheetsCount: session.sheetsCount,
        bytes: buffer.length,
        btsCount: savedBtsCount,
        hasBoomerang,
      },
      createdAt: session.updatedAt,
    });

    store.settings.mediaRemaining = Math.max(
      0,
      store.settings.mediaRemaining - session.sheetsCount
    );
    saveStore();

    pushActivity(
      'print_completed',
      `Completed ${session.format} print (${session.sheetsCount} sheet${session.sheetsCount > 1 ? 's' : ''}${savedBtsCount > 0 ? `, ${savedBtsCount} BTS` : ''}${hasBoomerang ? ' + GIF' : ''})`,
      session.id
    );
    broadcastSse(adminSseClients, 'session_update', session);
    broadcastSse(adminSseClients, 'config_update', publicSettings(store.settings));

    const baseUrl =
      process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
        ? process.env.APP_URL.replace(/\/$/, '')
        : `${req.protocol}://${req.get('host')}`;

    res.json({
      ok: true,
      token: session.galleryToken,
      galleryUrl: `${baseUrl}/g/${session.galleryToken}`,
      imageUrl: `/api/gallery/${session.galleryToken}/image`,
      hasBoomerang,
      boomerangUrl: hasBoomerang ? `/api/gallery/${session.galleryToken}/boomerang` : null,
      btsCount: savedBtsCount,
      btsUrls: savedBtsUrls,
      session,
      mediaRemaining: store.settings.mediaRemaining,
    });
  });

  // Direct 1-click Wi-Fi IPP network print (Canon SELPHY, PIXMA, Epson, HP, Brother — 4×6 & A4)
  app.post('/api/print/selphy', requireBoothOrAdminAuth, async (req, res) => {
    const token = typeof req.body?.galleryToken === 'string' ? req.body.galleryToken.trim() : '';
    const copiesRaw = Number(req.body?.copies);
    const copies = Number.isFinite(copiesRaw) ? Math.max(1, Math.min(5, Math.round(copiesRaw))) : 1;
    const paperSize = req.body?.paperSize === 'a4' ? 'a4' : '4x6';
    const targetRaw = (store.settings.selphyPrinterIp || '').trim();

    const session = token ? store.sessions.find((s) => s.galleryToken === token) : undefined;
    const imgPath = session && session.hasImage ? resolveImagePath(session.galleryToken) : null;

    if (!targetRaw) {
      res.json({
        ok: true,
        mode: 'browser_print',
        printerModel: 'Wi-Fi Print',
        copies,
      });
      return;
    }

    // Strict SSRF guard: allow only LAN IPv4 or .local mDNS printer host, block loopback & link-local metadata
    const normalized = targetRaw.replace(/^ipps?:\/\//i, '').replace(/^https?:\/\//i, '').trim();
    const slashIdx = normalized.indexOf('/');
    const hostPort = slashIdx >= 0 ? normalized.slice(0, slashIdx) : normalized;
    const rawPath = slashIdx >= 0 ? normalized.slice(slashIdx) : '/ipp/print';
    const safePath = /^\/[a-zA-Z0-9._\-\/]{1,80}$/.test(rawPath) ? rawPath : '/ipp/print';
    const [rawHost, rawPort] = hostPort.split(':');
    const sanitizedHost = (rawHost || '').trim();
    const parsedPort = Number(rawPort);
    const port =
      Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 631;

    const isIpv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(sanitizedHost);
    const isMdns = /^[a-z0-9-]+\.local$/i.test(sanitizedHost);
    const blockedHost =
      !sanitizedHost ||
      sanitizedHost.startsWith('127.') ||
      sanitizedHost.startsWith('169.254.') ||
      sanitizedHost === '0.0.0.0' ||
      sanitizedHost.toLowerCase() === 'localhost';

    if (blockedHost || (!isIpv4 && !isMdns)) {
      res.json({
        ok: true,
        mode: 'browser_print',
        printerModel: 'Wi-Fi IPP',
        copies,
        note: 'Invalid LAN printer IP — using system print dialog.',
      });
      return;
    }

    if (!imgPath || !fs.existsSync(imgPath)) {
      res.json({
        ok: true,
        mode: 'browser_print',
        printerModel: 'Wi-Fi IPP',
        copies,
      });
      return;
    }

    try {
      const imgBuf = fs.readFileSync(imgPath);
      const ippUri = `ipp://${sanitizedHost}:${port}${safePath}`;
      const ippHttpUrl = `http://${sanitizedHost}:${port}${safePath}`;
      const buildIppAttr = (tag: number, name: string, value: string): Buffer => {
        const nBuf = Buffer.from(name, 'utf8');
        const vBuf = Buffer.from(value, 'utf8');
        const buf = Buffer.alloc(1 + 2 + nBuf.length + 2 + vBuf.length);
        let o = 0;
        buf.writeUInt8(tag, o);
        o += 1;
        buf.writeUInt16BE(nBuf.length, o);
        o += 2;
        nBuf.copy(buf, o);
        o += nBuf.length;
        buf.writeUInt16BE(vBuf.length, o);
        o += 2;
        vBuf.copy(buf, o);
        return buf;
      };
      const buildIppInt = (tag: number, name: string, val: number): Buffer => {
        const nBuf = Buffer.from(name, 'utf8');
        const buf = Buffer.alloc(1 + 2 + nBuf.length + 2 + 4);
        let o = 0;
        buf.writeUInt8(tag, o);
        o += 1;
        buf.writeUInt16BE(nBuf.length, o);
        o += 2;
        nBuf.copy(buf, o);
        o += nBuf.length;
        buf.writeUInt16BE(4, o);
        o += 2;
        buf.writeInt32BE(val, o);
        return buf;
      };

      const isJpeg = imgBuf.length >= 2 && imgBuf[0] === 0xff && imgBuf[1] === 0xd8;
      const docMime = isJpeg ? 'image/jpeg' : 'image/png';

      const profiles: { label: string; jobAttrs: Buffer[] }[] =
        paperSize === 'a4'
          ? [
              {
                label: 'iso-a4',
                jobAttrs: [
                  buildIppInt(0x21, 'copies', copies),
                  buildIppAttr(0x44, 'media', 'iso_a4_210x297mm'),
                ],
              },
              {
                label: 'na-letter',
                jobAttrs: [
                  buildIppInt(0x21, 'copies', copies),
                  buildIppAttr(0x44, 'media', 'na_letter_8.5x11in'),
                ],
              },
              {
                label: 'minimal',
                jobAttrs: [],
              },
            ]
          : [
              {
                label: '4x6-postcard',
                jobAttrs: [
                  buildIppInt(0x21, 'copies', copies),
                  buildIppAttr(0x44, 'media', 'na_index-4x6_4x6in'),
                ],
              },
              {
                label: 'hagaki-100x148mm',
                jobAttrs: [
                  buildIppInt(0x21, 'copies', copies),
                  buildIppAttr(0x44, 'media', 'jpn_hagaki_100x148mm'),
                ],
              },
              {
                label: 'minimal',
                jobAttrs: [],
              },
            ];

      let lastIppStatus = -1;
      for (const profile of profiles) {
        const header = Buffer.from([
          0x02, 0x00, // IPP 2.0
          0x00, 0x02, // Print-Job
          0x00, 0x00, 0x00, 0x01, // Request ID
          0x01, // operation-attributes-tag
        ]);
        const jobBlock =
          profile.jobAttrs.length > 0
            ? [Buffer.from([0x02]), ...profile.jobAttrs]
            : [];
        const ippPayload = Buffer.concat([
          header,
          buildIppAttr(0x47, 'attributes-charset', 'utf-8'),
          buildIppAttr(0x48, 'attributes-natural-language', 'en'),
          buildIppAttr(0x45, 'printer-uri', ippUri),
          buildIppAttr(0x42, 'requesting-user-name', store.settings.brandName || 'ClickMadi'),
          buildIppAttr(0x42, 'job-name', `ClickMadi-${token}`),
          buildIppAttr(0x49, 'document-format', docMime),
          ...jobBlock,
          Buffer.from([0x03]), // end-of-attributes-tag
          imgBuf,
        ]);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4500);
        const ippRes = await fetch(ippHttpUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/ipp' },
          body: ippPayload,
          signal: controller.signal,
        }).finally(() => clearTimeout(timeout));

        if (!ippRes.ok) continue;
        const respBuf = Buffer.from(await ippRes.arrayBuffer());
        // IPP response bytes 2..3 hold the real uint16 status-code (0x0000..0x0002 = success)
        const ippStatus = respBuf.length >= 4 ? respBuf.readUInt16BE(2) : -1;
        lastIppStatus = ippStatus;
        if (ippStatus >= 0 && ippStatus <= 0x0002) {
          if (profile.label === 'minimal' && copies > 1) {
            for (let c = 1; c < copies; c++) {
              await fetch(ippHttpUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/ipp' },
                body: ippPayload,
              }).catch(() => {});
            }
          }
          pushActivity(
            'printer_ipp',
            `Sent ${copies} ${paperSize.toUpperCase()} sheet(s) via Wi-Fi IPP (${sanitizedHost}:${port}${safePath}, ${profile.label})`,
            session?.id
          );
          res.json({
            ok: true,
            mode: 'ipp_direct',
            printerModel: 'Wi-Fi IPP Printer',
            copies,
            paperSize,
            host: sanitizedHost,
            profile: profile.label,
          });
          return;
        }
      }

      if (lastIppStatus >= 0) {
        res.json({
          ok: true,
          mode: 'browser_print',
          printerModel: 'Wi-Fi IPP Printer',
          copies,
          note: `Printer rejected IPP job (status 0x${lastIppStatus.toString(16)}) — falling back to system print.`,
        });
        return;
      }
    } catch {
      // Fallback gracefully to browser OS Canon SELPHY CP1500 print dialog
    }

    res.json({
      ok: true,
      mode: 'browser_print',
      printerModel: 'Canon SELPHY CP1500',
      copies,
    });
  });

  app.get('/api/sessions', requireBoothOrAdminAuth, (_req, res) => {
    const todayKey = new Date().toISOString().slice(0, 10);
    const todaySessions = store.sessions.filter((s) => s.createdAt.startsWith(todayKey));
    const printedToday = todaySessions.filter((s) => s.status === 'printed');
    const totalRevenueInr = store.payments
      .filter((p) => p.status === 'paid')
      .reduce((acc, p) => acc + p.amountInr, 0);

    res.json({
      sessions: store.sessions,
      summary: {
        totalSessions: store.sessions.length,
        todayCount: printedToday.length,
        totalSheetsPrinted: store.sessions
          .filter((s) => s.status === 'printed')
          .reduce((acc, s) => acc + s.sheetsCount, 0),
        totalRevenueInr,
        mediaRemaining: store.settings.mediaRemaining,
        mediaCapacity: store.settings.mediaCapacity,
      },
    });
  });

  app.delete('/api/sessions/:id', requireBoothOrAdminAuth, (req, res) => {
    const idx = store.sessions.findIndex((s) => s.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const [removed] = store.sessions.splice(idx, 1);
    deleteSessionImages(removed.galleryToken);
    saveStore();
    res.json({ ok: true });
  });

  app.get('/api/gallery/:token', (req, res) => {
    purgeExpiredImagesAndOrders();
    const session = store.sessions.find((s) => s.galleryToken === req.params.token);
    if (!session) {
      res.status(404).json({ error: 'Photo link not found or expired' });
      return;
    }
    const expired = new Date(session.expiresAt).getTime() <= Date.now();
    const btsFiles = !expired ? findBtsFiles(session.galleryToken) : [];
    const gifPath = !expired ? resolveBoomerangPath(session.galleryToken) : null;
    const hasBoomerang = Boolean(gifPath && fs.existsSync(gifPath));
    res.json({
      token: session.galleryToken,
      ready: session.hasImage && !expired,
      expired,
      format: session.format,
      style: session.style,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      brandName: store.settings.brandName,
      imageUrl: `/api/gallery/${session.galleryToken}/image`,
      hasBoomerang,
      boomerangUrl: hasBoomerang ? `/api/gallery/${session.galleryToken}/boomerang` : null,
      btsCount: btsFiles.length,
      btsUrls: btsFiles.map((f) => `/api/gallery/${session.galleryToken}/bts/${f.index}`),
    });
  });

  app.get('/api/gallery/:token/image', (req, res) => {
    purgeExpiredImagesAndOrders();
    const session = store.sessions.find((s) => s.galleryToken === req.params.token);
    if (!session || !session.hasImage) {
      res.status(404).send('Photo not ready or expired');
      return;
    }
    const imgPath = resolveImagePath(session.galleryToken);
    if (!imgPath || !fs.existsSync(imgPath)) {
      res.status(404).send('Image file missing');
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="click-madi-${session.galleryToken}.png"`
      );
    }
    fs.createReadStream(imgPath).pipe(res);
  });

  app.get('/api/gallery/:token/bts/:index', (req, res) => {
    purgeExpiredImagesAndOrders();
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index >= 12) {
      res.status(400).send('Invalid photo index');
      return;
    }
    const session = store.sessions.find((s) => s.galleryToken === req.params.token);
    if (!session || new Date(session.expiresAt).getTime() <= Date.now()) {
      res.status(404).send('Photo not ready or expired');
      return;
    }
    const found = findBtsFile(session.galleryToken, index);
    if (!found) {
      res.status(404).send('Behind-the-scenes photo not found');
      return;
    }
    res.setHeader('Content-Type', found.mime);
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="click-madi-${session.galleryToken}-bts-${index + 1}.${found.ext}"`
      );
    }
    fs.createReadStream(found.filePath).pipe(res);
  });

  app.get('/api/gallery/:token/boomerang', (req, res) => {
    purgeExpiredImagesAndOrders();
    const session = store.sessions.find((s) => s.galleryToken === req.params.token);
    if (!session || new Date(session.expiresAt).getTime() <= Date.now()) {
      res.status(404).send('Boomerang not ready or expired');
      return;
    }
    const gifPath = resolveBoomerangPath(session.galleryToken);
    if (!gifPath || !fs.existsSync(gifPath)) {
      res.status(404).send('Boomerang GIF not found');
      return;
    }
    res.setHeader('Content-Type', 'image/gif');
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="click-madi-${session.galleryToken}-boomerang.gif"`
      );
    }
    fs.createReadStream(gifPath).pipe(res);
  });

  // Mobile QR landing page
  app.get('/g/:token', (req, res) => {
    purgeExpiredImagesAndOrders();
    const token = req.params.token;
    const session = store.sessions.find((s) => s.galleryToken === token);
    const brand = escapeHtml(store.settings.brandName);

    if (!session) {
      res.status(404).send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${brand} — Link Expired</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#141311; color:#f5f2eb; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center; }
    .card { max-width:420px; background:#1e1c19; border:1px solid #2e2a24; border-radius:16px; padding:32px 24px; }
    h1 { margin:0 0 12px; font-size:24px; }
    p { margin:0; color:#b8b1a3; line-height:1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Photo Link Expired</h1>
    <p>This photo session has expired or is no longer available on the kiosk.</p>
  </div>
</body>
</html>`);
      return;
    }

    const imgUrl = `/api/gallery/${encodeURIComponent(token)}/image`;
    const downloadUrl = `${imgUrl}?download=1`;
    const formatLabel = session.format === 'newspaper' ? 'Newspaper Edition' : 'Photo Strip';
    const createdLabel = new Date(session.createdAt).toLocaleString();
    const btsFiles = findBtsFiles(token);
    const btsUrls = btsFiles.map((f) => ({
      url: `/api/gallery/${encodeURIComponent(token)}/bts/${f.index}`,
      downloadUrl: `/api/gallery/${encodeURIComponent(token)}/bts/${f.index}?download=1`,
      filename: `click-madi-${escapeHtml(token)}-bts-${f.index + 1}.${f.ext}`,
      label: `Pose ${f.index + 1}`,
    }));

    if (!session.hasImage) {
      res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="2" />
  <title>Preparing your photos — ${brand}</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#141311; color:#f5f2eb; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center; }
    .card { max-width:420px; background:#1e1c19; border:1px solid #2e2a24; border-radius:16px; padding:32px 24px; }
    h1 { margin:0 0 12px; font-size:24px; }
    p { margin:0; color:#b8b1a3; line-height:1.5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Preparing your photos...</h1>
    <p>Your printed ${escapeHtml(formatLabel)} and behind-the-scenes photos from ${brand} are finishing up. This page refreshes automatically.</p>
  </div>
</body>
</html>`);
      return;
    }

    const gifPath = resolveBoomerangPath(token);
    const hasBoomerang = Boolean(gifPath && fs.existsSync(gifPath));
    const boomerangUrl = `/api/gallery/${encodeURIComponent(token)}/boomerang`;
    const boomerangDlUrl = `${boomerangUrl}?download=1`;

    const boomerangHtml = hasBoomerang
      ? `
    <section class="bts-section">
      <div class="section-head">
        <h2>Animated Boomerang GIF</h2>
        <a class="btn-mini" href="${escapeHtml(boomerangDlUrl)}" download="click-madi-${escapeHtml(token)}-boomerang.gif">Save GIF</a>
      </div>
      <div class="frame">
        <img src="${escapeHtml(boomerangUrl)}" alt="Animated Boomerang GIF" />
      </div>
    </section>`
      : '';

    const btsGridHtml =
      btsUrls.length > 0
        ? `
    <section class="bts-section">
      <div class="section-head">
        <h2>Behind-the-Scenes Photos (${btsUrls.length})</h2>
        <button id="downloadAllBtn" class="btn-mini" type="button">Download All</button>
      </div>
      <div class="bts-grid">
        ${btsUrls
          .map(
            (item) => `
        <div class="bts-card">
          <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.label)}" loading="lazy" />
          <a class="bts-dl" href="${escapeHtml(item.downloadUrl)}" download="${item.filename}">Save ${escapeHtml(item.label)}</a>
        </div>`
          )
          .join('')}
      </div>
    </section>`
        : '';

    const allDownloadItems = [
      { url: downloadUrl, filename: `click-madi-${token}-print.png` },
      ...(hasBoomerang
        ? [{ url: boomerangDlUrl, filename: `click-madi-${token}-boomerang.gif` }]
        : []),
      ...btsUrls.map((b) => ({ url: b.downloadUrl, filename: b.filename })),
    ];

    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Your Photos — ${brand}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#141311; color:#f5f2eb; min-height:100vh; display:flex; flex-direction:column; align-items:center; padding:24px 16px 48px; }
    .wrap { width:100%; max-width:560px; display:flex; flex-direction:column; gap:18px; }
    header { display:flex; justify-content:space-between; align-items:baseline; gap:12px; border-bottom:1px solid #2e2a24; padding-bottom:12px; }
    .brand { font-size:20px; font-weight:700; letter-spacing:-0.02em; }
    .meta { font-size:13px; color:#a89f91; text-align:right; }
    .section-title { margin:0 0 8px; font-size:14px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#f59e0b; }
    .frame { background:#1e1c19; border:1px solid #2e2a24; border-radius:12px; padding:12px; }
    img { width:100%; height:auto; display:block; border-radius:8px; }
    .actions { display:grid; grid-template-columns:1fr; gap:10px; }
    @media (min-width: 440px) { .actions { grid-template-columns: 1fr 1fr; } }
    .btn { display:flex; align-items:center; justify-content:center; width:100%; min-height:54px; text-align:center; background:#f59e0b; color:#141311; font-weight:700; font-size:16px; padding:14px 18px; border-radius:12px; text-decoration:none; border:0; cursor:pointer; }
    .btn-secondary { background:#26231e; color:#f5f2eb; border:1px solid #3a342b; }
    .bts-section { margin-top:8px; border-top:1px solid #2e2a24; padding-top:18px; display:flex; flex-direction:column; gap:12px; }
    .section-head { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
    .section-head h2 { margin:0; font-size:16px; font-weight:700; color:#f5f2eb; }
    .btn-mini { background:#26231e; color:#f59e0b; border:1px solid #4a3f28; border-radius:10px; padding:10px 14px; font-size:13px; font-weight:700; cursor:pointer; }
    .bts-grid { display:grid; grid-template-columns: repeat(2, 1fr); gap:10px; }
    .bts-card { background:#1e1c19; border:1px solid #2e2a24; border-radius:12px; padding:8px; display:flex; flex-direction:column; gap:8px; }
    .bts-card img { aspect-ratio: 4 / 3; object-fit:cover; }
    .bts-dl { display:block; text-align:center; background:#2b261f; color:#f5f2eb; text-decoration:none; font-size:13px; font-weight:600; padding:10px 8px; border-radius:8px; }
    .note { text-align:center; font-size:13px; color:#8f877a; margin:0; line-height:1.5; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">${brand}</div>
      <div class="meta">${escapeHtml(formatLabel)} · ${escapeHtml(createdLabel)}</div>
    </header>
    <div>
      <div class="section-title">Printed Photo</div>
      <div class="frame">
        <img src="${imgUrl}" alt="${brand} printed photo" />
      </div>
    </div>
    <div class="actions">
      <a class="btn" href="${downloadUrl}" download="click-madi-${escapeHtml(token)}.png">Download Printed Photo</a>
      <button id="shareBtn" class="btn btn-secondary" type="button">Share Photo</button>
    </div>
    ${boomerangHtml}
    ${btsGridHtml}
    <p id="shareHint" class="note">Long-press any photo above to save directly to your camera roll. Link expires in ${store.settings.galleryRetentionHours} hours.</p>
  </div>
  <script>
    (function () {
      var shareBtn = document.getElementById('shareBtn');
      var shareHint = document.getElementById('shareHint');
      if (shareBtn) {
        shareBtn.addEventListener('click', function () {
          shareBtn.disabled = true;
          var originalText = shareBtn.textContent;
          shareBtn.textContent = 'Preparing...';
          fetch(${JSON.stringify(imgUrl)})
            .then(function (r) { return r.blob(); })
            .then(function (blob) {
              var file = new File([blob], 'click-madi-${escapeHtml(token)}.png', { type: 'image/png' });
              if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
                return navigator.share({
                  files: [file],
                  title: ${JSON.stringify(`${store.settings.brandName} Photo`)}
                });
              }
              if (navigator.share) {
                return navigator.share({
                  title: ${JSON.stringify(`${store.settings.brandName} Photo`)},
                  url: window.location.href
                });
              }
              if (navigator.clipboard && navigator.clipboard.writeText) {
                return navigator.clipboard.writeText(window.location.href).then(function () {
                  if (shareHint) shareHint.textContent = 'Photo link copied to clipboard!';
                });
              }
            })
            .catch(function () {})
            .finally(function () {
              shareBtn.disabled = false;
              shareBtn.textContent = originalText;
            });
        });
      }

      var downloadAllBtn = document.getElementById('downloadAllBtn');
      if (downloadAllBtn) {
        var files = ${JSON.stringify(allDownloadItems)};
        downloadAllBtn.addEventListener('click', function () {
          downloadAllBtn.disabled = true;
          downloadAllBtn.textContent = 'Downloading...';
          files.forEach(function (f, idx) {
            setTimeout(function () {
              var a = document.createElement('a');
              a.href = f.url;
              a.download = f.filename;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              if (idx === files.length - 1) {
                setTimeout(function () {
                  downloadAllBtn.disabled = false;
                  downloadAllBtn.textContent = 'Download All';
                }, 800);
              }
            }, idx * 450);
          });
        });
      }
    })();
  </script>
</body>
</html>`);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
export class ErrorOverlay extends HTMLElement {
  constructor() { super(); }
  close() { this.parentNode?.removeChild(this); }
}
if (globalThis.customElements && !globalThis.customElements.get("vite-error-overlay")) {
  globalThis.customElements.define("vite-error-overlay", ErrorOverlay);
}
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.parentNode?.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== "." && url[0] !== "/")) return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return \`\${pathname}?\${queryToInject}\${search ? "&" + search.slice(1) : ""}\${hash || ""}\`;
}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);

  // --- Real-time Binary WebSocket Live Video Relay (/ws/live-video) ---
  type LiveVideoQuality = 'saver' | 'smooth' | 'hd';
  type LiveVideoSource = 'idle' | 'live' | 'simulated' | 'error';

  const ALLOWED_VIDEO_QUALITIES = new Set<LiveVideoQuality>(['saver', 'smooth', 'hd']);
  const ALLOWED_VIDEO_SOURCES = new Set<LiveVideoSource>(['idle', 'live', 'simulated', 'error']);
  const ALLOWED_VIDEO_CONTROLS = new Set([
    'set_quality',
    'flip_camera',
    'toggle_fill_light',
    'toggle_mirror',
    'request_keyframe',
  ]);
  const ADMIN_MAX_BUFFERED_BYTES = 512 * 1024;

  const parseRawCookies = (cookieHeader?: string): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!cookieHeader) return out;
    for (const pair of cookieHeader.split(';')) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
    return out;
  };

  let boothVideoSocket: (WebSocket & { isAlive?: boolean }) | null = null;
  const adminVideoSockets = new Set<WebSocket & { isAlive?: boolean }>();

  const liveVideoState: {
    source: LiveVideoSource;
    width: number;
    height: number;
    quality: LiveVideoQuality;
    facing: 'user' | 'environment';
    error: string | null;
  } = {
    source: 'idle',
    width: 640,
    height: 480,
    quality: 'smooth',
    facing: store.settings.cameraFacing === 'environment' ? 'environment' : 'user',
    error: null,
  };

  const broadcastVideoStatus = () => {
    const payload = JSON.stringify({
      type: 'status',
      boothOnline: Boolean(boothVideoSocket && boothVideoSocket.readyState === WebSocket.OPEN),
      viewerCount: adminVideoSockets.size,
      source: liveVideoState.source,
      width: liveVideoState.width,
      height: liveVideoState.height,
      quality: liveVideoState.quality,
      facing: liveVideoState.facing,
      error: liveVideoState.error,
    });
    for (const client of adminVideoSockets) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(payload);
        } catch {
          // ignore send errors
        }
      }
    }
  };

  const notifyBoothViewerCount = () => {
    if (boothVideoSocket && boothVideoSocket.readyState === WebSocket.OPEN) {
      try {
        boothVideoSocket.send(
          JSON.stringify({ type: 'viewer_count', count: adminVideoSockets.size })
        );
      } catch {
        // ignore send errors
      }
    }
  };

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      socket.destroy();
      return;
    }

    if (parsedUrl.pathname !== '/ws/live-video') {
      return;
    }

    const role = parsedUrl.searchParams.get('role');
    const queryToken = parsedUrl.searchParams.get('token') || '';
    const cookies = parseRawCookies(req.headers.cookie);

    const hasValidAdmin =
      (queryToken && verifyAdminToken(queryToken)) ||
      (cookies[ADMIN_COOKIE_NAME] && verifyAdminToken(cookies[ADMIN_COOKIE_NAME]));
    const hasValidBooth =
      cookies[BOOTH_COOKIE_NAME] && verifyBoothCookieToken(cookies[BOOTH_COOKIE_NAME]);

    const authorized =
      (role === 'admin' && hasValidAdmin) ||
      (role === 'booth' && (hasValidBooth || hasValidAdmin));

    if (!authorized) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const aliveWs = ws as WebSocket & { isAlive?: boolean };
      aliveWs.isAlive = true;
      aliveWs.on('pong', () => {
        aliveWs.isAlive = true;
      });

      if (role === 'booth') {
        if (boothVideoSocket && boothVideoSocket !== aliveWs) {
          try {
            boothVideoSocket.close(1000, 'Replaced by newer booth connection');
          } catch {
            // ignore
          }
        }
        boothVideoSocket = aliveWs;
        notifyBoothViewerCount();
        // Push active quality preset so booth matches current admin preference
        try {
          aliveWs.send(
            JSON.stringify({
              type: 'control',
              action: 'set_quality',
              quality: liveVideoState.quality,
            })
          );
        } catch {
          // ignore
        }
        broadcastVideoStatus();

        aliveWs.on('message', (data, isBinary) => {
          if (isBinary) {
            if (adminVideoSockets.size === 0) return;
            for (const viewer of adminVideoSockets) {
              if (
                viewer.readyState === WebSocket.OPEN &&
                viewer.bufferedAmount < ADMIN_MAX_BUFFERED_BYTES
              ) {
                try {
                  viewer.send(data, { binary: true });
                } catch {
                  // ignore individual slow viewer errors
                }
              }
            }
            return;
          }

          try {
            const parsed = JSON.parse(data.toString('utf-8')) as {
              type?: string;
              source?: LiveVideoSource;
              width?: number;
              height?: number;
              quality?: LiveVideoQuality;
              facing?: 'user' | 'environment';
              error?: string | null;
            };
            if (parsed.type === 'meta') {
              if (parsed.source && ALLOWED_VIDEO_SOURCES.has(parsed.source)) {
                liveVideoState.source = parsed.source;
              }
              if (typeof parsed.width === 'number' && parsed.width > 0 && parsed.width <= 1920) {
                liveVideoState.width = Math.round(parsed.width);
              }
              if (typeof parsed.height === 'number' && parsed.height > 0 && parsed.height <= 1440) {
                liveVideoState.height = Math.round(parsed.height);
              }
              if (parsed.quality && ALLOWED_VIDEO_QUALITIES.has(parsed.quality)) {
                liveVideoState.quality = parsed.quality;
              }
              if (parsed.facing === 'user' || parsed.facing === 'environment') {
                liveVideoState.facing = parsed.facing;
              }
              liveVideoState.error =
                typeof parsed.error === 'string' ? parsed.error.slice(0, 220) : null;
              broadcastVideoStatus();
            }
          } catch {
            // ignore malformed booth meta message
          }
        });

        aliveWs.on('close', () => {
          if (boothVideoSocket === aliveWs) {
            boothVideoSocket = null;
            liveVideoState.source = 'idle';
            broadcastVideoStatus();
          }
        });

        aliveWs.on('error', () => {
          // close event handles cleanup
        });
      } else {
        // Admin viewer socket
        adminVideoSockets.add(aliveWs);
        broadcastVideoStatus();
        notifyBoothViewerCount();
        if (boothVideoSocket && boothVideoSocket.readyState === WebSocket.OPEN) {
          try {
            boothVideoSocket.send(
              JSON.stringify({ type: 'control', action: 'request_keyframe' })
            );
          } catch {
            // ignore
          }
        }

        aliveWs.on('message', (data, isBinary) => {
          if (isBinary) return;
          try {
            const parsed = JSON.parse(data.toString('utf-8')) as {
              type?: string;
              action?: string;
              quality?: LiveVideoQuality;
            };
            if (parsed.type !== 'control' || !parsed.action) return;
            if (!ALLOWED_VIDEO_CONTROLS.has(parsed.action)) return;

            const outbound: { type: 'control'; action: string; quality?: LiveVideoQuality } = {
              type: 'control',
              action: parsed.action,
            };

            if (parsed.action === 'set_quality') {
              if (!parsed.quality || !ALLOWED_VIDEO_QUALITIES.has(parsed.quality)) return;
              liveVideoState.quality = parsed.quality;
              outbound.quality = parsed.quality;
              broadcastVideoStatus();
            }

            if (boothVideoSocket && boothVideoSocket.readyState === WebSocket.OPEN) {
              boothVideoSocket.send(JSON.stringify(outbound));
            }
          } catch {
            // ignore malformed viewer message
          }
        });

        aliveWs.on('close', () => {
          adminVideoSockets.delete(aliveWs);
          notifyBoothViewerCount();
          broadcastVideoStatus();
        });

        aliveWs.on('error', () => {
          adminVideoSockets.delete(aliveWs);
        });
      }
    });
  });

  const wsHeartbeat = setInterval(() => {
    if (boothVideoSocket) {
      if (boothVideoSocket.isAlive === false) {
        try {
          boothVideoSocket.terminate();
        } catch {
          // ignore
        }
        boothVideoSocket = null;
        liveVideoState.source = 'idle';
        broadcastVideoStatus();
      } else {
        boothVideoSocket.isAlive = false;
        try {
          boothVideoSocket.ping();
        } catch {
          // ignore
        }
      }
    }
    for (const viewer of adminVideoSockets) {
      if (viewer.isAlive === false) {
        adminVideoSockets.delete(viewer);
        try {
          viewer.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      viewer.isAlive = false;
      try {
        viewer.ping();
      } catch {
        // ignore
      }
    }
  }, 20000);

  server.on('close', () => {
    clearInterval(wsHeartbeat);
    try {
      wss.close();
    } catch {
      // ignore
    }
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Click Madi kiosk server running on http://0.0.0.0:${PORT}`);
  });
}

function validatePaymentPatch(patch: Partial<KioskSettings>): string | null {
  const privateMode = patch.privateMode ?? store.settings.privateMode;
  const gateway = patch.paymentGateway ?? store.settings.paymentGateway;
  const vpa = normalizeUpiVpa(patch.upiVpa ?? store.settings.upiVpa ?? '');

  if (!privateMode && gateway === 'upi_direct' && !/^[a-z0-9._-]{2,}@[a-z0-9.-]{2,}$/i.test(vpa)) {
    return 'Enter a valid Merchant UPI ID (e.g. name@okaxis or merchant@ybl) for Direct UPI';
  }
  if (!privateMode && gateway === 'razorpay' && !isRazorpayConfigured()) {
    return 'Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server environment secrets first';
  }
  return null;
}

function applySettingsPatch(
  patch: Partial<KioskSettings> & { hasPin?: boolean; razorpayConfigured?: boolean }
): void {
  const { hasPin: _hasPin, razorpayConfigured: _rzpCfg, ...cleanPatch } = patch;
  const next: KioskSettings = {
    ...store.settings,
    ...cleanPatch,
    prices: {
      ...store.settings.prices,
      ...(cleanPatch.prices || {}),
    },
  };
  if (typeof next.upiVpa === 'string') {
    next.upiVpa = normalizeUpiVpa(next.upiVpa);
  }
  const allowedGateways = ['mock', 'upi_direct', 'razorpay'] as const;
  if (!allowedGateways.includes(next.paymentGateway)) {
    next.paymentGateway = store.settings.paymentGateway;
  }

  next.poseCount = Math.max(1, Math.min(8, Number(next.poseCount) || 3));
  next.countdownSeconds = Math.max(1, Math.min(10, Number(next.countdownSeconds) || 3));
  next.idleSeconds = Math.max(10, Math.min(120, Number(next.idleSeconds) || 22));
  next.thanksSeconds = Math.max(5, Math.min(90, Number(next.thanksSeconds) || 20));
  next.paymentTimeoutSeconds = Math.max(
    30,
    Math.min(600, Number(next.paymentTimeoutSeconds) || 180)
  );
  next.galleryRetentionHours = Math.max(
    1,
    Math.min(168, Number(next.galleryRetentionHours) || 24)
  );
  next.mediaCapacity = Math.max(10, Math.min(2000, Number(next.mediaCapacity) || 200));
  next.mediaRemaining = Math.max(
    0,
    Math.min(next.mediaCapacity, Number(next.mediaRemaining ?? store.settings.mediaRemaining))
  );

  const allowedThemes = ['cream', 'obsidian', 'blush', 'sage', 'gold', 'rose'] as const;
  if (!allowedThemes.includes(next.stripTheme)) {
    next.stripTheme = store.settings.stripTheme || 'cream';
  }
  next.newspaperSubheadline =
    typeof next.newspaperSubheadline === 'string'
      ? next.newspaperSubheadline.trim().slice(0, 140)
      : store.settings.newspaperSubheadline;
  next.studioFillLight = Boolean(next.studioFillLight);
  next.voicePromptsEnabled =
    typeof cleanPatch.voicePromptsEnabled === 'boolean'
      ? cleanPatch.voicePromptsEnabled
      : Boolean(store.settings.voicePromptsEnabled ?? true);
  next.eventLogoEnabled =
    typeof cleanPatch.eventLogoEnabled === 'boolean'
      ? cleanPatch.eventLogoEnabled
      : Boolean(store.settings.eventLogoEnabled);
  next.lowPaperThreshold = Math.max(
    1,
    Math.min(500, Math.round(Number(next.lowPaperThreshold ?? store.settings.lowPaperThreshold) || 20))
  );
  next.gstPercent = Math.max(
    0,
    Math.min(50, Number(next.gstPercent ?? store.settings.gstPercent) || 0)
  );
  next.gstin =
    typeof next.gstin === 'string' ? next.gstin.trim().toUpperCase().slice(0, 20) : store.settings.gstin || '';
  next.printerProfile =
    next.printerProfile === 'system_default' ? 'system_default' : 'canon_selphy_cp1500';
  next.selphyPrinterIp =
    typeof next.selphyPrinterIp === 'string' ? next.selphyPrinterIp.trim().slice(0, 120) : '';
  next.kioskLocked =
    typeof cleanPatch.kioskLocked === 'boolean'
      ? cleanPatch.kioskLocked
      : typeof store.settings.kioskLocked === 'boolean'
        ? store.settings.kioskLocked
        : true;

  if (typeof patch.operatorPin === 'string' && patch.operatorPin.trim().length >= 4) {
    next.operatorPin = patch.operatorPin.trim();
  } else {
    next.operatorPin = store.settings.operatorPin;
  }

  store.settings = next;
  liveTelemetry.outOfService = next.outOfService;
  saveStore();
}

startServer();

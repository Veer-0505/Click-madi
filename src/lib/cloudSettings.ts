import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import type {
  KioskSession,
  KioskSettings,
  NewspaperSize,
  PaymentGatewayMode,
  PrinterProfile,
  PublicKioskConfig,
  StripTheme,
} from './kioskTypes';

const SETTINGS_COLLECTION = 'settings';
const SETTINGS_DOC_ID = 'booth';
const SETTINGS_PATH = `${SETTINGS_COLLECTION}/${SETTINGS_DOC_ID}`;
const AUDIT_LOGS_COLLECTION = 'auditLogs';

const ALLOWED_GATEWAYS: readonly PaymentGatewayMode[] = ['mock', 'upi_direct', 'razorpay'];
const ALLOWED_THEMES: readonly StripTheme[] = ['cream', 'obsidian', 'blush', 'sage', 'gold', 'rose'];
const ALLOWED_NEWSPAPER_SIZES: readonly NewspaperSize[] = ['5x7', '6x8'];
const ALLOWED_PRINTER_PROFILES: readonly PrinterProfile[] = ['canon_selphy_cp1500', 'system_default'];
const ALLOWED_CAMERA_FACINGS: readonly ('user' | 'environment')[] = ['user', 'environment'];

export interface CloudBoothSettings {
  privateMode: boolean;
  paymentGateway: PaymentGatewayMode;
  upiVpa: string;
  upiMerchantName: string;
  priceNewspaper: number;
  priceStrip6: number;
  priceStrip12: number;
  priceStrip18: number;
  brandName: string;
  brandFooter: string;
  stripTheme: StripTheme;
  newspaperSize: NewspaperSize;
  newspaperMasthead: string;
  newspaperHeadline: string;
  newspaperSubheadline: string;
  printerProfile: PrinterProfile;
  selphyPrinterIp: string;
  poseCount: number;
  countdownSeconds: number;
  idleSeconds: number;
  thanksSeconds: number;
  paymentTimeoutSeconds: number;
  galleryRetentionHours: number;
  lowPaperThreshold: number;
  gstPercent: number;
  gstin: string;
  soundEnabled: boolean;
  voicePromptsEnabled: boolean;
  autoPrintDialog: boolean;
  studioFillLight: boolean;
  mirrorPreview: boolean;
  simulatedCamera: boolean;
  cameraFacing: 'user' | 'environment';
  eventLogoEnabled: boolean;
  outOfService: boolean;
  outOfServiceMessage: string;
  kioskLocked: boolean;
  announcement: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
  updatedBy: string;
}

export interface PaymentAuditLogEntry {
  id: string;
  settingId: string;
  previousGateway: PaymentGatewayMode;
  nextGateway: PaymentGatewayMode;
  changedByUid: string;
  changedByEmail: string;
  createdAt?: Timestamp | null;
}

function clampString(val: unknown, maxLen: number, fallback = ''): string {
  const s = typeof val === 'string' ? val.trim() : fallback;
  return s.slice(0, maxLen);
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeGateway(val: unknown, fallback: PaymentGatewayMode = 'mock'): PaymentGatewayMode {
  return typeof val === 'string' && ALLOWED_GATEWAYS.includes(val as PaymentGatewayMode)
    ? (val as PaymentGatewayMode)
    : fallback;
}

function sanitizeTheme(val: unknown, fallback: StripTheme = 'cream'): StripTheme {
  return typeof val === 'string' && ALLOWED_THEMES.includes(val as StripTheme)
    ? (val as StripTheme)
    : fallback;
}

function sanitizeNewspaperSize(val: unknown, fallback: NewspaperSize = '5x7'): NewspaperSize {
  return typeof val === 'string' && ALLOWED_NEWSPAPER_SIZES.includes(val as NewspaperSize)
    ? (val as NewspaperSize)
    : fallback;
}

function sanitizePrinterProfile(
  val: unknown,
  fallback: PrinterProfile = 'system_default'
): PrinterProfile {
  return typeof val === 'string' && ALLOWED_PRINTER_PROFILES.includes(val as PrinterProfile)
    ? (val as PrinterProfile)
    : fallback;
}

function sanitizeCameraFacing(
  val: unknown,
  fallback: 'user' | 'environment' = 'user'
): 'user' | 'environment' {
  return typeof val === 'string' && ALLOWED_CAMERA_FACINGS.includes(val as 'user' | 'environment')
    ? (val as 'user' | 'environment')
    : fallback;
}

export function sanitizeBoothPayload(
  base: Partial<KioskSettings | PublicKioskConfig>,
  patch: Partial<KioskSettings>,
  uid: string
): Omit<CloudBoothSettings, 'createdAt' | 'updatedAt'> {
  const merged = {
    ...base,
    ...patch,
    prices: {
      newspaper: 249,
      strip_6: 199,
      strip_12: 349,
      strip_18: 499,
      ...(base.prices || {}),
      ...(patch.prices || {}),
    },
  };

  return {
    privateMode: Boolean(merged.privateMode),
    paymentGateway: sanitizeGateway(merged.paymentGateway, 'mock'),
    upiVpa: clampString(merged.upiVpa, 100, ''),
    upiMerchantName: clampString(merged.upiMerchantName, 80, 'Click Madi Studio'),
    priceNewspaper: clampNumber(merged.prices.newspaper, 0, 100000, 249),
    priceStrip6: clampNumber(merged.prices.strip_6, 0, 100000, 199),
    priceStrip12: clampNumber(merged.prices.strip_12, 0, 100000, 349),
    priceStrip18: clampNumber(merged.prices.strip_18, 0, 100000, 499),
    brandName: clampString(merged.brandName, 80, 'Click Madi'),
    brandFooter: clampString(merged.brandFooter, 120, 'CLICK MADI STUDIO'),
    stripTheme: sanitizeTheme(merged.stripTheme, 'cream'),
    newspaperSize: sanitizeNewspaperSize(merged.newspaperSize, '5x7'),
    newspaperMasthead: clampString(merged.newspaperMasthead, 120, 'THE CLICK MADI CHRONICLE'),
    newspaperHeadline: clampString(merged.newspaperHeadline, 140, 'SPECIAL EDITION: STUDIO PORTRAIT'),
    newspaperSubheadline: clampString(
      merged.newspaperSubheadline,
      140,
      'Captured live in the private studio booth — keepsake broadsheet front page.'
    ),
    printerProfile: sanitizePrinterProfile(merged.printerProfile, 'system_default'),
    selphyPrinterIp: clampString(merged.selphyPrinterIp, 120, ''),
    poseCount: Math.round(clampNumber(merged.poseCount, 1, 8, 3)),
    countdownSeconds: Math.round(clampNumber(merged.countdownSeconds, 1, 10, 3)),
    idleSeconds: Math.round(clampNumber(merged.idleSeconds, 10, 120, 22)),
    thanksSeconds: Math.round(clampNumber(merged.thanksSeconds, 5, 90, 20)),
    paymentTimeoutSeconds: Math.round(clampNumber(merged.paymentTimeoutSeconds, 30, 600, 180)),
    galleryRetentionHours: Math.round(clampNumber(merged.galleryRetentionHours, 1, 168, 24)),
    lowPaperThreshold: Math.round(clampNumber(merged.lowPaperThreshold, 1, 500, 20)),
    gstPercent: clampNumber(merged.gstPercent, 0, 50, 0),
    gstin: clampString(merged.gstin, 20, '').toUpperCase(),
    soundEnabled: merged.soundEnabled !== false,
    voicePromptsEnabled: merged.voicePromptsEnabled !== false,
    autoPrintDialog: merged.autoPrintDialog !== false,
    studioFillLight: Boolean(merged.studioFillLight),
    mirrorPreview: merged.mirrorPreview !== false,
    simulatedCamera: Boolean(merged.simulatedCamera),
    cameraFacing: sanitizeCameraFacing(merged.cameraFacing, 'user'),
    eventLogoEnabled: Boolean(merged.eventLogoEnabled),
    outOfService: Boolean(merged.outOfService),
    outOfServiceMessage: clampString(
      merged.outOfServiceMessage,
      200,
      'Photo booth temporarily paused by operator. Back shortly.'
    ),
    kioskLocked: merged.kioskLocked !== false,
    announcement: clampString(merged.announcement, 200, ''),
    updatedBy: uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128),
  };
}

export function cloudSettingsToPatch(cloud: CloudBoothSettings): Partial<KioskSettings> {
  return {
    privateMode: cloud.privateMode,
    paymentGateway: cloud.paymentGateway,
    upiVpa: cloud.upiVpa,
    upiMerchantName: cloud.upiMerchantName,
    prices: {
      newspaper: cloud.priceNewspaper,
      strip_6: cloud.priceStrip6,
      strip_12: cloud.priceStrip12,
      strip_18: cloud.priceStrip18,
    },
    brandName: cloud.brandName,
    brandFooter: cloud.brandFooter,
    stripTheme: cloud.stripTheme,
    newspaperSize: cloud.newspaperSize,
    newspaperMasthead: cloud.newspaperMasthead,
    newspaperHeadline: cloud.newspaperHeadline,
    newspaperSubheadline: cloud.newspaperSubheadline,
    printerProfile: cloud.printerProfile,
    selphyPrinterIp: cloud.selphyPrinterIp,
    poseCount: cloud.poseCount,
    countdownSeconds: cloud.countdownSeconds,
    idleSeconds: cloud.idleSeconds,
    thanksSeconds: cloud.thanksSeconds,
    paymentTimeoutSeconds: cloud.paymentTimeoutSeconds,
    galleryRetentionHours: cloud.galleryRetentionHours,
    lowPaperThreshold: cloud.lowPaperThreshold,
    gstPercent: cloud.gstPercent,
    gstin: cloud.gstin,
    soundEnabled: cloud.soundEnabled,
    voicePromptsEnabled: cloud.voicePromptsEnabled,
    autoPrintDialog: cloud.autoPrintDialog,
    studioFillLight: cloud.studioFillLight,
    mirrorPreview: cloud.mirrorPreview,
    simulatedCamera: cloud.simulatedCamera,
    cameraFacing: cloud.cameraFacing,
    eventLogoEnabled: cloud.eventLogoEnabled,
    outOfService: cloud.outOfService,
    outOfServiceMessage: cloud.outOfServiceMessage,
    kioskLocked: cloud.kioskLocked,
    announcement: cloud.announcement,
  };
}

export function hasCloudConfigDrift(
  serverConfig: PublicKioskConfig,
  cloud: CloudBoothSettings
): boolean {
  return (
    serverConfig.paymentGateway !== cloud.paymentGateway ||
    serverConfig.privateMode !== cloud.privateMode ||
    (serverConfig.upiVpa || '') !== (cloud.upiVpa || '') ||
    serverConfig.prices.newspaper !== cloud.priceNewspaper ||
    serverConfig.prices.strip_6 !== cloud.priceStrip6 ||
    serverConfig.prices.strip_12 !== cloud.priceStrip12 ||
    serverConfig.prices.strip_18 !== cloud.priceStrip18 ||
    (serverConfig.selphyPrinterIp || '') !== (cloud.selphyPrinterIp || '')
  );
}

export async function loadCloudBoothSettings(): Promise<CloudBoothSettings | null> {
  try {
    const snap = await getDoc(doc(db, SETTINGS_COLLECTION, SETTINGS_DOC_ID));
    if (!snap.exists()) return null;
    return snap.data() as CloudBoothSettings;
  } catch (error) {
    console.warn('loadCloudBoothSettings error:', error);
    return null;
  }
}

export function subscribeToCloudBoothSettings(
  callback: (settings: CloudBoothSettings) => void
): Unsubscribe {
  const settingsRef = doc(db, SETTINGS_COLLECTION, SETTINGS_DOC_ID);
  return onSnapshot(
    settingsRef,
    (snap) => {
      if (snap.exists()) {
        callback(snap.data() as CloudBoothSettings);
      }
    },
    (error) => {
      console.warn('subscribeToCloudBoothSettings error:', error);
    }
  );
}

export async function saveCloudBoothSettings(
  baseConfig: Partial<KioskSettings | PublicKioskConfig>,
  patch: Partial<KioskSettings> = {},
  existingCloud: CloudBoothSettings | null = null
): Promise<CloudBoothSettings> {
  const user = auth.currentUser;
  const uid = user?.uid || 'booth-operator';
  const email = user?.email || 'veerrr0505@gmail.com';

  const sanitized = sanitizeBoothPayload(baseConfig, patch, uid);
  const settingsRef = doc(db, SETTINGS_COLLECTION, SETTINGS_DOC_ID);

  try {
    let resolvedExisting = existingCloud;
    if (!resolvedExisting) {
      const currentSnap = await getDoc(settingsRef);
      if (currentSnap.exists()) {
        resolvedExisting = currentSnap.data() as CloudBoothSettings;
      }
    }

    if (!resolvedExisting) {
      await setDoc(settingsRef, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await logActivityToFirestore(
        'settings_created',
        `Booth settings initialized in Firestore real-time database`
      );
      return { ...sanitized };
    }

    const previousGateway = resolvedExisting.paymentGateway;
    const nextGateway = sanitized.paymentGateway;
    const gatewayChanged = previousGateway !== nextGateway;

    if (gatewayChanged) {
      const batch = writeBatch(db);
      batch.update(settingsRef, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
      const logId = `gw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const logRef = doc(db, AUDIT_LOGS_COLLECTION, logId);
      batch.set(logRef, {
        settingId: SETTINGS_DOC_ID,
        previousGateway,
        nextGateway,
        changedByUid: uid,
        changedByEmail: email,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    } else {
      await updateDoc(settingsRef, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    }

    await logActivityToFirestore(
      'settings_updated',
      `Booth settings updated in real-time database (${sanitized.brandName}, ₹${sanitized.priceStrip6})`
    );

    return {
      ...resolvedExisting,
      ...sanitized,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, SETTINGS_PATH);
  }
}

export async function loadPaymentAuditLogs(): Promise<PaymentAuditLogEntry[]> {
  try {
    const q = query(
      collection(db, AUDIT_LOGS_COLLECTION),
      where('settingId', '==', SETTINGS_DOC_ID),
      limit(25)
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<PaymentAuditLogEntry, 'id'>),
    }));
    items.sort((a, b) => {
      const ta = a.createdAt?.toMillis?.() ?? 0;
      const tb = b.createdAt?.toMillis?.() ?? 0;
      return tb - ta;
    });
    return items.slice(0, 10);
  } catch (error) {
    console.warn('loadPaymentAuditLogs error:', error);
    return [];
  }
}

export async function ensureCloudBoothInitialized(
  baseConfig: Partial<KioskSettings | PublicKioskConfig>
): Promise<CloudBoothSettings | null> {
  try {
    const settingsRef = doc(db, SETTINGS_COLLECTION, SETTINGS_DOC_ID);
    const snap = await getDoc(settingsRef);
    if (!snap.exists()) {
      const uid = auth.currentUser?.uid || 'booth-operator';
      const sanitized = sanitizeBoothPayload(baseConfig, {}, uid);
      await setDoc(settingsRef, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await logActivityToFirestore(
        'booth_initialized',
        `Real-time database initialized with booth config: ${sanitized.brandName}`
      );
      return sanitized as CloudBoothSettings;
    }
    return snap.data() as CloudBoothSettings;
  } catch (error) {
    console.warn('ensureCloudBoothInitialized error:', error);
    return null;
  }
}

export async function logActivityToFirestore(
  type: string,
  message: string,
  sessionId?: string
): Promise<void> {
  try {
    const id = `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const actRef = doc(db, 'activity', id);
    await setDoc(actRef, {
      id,
      type,
      message,
      sessionId: sessionId || null,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    // ignore
  }
}

export async function logSessionToFirestore(session: KioskSession): Promise<void> {
  try {
    const sessionRef = doc(db, 'sessions', session.id);
    await setDoc(
      sessionRef,
      {
        id: session.id,
        format: session.format,
        quantity: session.quantity,
        style: session.style,
        priceInr: session.priceInr,
        status: session.status,
        boothId: session.boothId,
        retakeUsed: session.retakeUsed,
        galleryToken: session.galleryToken,
        createdAt: session.createdAt,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (error) {
    // ignore offline or unauthenticated write errors
  }
}

export async function logPrintJobToFirestore(
  sessionId: string,
  format: string,
  copies: number
): Promise<void> {
  try {
    const jobId = `print_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const jobRef = doc(db, 'printJobs', jobId);
    await setDoc(jobRef, {
      id: jobId,
      sessionId,
      format,
      copies,
      status: 'printed',
      createdAt: serverTimestamp(),
    });
    await logActivityToFirestore(
      'photo_printed',
      `Printed ${copies} copy of ${format} format`,
      sessionId
    );
  } catch (error) {
    // ignore
  }
}


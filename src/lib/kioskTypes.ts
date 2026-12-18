export type KioskScreen =
  | 'ATTRACT'
  | 'FORMAT'
  | 'QUANTITY'
  | 'PAYMENT'
  | 'CAPTURE'
  | 'PREVIEW'
  | 'PRINTING'
  | 'THANKS'
  | 'OUT_OF_SERVICE';

export type SessionStatus =
  | 'created'
  | 'awaiting_payment'
  | 'paid'
  | 'capturing'
  | 'preview'
  | 'printing'
  | 'printed'
  | 'print_failed'
  | 'needs_refund'
  | 'refunded'
  | 'expired'
  | 'cancelled';

export type PrintFormat = 'strips' | 'newspaper';
export type StripQuantity = 6 | 12 | 18;
export type PhotoStyle = 'colour' | 'bw' | 'sepia';
export type PhotoFilterPreset =
  | 'original'
  | 'bw'
  | 'noir'
  | 'sepia'
  | 'warm'
  | 'cool'
  | 'vivid'
  | 'fade';

export interface StickerItem {
  id: string;
  symbol: string;
  x: number; // 0..1 relative to print canvas width
  y: number; // 0..1 relative to print canvas height
  scale?: number;
}

export interface PhotoEditAdjustments {
  filter: PhotoFilterPreset;
  brightness: number;
  contrast: number;
  saturation: number;
  warmth: number;
  zoom: number;
  caption?: string;
  stickers?: StickerItem[];
}

export const DEFAULT_PHOTO_EDITS: PhotoEditAdjustments = {
  filter: 'original',
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  zoom: 1,
  caption: '',
  stickers: [],
};

export type PrinterProfile = 'canon_selphy_cp1500' | 'system_default';
export type StripTheme = 'cream' | 'obsidian' | 'blush' | 'sage' | 'gold' | 'rose';
export type NewspaperSize = '5x7' | '6x8';
export type PaymentGatewayMode = 'mock' | 'upi_direct' | 'razorpay';
export type PaymentStatus = 'pending' | 'paid' | 'expired' | 'failed' | 'needs_refund' | 'refunded';
export type PaymentMethod = 'razorpay' | 'upi_direct' | 'mock' | 'cash' | 'coupon' | 'free';

export interface PriceConfig {
  newspaper: number;
  strip_6: number;
  strip_12: number;
  strip_18: number;
}

export type CouponDiscountType = 'free' | 'percent' | 'flat';

export interface CouponCode {
  id: string;
  code: string;
  type: CouponDiscountType;
  value: number; // percent (1..100) or flat INR amount
  maxUses: number | null; // null = unlimited
  usedCount: number;
  active: boolean;
  note?: string;
  createdAt: string;
}

export interface PrintJobRecord {
  id: string;
  sessionId?: string;
  galleryToken?: string;
  format: PrintFormat;
  copies: number;
  mode: string;
  status: 'queued' | 'sent' | 'failed';
  error?: string;
  createdAt: string;
  boothId?: string;
}

export interface BoothDevice {
  id: string;
  label: string;
  online: boolean;
  lastSeen: string;
  screen: KioskScreen;
  appVersion?: string;
}

export interface AnalyticsReport {
  last7Days: Array<{ date: string; label: string; revenueInr: number; prints: number }>;
  formatSplit: {
    strips: number;
    newspaper: number;
  };
  peakHours: Array<{ hour: number; count: number }>;
  methodBreakdown: Array<{ method: PaymentMethod; count: number; revenueInr: number }>;
  gstSummary: {
    grossInr: number;
    taxableInr: number;
    gstInr: number;
    gstPercent: number;
    gstin: string;
  };
}

export interface KioskSettings {
  privateMode: boolean;
  paymentGateway: PaymentGatewayMode;
  upiVpa: string;
  upiMerchantName: string;
  prices: PriceConfig;
  poseCount: number;
  countdownSeconds: number;
  idleSeconds: number;
  thanksSeconds: number;
  paymentTimeoutSeconds: number;
  galleryRetentionHours: number;
  newspaperSize: NewspaperSize;
  stripTheme: StripTheme;
  brandName: string;
  brandFooter: string;
  eventLogoEnabled?: boolean;
  newspaperMasthead: string;
  newspaperHeadline: string;
  newspaperSubheadline: string;
  soundEnabled: boolean;
  voicePromptsEnabled: boolean;
  autoPrintDialog: boolean;
  printerProfile: PrinterProfile;
  selphyPrinterIp: string;
  lowPaperThreshold: number;
  studioFillLight: boolean;
  mediaRemaining: number;
  mediaCapacity: number;
  operatorPin: string;
  cameraFacing: 'user' | 'environment';
  mirrorPreview: boolean;
  simulatedCamera: boolean;
  outOfService: boolean;
  outOfServiceMessage: string;
  kioskLocked: boolean;
  announcement?: string;
  gstPercent: number;
  gstin: string;
}

export const DEFAULT_KIOSK_SETTINGS: KioskSettings = {
  privateMode: true,
  paymentGateway: 'mock',
  upiVpa: '',
  upiMerchantName: 'Click Madi Studio',
  prices: {
    newspaper: 249,
    strip_6: 199,
    strip_12: 349,
    strip_18: 499,
  },
  poseCount: 3,
  countdownSeconds: 3,
  idleSeconds: 22,
  thanksSeconds: 20,
  paymentTimeoutSeconds: 180,
  galleryRetentionHours: 24,
  newspaperSize: '5x7',
  stripTheme: 'cream',
  brandName: 'Click Madi',
  brandFooter: 'CLICK MADI STUDIO',
  eventLogoEnabled: false,
  newspaperMasthead: 'THE CLICK MADI CHRONICLE',
  newspaperHeadline: 'SPECIAL EDITION: STUDIO PORTRAIT',
  newspaperSubheadline: 'Captured live in the private studio booth — keepsake broadsheet front page.',
  soundEnabled: true,
  voicePromptsEnabled: true,
  autoPrintDialog: true,
  printerProfile: 'canon_selphy_cp1500',
  selphyPrinterIp: '',
  lowPaperThreshold: 20,
  studioFillLight: false,
  mediaRemaining: 200,
  mediaCapacity: 200,
  operatorPin: '0505',
  cameraFacing: 'user',
  mirrorPreview: true,
  simulatedCamera: false,
  outOfService: false,
  outOfServiceMessage: 'Photo booth temporarily paused by operator. Back shortly.',
  kioskLocked: true,
  announcement: '',
  gstPercent: 0,
  gstin: '',
};

export interface SessionEvent {
  id: string;
  type: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface PaymentRecord {
  id: string;
  sessionId: string;
  gateway: PaymentGatewayMode;
  paymentMethod?: PaymentMethod;
  orderId: string;
  gatewayPaymentId?: string;
  amountInr: number;
  discountInr?: number;
  couponCode?: string;
  status: PaymentStatus;
  qrPayload: string;
  qrImageUrl?: string;
  refundNote?: string;
  createdAt: string;
  expiresAt: string;
  paidAt?: string;
  refundedAt?: string;
}

export interface KioskSession {
  id: string;
  format: PrintFormat;
  quantity: StripQuantity | 1;
  style: PhotoStyle;
  priceInr: number;
  originalPriceInr?: number;
  discountInr?: number;
  couponCode?: string;
  sheetsCount: number;
  status: SessionStatus;
  retakeUsed: boolean;
  galleryToken: string;
  hasImage: boolean;
  hasBoomerang?: boolean;
  btsCount?: number;
  boothId?: string;
  paymentId?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  events: SessionEvent[];
}

export interface PublicKioskConfig extends Omit<KioskSettings, 'operatorPin'> {
  hasPin: boolean;
  razorpayConfigured: boolean;
  remoteWatchCamera?: boolean;
  hasEventLogo?: boolean;
  eventLogoUpdatedAt?: string | null;
}

export interface LiveKioskTelemetry {
  online: boolean;
  lastSeen: string;
  boothId?: string;
  screen: KioskScreen;
  activeSessionId: string | null;
  pendingAmountInr?: number | null;
  format: PrintFormat | null;
  quantity: StripQuantity | 1 | null;
  style: PhotoStyle | null;
  poseIndex: number;
  poseTotal: number;
  cameraStatus: 'live' | 'simulated' | 'idle' | 'error';
  cameraError?: string | null;
  cameraMonitorActive?: boolean;
  liveFrameDataUrl: string | null;
  retakeUsed: boolean;
  outOfService: boolean;
}

export type RemoteCommandType =
  | 'RESET_TO_ATTRACT'
  | 'START_FREE_SESSION'
  | 'START_CUSTOM_SESSION'
  | 'CONFIRM_PAYMENT'
  | 'TRIGGER_SNAP'
  | 'TRIGGER_RETAKE'
  | 'FORCE_PRINT'
  | 'REPRINT_SESSION'
  | 'TEST_PRINT'
  | 'SET_OUT_OF_SERVICE'
  | 'SET_ANNOUNCEMENT'
  | 'TOGGLE_CAMERA_MONITOR'
  | 'LOCK_BOOTH'
  | 'UNLOCK_BOOTH'
  | 'ENTER_KIOSK'
  | 'EXIT_KIOSK'
  | 'RELOAD_CONFIG';

export interface RemoteCommand {
  id: string;
  type: RemoteCommandType;
  payload?: Record<string, unknown>;
  issuedAt: string;
}

export function getSessionPriceAndSheets(
  format: PrintFormat,
  quantity: StripQuantity,
  prices: PriceConfig,
  privateMode: boolean
): { priceInr: number; sheetsCount: number } {
  if (format === 'newspaper') {
    return {
      priceInr: privateMode ? 0 : prices.newspaper,
      sheetsCount: 1,
    };
  }
  const sheetsCount = quantity === 18 ? 3 : quantity === 12 ? 2 : 1;
  const rawPrice =
    quantity === 18 ? prices.strip_18 : quantity === 12 ? prices.strip_12 : prices.strip_6;
  return {
    priceInr: privateMode ? 0 : rawPrice,
    sheetsCount,
  };
}

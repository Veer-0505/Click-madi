import crypto from 'crypto';
import type { PaymentGatewayMode } from '../lib/kioskTypes.ts';

export interface CreateQrOrderInput {
  sessionId: string;
  amountInr: number;
  description: string;
  expiresInSeconds: number;
  upiVpa: string;
  upiMerchantName: string;
  publicOrigin?: string;
}

export interface CreateQrOrderResult {
  gateway: PaymentGatewayMode;
  orderId: string;
  qrPayload: string;
  qrImageUrl?: string;
  methodLabel?: string;
}

export interface GatewayPaymentCheck {
  paid: boolean;
  gatewayPaymentId?: string;
  amountInr?: number;
}

export interface PaymentGatewayAdapter {
  readonly mode: PaymentGatewayMode;
  createQrOrder(input: CreateQrOrderInput): Promise<CreateQrOrderResult>;
  checkOrderStatus?(orderId: string): Promise<GatewayPaymentCheck>;
  closeQrCode?(orderId: string): Promise<void>;
  refundPayment?(gatewayPaymentId: string, amountInr: number, note?: string): Promise<{ ok: boolean; refundId?: string; error?: string }>;
}

function readSecret(name: string, aliases: string[] = []): string {
  for (const key of [name, ...aliases]) {
    const raw = process.env[key];
    if (raw && raw.trim()) {
      let cleaned = raw.trim().replace(/^['"]|['"]$/g, '');
      const prefix = `${key}=`;
      if (cleaned.startsWith(prefix)) {
        cleaned = cleaned.slice(prefix.length).trim().replace(/^['"]|['"]$/g, '');
      }
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function getRazorpayCredentials(): { keyId: string; keySecret: string } {
  return {
    keyId: readSecret('RAZORPAY_KEY_ID', ['RAZORPAY_PUBLIC_KEY', 'RAZORPAY_KEY']),
    keySecret: readSecret('RAZORPAY_KEY_SECRET', ['RAZORPAY_SECRET_KEY', 'RAZORPAY_SECRET']),
  };
}

export function getRazorpayPublicKeyId(): string {
  return getRazorpayCredentials().keyId;
}

export function isRazorpayConfigured(): boolean {
  const { keyId, keySecret } = getRazorpayCredentials();
  return Boolean(keyId && keySecret);
}

export function normalizeUpiVpa(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^upi:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const pa = parsed.searchParams.get('pa');
      if (pa) return pa.trim().replace(/\s+/g, '').toLowerCase();
    } catch {
      const m = /[?&]pa=([^&\s]+)/i.exec(trimmed);
      if (m?.[1]) {
        try {
          return decodeURIComponent(m[1]).trim().replace(/\s+/g, '').toLowerCase();
        } catch {
          return m[1].trim().replace(/\s+/g, '').toLowerCase();
        }
      }
    }
  }
  return trimmed.replace(/\s+/g, '').toLowerCase();
}

function sanitizeUpiText(raw: string, fallback: string, maxLen: number): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function buildStandardUpiQrUri(vpa: string, merchantName: string, amountInr: number, note: string): string {
  const cleanVpa = normalizeUpiVpa(vpa);
  const pn = encodeURIComponent(sanitizeUpiText(merchantName, 'Click Madi Studio', 32));
  const tn = encodeURIComponent(sanitizeUpiText(note, 'Photo Booth Print', 40));
  const am = Number.isInteger(amountInr) ? String(amountInr) : amountInr.toFixed(2);
  // Keep '@' literal in pa and omit unsigned 'tr' so PhonePe, GPay, and Paytm accept both personal and merchant VPAs cleanly
  return `upi://pay?pa=${cleanVpa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
}

class MockGatewayAdapter implements PaymentGatewayAdapter {
  readonly mode: PaymentGatewayMode = 'mock';

  async createQrOrder(input: CreateQrOrderInput): Promise<CreateQrOrderResult> {
    const orderId = `mock_qr_${crypto.randomBytes(6).toString('hex')}`;
    const vpa = normalizeUpiVpa(input.upiVpa) || 'sandbox@upi';
    const qrPayload = buildStandardUpiQrUri(
      vpa,
      input.upiMerchantName || 'Click Madi',
      input.amountInr,
      `Session ${input.sessionId.slice(0, 8)}`
    );
    return {
      gateway: 'mock',
      orderId,
      qrPayload,
    };
  }
}

class UpiDirectGatewayAdapter implements PaymentGatewayAdapter {
  readonly mode: PaymentGatewayMode = 'upi_direct';

  async createQrOrder(input: CreateQrOrderInput): Promise<CreateQrOrderResult> {
    const orderId = `upi_${crypto.randomBytes(6).toString('hex')}`;
    const vpa = normalizeUpiVpa(input.upiVpa);
    if (!vpa || !/^[a-z0-9._-]{2,}@[a-z0-9.-]{2,}$/i.test(vpa)) {
      throw new Error('Enter a valid Merchant UPI ID (e.g. name@ybl or merchant@okicici) in Booth Settings');
    }
    const qrPayload = buildStandardUpiQrUri(
      vpa,
      input.upiMerchantName || 'Click Madi',
      input.amountInr,
      `Click Madi ${input.sessionId.slice(0, 6)}`
    );
    return {
      gateway: 'upi_direct',
      orderId,
      qrPayload,
    };
  }
}

class RazorpayGatewayAdapter implements PaymentGatewayAdapter {
  readonly mode: PaymentGatewayMode = 'razorpay';

  private authHeader(): string {
    const { keyId, keySecret } = getRazorpayCredentials();
    if (!keyId || !keySecret) {
      throw new Error('Razorpay API credentials are not configured on the server');
    }
    if (keySecret.startsWith('rzp_') && !keyId.startsWith('rzp_')) {
      throw new Error(
        'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET appear to be swapped in Settings → Secrets.'
      );
    }
    if (!keyId.startsWith('rzp_test_') && !keyId.startsWith('rzp_live_')) {
      throw new Error(
        'RAZORPAY_KEY_ID in Settings → Secrets must start with rzp_test_ or rzp_live_.'
      );
    }
    return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs = 8000
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private async postJson<T extends { id?: string; error?: { description?: string; code?: string } }>(
    url: string,
    body: Record<string, unknown>
  ): Promise<{ res: Response; data: T }> {
    const res = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          Authorization: this.authHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      9000
    );
    let data = {} as T;
    try {
      data = (await res.json()) as T;
    } catch {
      data = {} as T;
    }
    return { res, data };
  }

  private throwIfAuthError(status: number, desc?: string): void {
    if (status === 401 || (desc && /authentication failed/i.test(desc))) {
      throw new Error(
        'Razorpay rejected the active server keys (401 Authentication failed). Verify RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings → Secrets and reload the workspace if you just updated them.'
      );
    }
  }

  async createQrOrder(input: CreateQrOrderInput): Promise<CreateQrOrderResult> {
    const { keyId } = getRazorpayCredentials();
    const isLive = keyId.startsWith('rzp_live_');
    const amountPaise = Math.round(input.amountInr * 100);
    const description = input.description.slice(0, 255);
    const errors: string[] = [];

    // 1. Try Razorpay UPI QR Codes API (single_use with >=16m close_by, then multiple_use fallback)
    const closeBy = Math.floor(Date.now() / 1000) + Math.max(960, input.expiresInSeconds);
    const qrBase = {
      type: 'upi_qr',
      name: input.upiMerchantName || 'Click Madi',
      fixed_amount: true,
      payment_amount: amountPaise,
      description,
      notes: {
        session_id: input.sessionId,
      },
    };

    type QrResponse = { id?: string; image_url?: string; error?: { description?: string; code?: string } };
    let qrAttempt = await this.postJson<QrResponse>('https://api.razorpay.com/v1/payments/qr_codes', {
      ...qrBase,
      usage: 'single_use',
      close_by: closeBy,
    });
    this.throwIfAuthError(qrAttempt.res.status, qrAttempt.data.error?.description);

    if (!qrAttempt.res.ok) {
      qrAttempt = await this.postJson<QrResponse>('https://api.razorpay.com/v1/payments/qr_codes', {
        ...qrBase,
        usage: 'multiple_use',
      });
      this.throwIfAuthError(qrAttempt.res.status, qrAttempt.data.error?.description);
    }

    if (qrAttempt.res.ok && qrAttempt.data.id) {
      return {
        gateway: 'razorpay',
        orderId: qrAttempt.data.id,
        qrPayload: qrAttempt.data.image_url || qrAttempt.data.id,
        qrImageUrl: qrAttempt.data.image_url,
        methodLabel: 'UPI QR Code',
      };
    }
    if (qrAttempt.data.error?.description) {
      errors.push(`QR API: ${qrAttempt.data.error.description}`);
    }

    // 2. Fallback to Razorpay Payment Links API (works when QR Codes API is not enabled on Live accounts)
    // Intentionally omit callback_url so after paying on mobile, the customer stays on Razorpay's receipt and is NOT redirected back to the kiosk website.
    type PlinkResponse = { id?: string; short_url?: string; error?: { description?: string; code?: string } };

    const plinkBase = {
      amount: amountPaise,
      currency: 'INR',
      accept_partial: false,
      description,
      reference_id: `cm_${input.sessionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)}`,
      notes: {
        session_id: input.sessionId,
      },
    };

    let plinkAttempt: { res: Response; data: PlinkResponse } | null = null;
    if (isLive) {
      plinkAttempt = await this.postJson<PlinkResponse>('https://api.razorpay.com/v1/payment_links', {
        ...plinkBase,
        upi_link: true,
      });
      this.throwIfAuthError(plinkAttempt.res.status, plinkAttempt.data.error?.description);
    }

    if (!plinkAttempt || !plinkAttempt.res.ok) {
      plinkAttempt = await this.postJson<PlinkResponse>(
        'https://api.razorpay.com/v1/payment_links',
        plinkBase
      );
      this.throwIfAuthError(plinkAttempt.res.status, plinkAttempt.data.error?.description);
    }

    if (plinkAttempt.res.ok && plinkAttempt.data.id && plinkAttempt.data.short_url) {
      return {
        gateway: 'razorpay',
        orderId: plinkAttempt.data.id,
        qrPayload: plinkAttempt.data.short_url,
        methodLabel: 'UPI Payment Link',
      };
    }
    if (plinkAttempt.data.error?.description) {
      errors.push(`Payment Link API: ${plinkAttempt.data.error.description}`);
    }

    // 3. Final fallback: Razorpay Orders API + hosted mobile Checkout (/pay/:orderId)
    if (input.publicOrigin) {
      type OrderResponse = { id?: string; error?: { description?: string; code?: string } };
      const orderAttempt = await this.postJson<OrderResponse>('https://api.razorpay.com/v1/orders', {
        amount: amountPaise,
        currency: 'INR',
        receipt: `cm_${input.sessionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)}`,
        notes: {
          session_id: input.sessionId,
        },
      });
      this.throwIfAuthError(orderAttempt.res.status, orderAttempt.data.error?.description);

      if (orderAttempt.res.ok && orderAttempt.data.id) {
        const cleanOrigin = input.publicOrigin.replace(/\/$/, '');
        return {
          gateway: 'razorpay',
          orderId: orderAttempt.data.id,
          qrPayload: `${cleanOrigin}/pay/${encodeURIComponent(orderAttempt.data.id)}`,
          methodLabel: 'Razorpay Checkout',
        };
      }
      if (orderAttempt.data.error?.description) {
        errors.push(`Orders API: ${orderAttempt.data.error.description}`);
      }
    }

    throw new Error(errors[0] || 'Failed to initialize Razorpay payment QR');
  }

  async closeQrCode(orderId: string): Promise<void> {
    try {
      if (orderId.startsWith('plink_')) {
        await this.fetchWithTimeout(
          `https://api.razorpay.com/v1/payment_links/${encodeURIComponent(orderId)}/cancel`,
          {
            method: 'POST',
            headers: {
              Authorization: this.authHeader(),
            },
          },
          5000
        );
        return;
      }
      if (orderId.startsWith('qr_')) {
        await this.fetchWithTimeout(
          `https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(orderId)}/close`,
          {
            method: 'POST',
            headers: {
              Authorization: this.authHeader(),
            },
          },
          5000
        );
      }
    } catch {
      // best-effort close
    }
  }

  async checkOrderStatus(orderId: string): Promise<GatewayPaymentCheck> {
    if (orderId.startsWith('plink_')) {
      const res = await this.fetchWithTimeout(
        `https://api.razorpay.com/v1/payment_links/${encodeURIComponent(orderId)}`,
        {
          headers: {
            Authorization: this.authHeader(),
          },
        },
        6000
      );
      if (!res.ok) return { paid: false };
      const data = (await res.json()) as {
        status?: string;
        amount_paid?: number;
        payments?: Array<{ payment_id?: string; id?: string; status?: string; amount?: number }>;
      };
      const captured =
        data.payments?.find((p) => p.status === 'captured') ||
        data.payments?.find((p) => p.status && p.status === 'authorized' && (p.payment_id || p.id));
      if (data.status === 'paid' || captured) {
        const payId = captured?.payment_id || captured?.id || `plink_paid_${orderId.slice(-8)}`;
        const amtPaise = captured?.amount ?? data.amount_paid ?? 0;
        return {
          paid: true,
          gatewayPaymentId: payId,
          amountInr: amtPaise > 0 ? amtPaise / 100 : undefined,
        };
      }
      return { paid: false };
    }

    if (orderId.startsWith('order_')) {
      const res = await this.fetchWithTimeout(
        `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`,
        {
          headers: {
            Authorization: this.authHeader(),
          },
        },
        6000
      );
      if (!res.ok) return { paid: false };
      const data = (await res.json()) as {
        items?: Array<{ id: string; status: string; amount: number }>;
      };
      const captured = data.items?.find((item) => item.status === 'captured');
      if (!captured) return { paid: false };
      return {
        paid: true,
        gatewayPaymentId: captured.id,
        amountInr: captured.amount / 100,
      };
    }

    const res = await this.fetchWithTimeout(
      `https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(orderId)}/payments`,
      {
        headers: {
          Authorization: this.authHeader(),
        },
      },
      6000
    );
    if (!res.ok) return { paid: false };
    const data = (await res.json()) as {
      items?: Array<{ id: string; status: string; amount: number }>;
    };
    const captured = data.items?.find((item) => item.status === 'captured');
    if (!captured) return { paid: false };
    return {
      paid: true,
      gatewayPaymentId: captured.id,
      amountInr: captured.amount / 100,
    };
  }

  async refundPayment(gatewayPaymentId: string, amountInr: number, note?: string) {
    const res = await this.fetchWithTimeout(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(gatewayPaymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: this.authHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: Math.round(amountInr * 100),
          notes: note ? { reason: note.slice(0, 200) } : undefined,
        }),
      },
      10000
    );
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: { description?: string };
    };
    if (!res.ok || !data.id) {
      return { ok: false, error: data.error?.description || 'Razorpay refund failed' };
    }
    return { ok: true, refundId: data.id };
  }
}

export function verifyRazorpaySignature(rawBody: Buffer, signatureHeader: string): boolean {
  const secret = readSecret('RAZORPAY_WEBHOOK_SECRET');
  if (!secret || !signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(signatureHeader, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyRazorpayCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string
): boolean {
  const { keySecret } = getRazorpayCredentials();
  if (!keySecret || !orderId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(signature, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyRazorpayPaymentLinkSignature(
  paymentLinkId: string,
  referenceId: string,
  status: string,
  paymentId: string,
  signature: string
): boolean {
  const { keySecret } = getRazorpayCredentials();
  if (!keySecret || !paymentLinkId || !referenceId || !status || !paymentId || !signature) {
    return false;
  }
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${paymentLinkId}|${referenceId}|${status}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(signature, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getPaymentGateway(mode: PaymentGatewayMode): PaymentGatewayAdapter {
  if (mode === 'razorpay') return new RazorpayGatewayAdapter();
  if (mode === 'upi_direct') return new UpiDirectGatewayAdapter();
  return new MockGatewayAdapter();
}

export async function diagnoseRazorpayConnection(): Promise<{
  ok: boolean;
  mode: 'test' | 'live' | null;
  message: string;
}> {
  const { keyId, keySecret } = getRazorpayCredentials();

  if (!keyId || !keySecret) {
    return {
      ok: false,
      mode: null,
      message: 'RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET is not set in AI Studio Settings → Secrets.',
    };
  }

  if (keySecret.startsWith('rzp_') && !keyId.startsWith('rzp_')) {
    return {
      ok: false,
      mode: null,
      message: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET appear to be swapped in Settings → Secrets.',
    };
  }

  if (!keyId.startsWith('rzp_test_') && !keyId.startsWith('rzp_live_')) {
    return {
      ok: false,
      mode: null,
      message: 'RAZORPAY_KEY_ID in Settings → Secrets does not start with rzp_test_ or rzp_live_.',
    };
  }

  const mode = keyId.startsWith('rzp_live_') ? 'live' : 'test';
  try {
    const adapter = new RazorpayGatewayAdapter();
    const order = await adapter.createQrOrder({
      sessionId: `diag_${Date.now()}`,
      amountInr: 1,
      description: 'Click Madi connection check',
      expiresInSeconds: 180,
      upiVpa: '',
      upiMerchantName: 'Click Madi',
      publicOrigin: 'https://clickmadi.local',
    });
    await adapter.closeQrCode?.(order.orderId);
    const via = order.methodLabel ? ` via ${order.methodLabel}` : '';
    return {
      ok: true,
      mode,
      message: `Connected cleanly to Razorpay (${mode === 'live' ? 'Live Payments' : 'Test Mode'})${via}. Payment QR generation is ready.`,
    };
  } catch (err) {
    return {
      ok: false,
      mode,
      message: err instanceof Error ? err.message : 'Razorpay connection test failed.',
    };
  }
}

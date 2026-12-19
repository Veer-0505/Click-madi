import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  Download,
  LayoutGrid,
  Newspaper,
  Printer,
  QrCode,
  RotateCcw,
  SlidersHorizontal,
  SmilePlus,
  Sparkles,
  Tag,
} from 'lucide-react';
import {
  DEFAULT_PHOTO_EDITS,
  PRINT_LAYOUT_OPTIONS,
  type NewspaperSize,
  type PhotoEditAdjustments,
  type PhotoFilterPreset,
  type PriceConfig,
  type PrintFormat,
  type PrintLayoutId,
  type PrintPaperSize,
  type PublicKioskConfig,
  type StripQuantity,
  type StripTheme,
} from '../lib/kioskTypes';

const SAMPLE_COLOR_URL = '/src/assets/images/studio_portrait_color_1797484515632.jpg';
const SAMPLE_BW_URL = '/src/assets/images/studio_portrait_bw_1797484514368.jpg';
const SAMPLE_SEPIA_URL = '/src/assets/images/studio_newspaper_sepia_1797484514220.jpg';

interface AttractScreenProps {
  config: PublicKioskConfig;
  onStart: () => void;
}

export function AttractScreen({ config, onStart }: AttractScreenProps) {
  return (
    <div className="flex flex-col lg:flex-row items-stretch justify-between min-h-full w-full p-6 sm:p-10 lg:px-14 gap-10 lg:gap-14">
      {/* Left: Editorial Studio Hero */}
      <div className="flex-1 flex flex-col justify-between py-2 sm:py-6 gap-8">
        <div className="space-y-6">
          {config.hasEventLogo && config.eventLogoEnabled && (
            <div className="flex items-center">
              <img
                src={`/api/event-logo?v=${encodeURIComponent(config.eventLogoUpdatedAt || '1')}`}
                alt="Event logo"
                className="max-h-14 w-auto object-contain rounded-lg"
              />
            </div>
          )}

          <div className="text-sm sm:text-base text-[#B8B1A3] tracking-wide">
            {config.privateMode ? 'Private Photo Studio' : 'Self-Serve Photo Booth'}
            <span className="mx-2 text-[#5B5245]" aria-hidden="true">·</span>
            Studio Strips &amp; Broadsheet
            <span className="mx-2 text-[#5B5245]" aria-hidden="true">·</span>
            Instant QR Save
          </div>

          <h1 className="font-display text-5xl sm:text-6xl xl:text-7xl font-extrabold tracking-tight text-[#F5F2EB] text-balance leading-[1.03]">
            {config.brandName}
          </h1>

          <p className="text-lg sm:text-2xl text-[#C8C0B2] max-w-xl leading-relaxed">
            Step into the spotlight for studio photo strips or a front-page broadsheet portrait — edited in seconds and saved straight to your phone.
          </p>

          {/* 4-Step Tactile Studio Process */}
          <div className="pt-2 border-t border-[#27231C] grid grid-cols-2 sm:grid-cols-4 gap-4 max-w-xl text-sm">
            <div>
              <div className="font-mono text-xs text-amber-400">01</div>
              <div className="font-semibold text-[#F5F2EB] mt-0.5">Choose Style</div>
            </div>
            <div>
              <div className="font-mono text-xs text-amber-400">02</div>
              <div className="font-semibold text-[#F5F2EB] mt-0.5">Strike {config.poseCount} Poses</div>
            </div>
            <div>
              <div className="font-mono text-xs text-amber-400">03</div>
              <div className="font-semibold text-[#F5F2EB] mt-0.5">Filter & Tune</div>
            </div>
            <div>
              <div className="font-mono text-xs text-amber-400">04</div>
              <div className="font-semibold text-[#F5F2EB] mt-0.5">Print &amp; Scan QR</div>
            </div>
          </div>
        </div>

        <div className="space-y-5">
          <button
            type="button"
            onClick={onStart}
            className="group w-full sm:w-auto min-w-[320px] min-h-[86px] px-10 py-5 rounded-2xl bg-amber-400 hover:bg-amber-300 active:scale-[0.985] text-[#141311] text-2xl sm:text-3xl font-extrabold tracking-tight flex items-center justify-center gap-4 shadow-[0_18px_50px_rgba(245,158,11,0.22)] transition-all duration-150"
          >
            <span className="w-11 h-11 rounded-xl bg-[#141311]/12 flex items-center justify-center transition-transform duration-150 group-hover:scale-105">
              <Camera className="w-7 h-7" />
            </span>
            <span>Start Photo Session</span>
          </button>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm sm:text-base text-[#9D9587]">
            <span>{config.poseCount} Poses for Strips</span>
            <span aria-hidden="true">·</span>
            <span>1 Free Retake</span>
            <span aria-hidden="true">·</span>
            <span>8 Film Filters</span>
            {!config.privateMode && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#E6DFD3] font-semibold tabular-nums">
                  From ₹{config.prices.strip_6}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Right: Studio Table Print Specimens */}
      <div className="flex-1 flex items-center justify-center py-4">
        <div className="relative w-full max-w-[540px] min-h-[380px] sm:min-h-[460px] rounded-3xl bg-[#161411]/90 border border-[#2C2720] p-6 sm:p-8 flex items-center justify-center gap-5 sm:gap-7 shadow-2xl">
          {/* Optical Corner Registration Marks */}
          <div className="pointer-events-none absolute top-4 left-4 w-5 h-5 border-t-2 border-l-2 border-amber-400/45" />
          <div className="pointer-events-none absolute top-4 right-4 w-5 h-5 border-t-2 border-r-2 border-amber-400/45" />
          <div className="pointer-events-none absolute bottom-4 left-4 w-5 h-5 border-b-2 border-l-2 border-amber-400/45" />
          <div className="pointer-events-none absolute bottom-4 right-4 w-5 h-5 border-b-2 border-r-2 border-amber-400/45" />

          {/* Tilted Physical 3-Frame Photo Strip Specimen */}
          <div className="w-40 sm:w-52 bg-[#FAF8F4] text-[#181614] p-3 rounded-lg shadow-[0_24px_50px_rgba(0,0,0,0.65)] border border-[#E6DFD3] -rotate-3 hover:rotate-0 transition-transform duration-300">
            <div className="space-y-2">
              <div className="aspect-[4/3] overflow-hidden bg-[#221F1A]">
                <img
                  src={SAMPLE_BW_URL}
                  alt="Sample monochrome photo strip frame 1"
                  className="w-full h-full object-cover object-top"
                  referrerPolicy="no-referrer"
                />
              </div>
              <div className="aspect-[4/3] overflow-hidden bg-[#221F1A]">
                <img
                  src={SAMPLE_COLOR_URL}
                  alt="Sample studio photo strip frame 2"
                  className="w-full h-full object-cover object-top"
                  referrerPolicy="no-referrer"
                />
              </div>
              <div className="aspect-[4/3] overflow-hidden bg-[#221F1A]">
                <img
                  src={SAMPLE_BW_URL}
                  alt="Sample monochrome photo strip frame 3"
                  className="w-full h-full object-cover object-center"
                  referrerPolicy="no-referrer"
                />
              </div>
            </div>
            <div className="pt-3 pb-1 text-center">
              <div className="font-display text-xs font-bold tracking-wider uppercase truncate">
                {config.brandFooter}
              </div>
              <div className="font-mono text-[10px] text-[#6B6459]">4×6 DUAL STRIP</div>
            </div>
          </div>

          {/* Counter-Tilted Broadsheet Newspaper Specimen */}
          <div className="w-44 sm:w-60 bg-[#EDE6D6] text-[#1C1914] p-3.5 sm:p-4 rounded-lg shadow-[0_24px_50px_rgba(0,0,0,0.65)] border border-[#D4C9B3] rotate-2 hover:rotate-0 transition-transform duration-300">
            <div className="border border-[#24201A] p-2.5 sm:p-3 space-y-2.5">
              <div className="font-display text-xs sm:text-base font-extrabold text-center tracking-tight border-b-2 border-[#1C1914] pb-1 truncate">
                {config.newspaperMasthead}
              </div>
              <div className="font-display text-[10px] sm:text-xs font-bold text-center leading-tight line-clamp-2">
                {config.newspaperHeadline}
              </div>
              <div className="aspect-[4/3] overflow-hidden border border-[#1C1914] bg-[#2C241B]">
                <img
                  src={SAMPLE_SEPIA_URL}
                  alt="Sample sepia newspaper portrait"
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <div className="space-y-1 flex-1 pr-2">
                  <div className="h-1.5 bg-[#1C1914]/25 w-full" />
                  <div className="h-1.5 bg-[#1C1914]/25 w-4/5" />
                  <div className="h-1.5 bg-[#1C1914]/25 w-5/6" />
                </div>
                <div className="w-9 h-9 border border-[#1C1914] bg-[#FAF6EC] flex items-center justify-center shrink-0">
                  <QrCode className="w-6 h-6 text-[#1C1914]" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface FormatScreenProps {
  privateMode: boolean;
  prices: PriceConfig;
  newspaperSize: NewspaperSize;
  poseCount: number;
  initializingFormat?: PrintFormat | null;
  onSelect: (format: PrintFormat) => void;
  onBack: () => void;
}

export function FormatScreen({
  privateMode,
  prices,
  newspaperSize,
  poseCount,
  initializingFormat = null,
  onSelect,
  onBack,
}: FormatScreenProps) {
  const isBusy = Boolean(initializingFormat);
  return (
    <div className="flex flex-col min-h-full w-full p-6 sm:p-10 gap-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between gap-4 shrink-0">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[58px] px-6 rounded-xl bg-[#1D1A16] hover:bg-[#29241E] border border-[#342F27] text-[#F5F2EB] text-lg sm:text-xl font-semibold flex items-center gap-3 transition-colors shrink-0 whitespace-nowrap"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Back</span>
        </button>
        <div className="text-right">
          <h2 className="font-display text-2xl sm:text-4xl font-bold text-balance">
            Choose Photo Format
          </h2>
          <p className="text-sm sm:text-base text-[#9D9587] hidden sm:block">
            Tap an edition below to begin
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 flex-1">
        {/* Photo Strips Card */}
        <button
          type="button"
          disabled={isBusy}
          onClick={() => onSelect('strips')}
          className="group flex flex-col justify-between p-6 sm:p-8 rounded-2xl bg-[#191714] hover:bg-[#211E19] disabled:opacity-60 border border-[#2F2A23] hover:border-amber-400/80 text-left transition-all duration-150 shadow-xl"
        >
          <div className="space-y-5">
            <div className="relative h-52 sm:h-60 rounded-xl overflow-hidden bg-[#100F0D] border border-[#2B261F] flex items-center justify-center p-4">
              <div className="flex items-center gap-3 transform group-hover:scale-[1.03] transition-transform duration-200">
                <div className="w-24 sm:w-28 bg-[#FAF8F4] p-1.5 rounded shadow-xl -rotate-3 border border-[#E5DDD0]">
                  <div className="space-y-1">
                    <div className="aspect-[4/3] overflow-hidden bg-stone-900">
                      <img src={SAMPLE_COLOR_URL} alt="Strip preview 1" className="w-full h-full object-cover object-top" referrerPolicy="no-referrer" />
                    </div>
                    <div className="aspect-[4/3] overflow-hidden bg-stone-900">
                      <img src={SAMPLE_BW_URL} alt="Strip preview 2" className="w-full h-full object-cover object-top" referrerPolicy="no-referrer" />
                    </div>
                  </div>
                </div>
                <div className="w-24 sm:w-28 bg-[#FAF8F4] p-1.5 rounded shadow-xl rotate-3 border border-[#E5DDD0]">
                  <div className="space-y-1">
                    <div className="aspect-[4/3] overflow-hidden bg-stone-900">
                      <img src={SAMPLE_COLOR_URL} alt="Strip preview 3" className="w-full h-full object-cover object-top" referrerPolicy="no-referrer" />
                    </div>
                    <div className="aspect-[4/3] overflow-hidden bg-stone-900">
                      <img src={SAMPLE_BW_URL} alt="Strip preview 4" className="w-full h-full object-cover object-top" referrerPolicy="no-referrer" />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-sm sm:text-base text-amber-400 font-semibold">
                {poseCount} Poses · 4×6 Dual Strip
              </div>
              <h3 className="font-display text-3xl sm:text-4xl font-bold text-[#F5F2EB]">
                Photo Strips
              </h3>
              <p className="text-base sm:text-lg text-[#B8B1A3] leading-relaxed">
                Two matching 3-photo vertical strips side by side with live filters, custom frames, and instant QR download.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-6 border-t border-[#2A251F] mt-6">
            <span className="text-2xl font-bold text-[#F5F2EB] tabular-nums">
              {privateMode ? 'Included' : `From ₹${prices.strip_6}`}
            </span>
            <span className="min-h-[58px] px-7 rounded-xl bg-amber-400 group-hover:bg-amber-300 text-[#141311] text-lg sm:text-xl font-bold flex items-center whitespace-nowrap transition-colors">
              {initializingFormat === 'strips' ? 'Opening...' : 'Select Strips'}
            </span>
          </div>
        </button>

        {/* Newspaper Edition Card */}
        <button
          type="button"
          disabled={isBusy}
          onClick={() => onSelect('newspaper')}
          className="group flex flex-col justify-between p-6 sm:p-8 rounded-2xl bg-[#191714] hover:bg-[#211E19] disabled:opacity-60 border border-[#2F2A23] hover:border-amber-400/80 text-left transition-all duration-150 shadow-xl"
        >
          <div className="space-y-5">
            <div className="relative h-52 sm:h-60 rounded-xl overflow-hidden bg-[#100F0D] border border-[#2B261F] flex items-center justify-center p-4">
              <div className="w-40 sm:w-44 bg-[#EDE6D6] text-[#1C1914] p-2.5 rounded shadow-2xl border border-[#D4C9B3] rotate-1 group-hover:rotate-0 group-hover:scale-[1.03] transition-all duration-200">
                <div className="border border-[#1C1914] p-2 space-y-1.5">
                  <div className="font-display text-[9px] font-extrabold text-center border-b border-[#1C1914] pb-0.5 truncate">
                    THE CLICK MADI CHRONICLE
                  </div>
                  <div className="aspect-[4/3] overflow-hidden border border-[#1C1914]">
                    <img
                      src={SAMPLE_SEPIA_URL}
                      alt="Newspaper broadsheet studio sample"
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="flex-1 space-y-1">
                      <div className="h-1 bg-[#1C1914]/30 w-full" />
                      <div className="h-1 bg-[#1C1914]/30 w-3/4" />
                    </div>
                    <QrCode className="w-4 h-4 text-[#1C1914]" />
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-sm sm:text-base text-amber-400 font-semibold flex items-center gap-2">
                <Newspaper className="w-4 h-4" />
                <span>1 Hero Portrait · {newspaperSize} Broadsheet</span>
              </div>
              <h3 className="font-display text-3xl sm:text-4xl font-bold text-[#F5F2EB]">
                Newspaper Edition
              </h3>
              <p className="text-base sm:text-lg text-[#B8B1A3] leading-relaxed">
                Sepia front-page portrait with masthead, headline, editorial columns, and QR archive code.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-6 border-t border-[#2A251F] mt-6">
            <span className="text-2xl font-bold text-[#F5F2EB] tabular-nums">
              {privateMode ? 'Included' : `₹${prices.newspaper}`}
            </span>
            <span className="min-h-[58px] px-7 rounded-xl bg-amber-400 group-hover:bg-amber-300 text-[#141311] text-lg sm:text-xl font-bold flex items-center whitespace-nowrap transition-colors">
              {initializingFormat === 'newspaper' ? 'Generating QR...' : 'Select Newspaper'}
            </span>
          </div>
        </button>
      </div>
    </div>
  );
}

interface QuantityScreenProps {
  privateMode: boolean;
  prices: PriceConfig;
  initializingQty?: StripQuantity | null;
  onSelect: (qty: StripQuantity) => void;
  onBack: () => void;
}

export function QuantityScreen({
  privateMode,
  prices,
  initializingQty = null,
  onSelect,
  onBack,
}: QuantityScreenProps) {
  const isBusy = Boolean(initializingQty);
  const options: {
    qty: StripQuantity;
    sheets: number;
    price: number;
    note: string;
    desc: string;
  }[] = [
    { qty: 6, sheets: 1, price: prices.strip_6, note: 'Solo Keepsake', desc: 'One 4×6 sheet (2 cut strips)' },
    { qty: 12, sheets: 2, price: prices.strip_12, note: 'Best for Pairs', desc: 'Two 4×6 sheets (4 cut strips)' },
    { qty: 18, sheets: 3, price: prices.strip_18, note: 'Group Pack', desc: 'Three 4×6 sheets (6 cut strips)' },
  ];

  return (
    <div className="flex flex-col min-h-full w-full p-6 sm:p-10 gap-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between gap-4 shrink-0">
        <button
          type="button"
          disabled={isBusy}
          onClick={onBack}
          className="min-h-[58px] px-6 rounded-xl bg-[#1D1A16] hover:bg-[#29241E] disabled:opacity-50 border border-[#342F27] text-[#F5F2EB] text-lg sm:text-xl font-semibold flex items-center gap-3 transition-colors shrink-0 whitespace-nowrap"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Back</span>
        </button>
        <div className="text-right">
          <h2 className="font-display text-2xl sm:text-4xl font-bold">Select Photo Pack</h2>
          <p className="text-sm sm:text-base text-[#9D9587] hidden sm:block">
            Pick your digital studio pack &amp; continue to QR download
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 flex-1">
        {options.map((opt) => (
          <button
            key={opt.qty}
            type="button"
            disabled={isBusy}
            onClick={() => onSelect(opt.qty)}
            className="group flex flex-col justify-between p-6 sm:p-8 rounded-2xl bg-[#191714] hover:bg-[#211E19] disabled:opacity-60 border border-[#2F2A23] hover:border-amber-400/80 text-left transition-all duration-150 shadow-xl"
          >
            <div className="space-y-5">
              {/* Visual Fanned Physical Strip Stack */}
              <div className="h-36 rounded-xl bg-[#100F0D] border border-[#29251E] flex items-center justify-center overflow-hidden">
                <div className="flex items-end justify-center gap-1.5 group-hover:scale-105 transition-transform duration-200">
                  {Array.from({ length: opt.sheets }).map((_, idx) => {
                    const tilt =
                      opt.sheets === 1
                        ? 'rotate-0'
                        : opt.sheets === 2
                          ? idx === 0
                            ? '-rotate-6'
                            : 'rotate-6'
                          : idx === 0
                            ? '-rotate-12'
                            : idx === 1
                              ? 'rotate-0 -translate-y-1'
                              : 'rotate-12';
                    return (
                      <div
                        key={idx}
                        className={`w-12 h-24 bg-[#FAF8F4] border border-[#DDD4C5] rounded-sm p-1 flex flex-col justify-between shadow-lg ${tilt}`}
                      >
                        <div className="h-5 bg-[#2A251E] rounded-[1px]" />
                        <div className="h-5 bg-[#2A251E] rounded-[1px]" />
                        <div className="h-5 bg-[#2A251E] rounded-[1px]" />
                        <div className="h-1 bg-amber-500/70 w-8 mx-auto rounded-full" />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="font-mono text-sm text-amber-400 tabular-nums">
                  {opt.sheets} {opt.sheets === 1 ? 'Sheet' : 'Sheets'} · {opt.note}
                </div>
                <div className="font-display text-4xl sm:text-5xl font-extrabold text-[#F5F2EB] tabular-nums">
                  {opt.qty} Photos
                </div>
                <p className="text-base sm:text-lg text-[#B8B1A3]">{opt.desc}</p>
              </div>
            </div>

            <div className="pt-6 border-t border-[#2A251F] flex items-center justify-between gap-3 mt-6">
              <span className="text-2xl font-bold tabular-nums text-[#F5F2EB]">
                {privateMode ? 'Included' : `₹${opt.price}`}
              </span>
              <span className="min-h-[54px] px-6 rounded-xl bg-amber-400 group-hover:bg-amber-300 text-[#141311] text-lg font-bold flex items-center whitespace-nowrap transition-colors">
                {initializingQty === opt.qty
                  ? privateMode
                    ? 'Starting...'
                    : 'Generating QR...'
                  : 'Select'}
              </span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

interface PaymentScreenProps {
  priceInr: number;
  gateway: string;
  qrDataUrl: string;
  qrImageUrl?: string;
  paymentLinkUrl?: string | null;
  paymentError: string | null;
  paymentExpired?: boolean;
  checkingPayment?: boolean;
  secondsLeft: number;
  appliedCouponCode?: string | null;
  discountInr?: number;
  onApplyCoupon?: (code: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onConfirmTestPayment: () => void;
  onCheckPayment?: () => void;
  onRetryPayment?: () => void;
  onCancelToStart?: () => void;
  onBack: () => void;
}

export function PaymentScreen({
  priceInr,
  gateway,
  qrDataUrl,
  qrImageUrl,
  paymentError,
  paymentExpired = false,
  checkingPayment = false,
  secondsLeft,
  appliedCouponCode = null,
  discountInr = 0,
  onApplyCoupon,
  onConfirmTestPayment,
  onCheckPayment,
  onRetryPayment,
  onCancelToStart,
  onBack,
}: PaymentScreenProps) {
  const [proxyFailed, setProxyFailed] = useState(false);
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoFeedback, setPromoFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setProxyFailed(false);
  }, [qrImageUrl]);

  const submitPromo = async () => {
    if (!onApplyCoupon || !promoInput.trim()) return;
    setPromoBusy(true);
    setPromoFeedback(null);
    const res = await onApplyCoupon(promoInput.trim());
    setPromoBusy(false);
    if (res.ok) {
      setPromoFeedback({ ok: true, text: res.message || 'Promo code applied!' });
      setPromoInput('');
    } else {
      setPromoFeedback({ ok: false, text: res.error || 'Could not apply code.' });
    }
  };

  const renderPromoBlock = () => {
    if (!onApplyCoupon) return null;
    if (appliedCouponCode) {
      return (
        <div className="w-full max-w-md px-4 py-2.5 rounded-xl bg-emerald-950/50 border border-emerald-700/60 text-emerald-200 text-sm flex items-center justify-center gap-2">
          <Tag className="w-4 h-4 shrink-0" />
          <span>
            Code <strong>{appliedCouponCode}</strong> applied
            {discountInr > 0 ? ` (−₹${discountInr})` : ''}
          </span>
        </div>
      );
    }
    if (!promoOpen) {
      return (
        <button
          type="button"
          onClick={() => setPromoOpen(true)}
          className="inline-flex items-center gap-2 text-sm text-amber-300 hover:text-amber-200 underline underline-offset-4"
        >
          <Tag className="w-4 h-4" />
          <span>Have a Promo Code?</span>
        </button>
      );
    }
    return (
      <div className="w-full max-w-md space-y-2 text-left">
        <div className="flex gap-2">
          <input
            type="text"
            value={promoInput}
            onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
            placeholder="ENTER CODE"
            maxLength={24}
            className="flex-1 min-h-[46px] px-3 rounded-xl bg-[#0F0E0C] border border-[#3A342B] text-[#F5F2EB] font-mono text-sm uppercase tracking-wider focus:outline-none focus:border-amber-400"
          />
          <button
            type="button"
            disabled={promoBusy || !promoInput.trim()}
            onClick={() => void submitPromo()}
            className="min-h-[46px] px-5 rounded-xl bg-[#2B261E] hover:bg-[#3A3327] disabled:opacity-50 border border-amber-400/50 text-amber-300 text-sm font-bold whitespace-nowrap"
          >
            {promoBusy ? '...' : 'Apply'}
          </button>
        </div>
        {promoFeedback && (
          <div
            className={`text-xs ${
              promoFeedback.ok ? 'text-emerald-300' : 'text-red-300'
            }`}
          >
            {promoFeedback.text}
          </div>
        )}
      </div>
    );
  };

  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, '0');
  const isSandbox = gateway === 'mock';
  const displayQr = !isSandbox ? (!proxyFailed && qrImageUrl) || qrDataUrl : '';

  if (isSandbox) {
    return (
      <div className="flex flex-col min-h-full w-full p-6 sm:p-10 gap-6 max-w-4xl mx-auto">
        <div className="flex items-center justify-between gap-4 shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[58px] px-6 rounded-xl bg-[#1D1A16] hover:bg-[#29241E] border border-[#342F27] text-[#F5F2EB] text-lg sm:text-xl font-semibold flex items-center gap-3 transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Back</span>
          </button>
          <div className="font-mono text-base sm:text-lg text-amber-400">
            Sandbox Test Mode
          </div>
        </div>

        <div className="flex-1 flex flex-col items-center justify-center text-center gap-6 bg-[#171512]/90 border border-amber-400/35 rounded-3xl p-8 sm:p-12 shadow-2xl">
          <div className="w-16 h-16 rounded-2xl bg-amber-400/15 border border-amber-400/40 flex items-center justify-center text-amber-400">
            <Sparkles className="w-8 h-8" />
          </div>

          <div className="space-y-2">
            <div className="text-sm sm:text-base uppercase tracking-wider text-amber-400 font-bold">
              Test Payment Active
            </div>
            <div className="font-display text-5xl sm:text-6xl font-extrabold tabular-nums text-[#F5F2EB]">
              ₹{priceInr}
            </div>
            <p className="text-base sm:text-lg text-[#C8C0B2] max-w-md mx-auto leading-relaxed pt-1">
              Sandbox mode is enabled. No real money, UPI, or Razorpay payment is requested. Tap below to continue straight to the camera.
            </p>
          </div>

          {paymentError && (
            <div className="w-full max-w-md p-4 rounded-xl bg-red-950/60 border border-red-800/80 text-red-100 text-base">
              {paymentError}
            </div>
          )}

          <button
            type="button"
            onClick={onConfirmTestPayment}
            className="w-full max-w-md min-h-[72px] px-8 rounded-2xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xl sm:text-2xl font-bold transition-colors shadow-lg"
          >
            I Have Paid — Next Step
          </button>
          {renderPromoBlock()}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-full w-full p-6 sm:p-10 gap-6 max-w-6xl mx-auto">
      <div className="flex items-center justify-between gap-4 shrink-0">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[58px] px-6 rounded-xl bg-[#1D1A16] hover:bg-[#29241E] border border-[#342F27] text-[#F5F2EB] text-lg sm:text-xl font-semibold flex items-center gap-3 transition-colors whitespace-nowrap"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Back</span>
        </button>
        <div
          className={`font-mono text-xl sm:text-2xl tabular-nums ${
            paymentExpired ? 'text-red-400' : 'text-amber-400'
          }`}
        >
          {paymentExpired ? 'QR Expired' : `Expires in ${mins}:${secs}`}
        </div>
      </div>

      <div className="flex-1 flex flex-col md:flex-row items-center justify-center gap-10 bg-[#171512]/90 border border-[#2D2820] rounded-3xl p-6 sm:p-10 shadow-2xl">
        {/* Framed Archival QR Mount */}
        <div className="relative bg-white p-6 rounded-2xl shadow-2xl shrink-0">
          <div className="pointer-events-none absolute -top-2 -left-2 w-5 h-5 border-t-2 border-l-2 border-amber-400" />
          <div className="pointer-events-none absolute -top-2 -right-2 w-5 h-5 border-t-2 border-r-2 border-amber-400" />
          <div className="pointer-events-none absolute -bottom-2 -left-2 w-5 h-5 border-b-2 border-l-2 border-amber-400" />
          <div className="pointer-events-none absolute -bottom-2 -right-2 w-5 h-5 border-b-2 border-r-2 border-amber-400" />

          {paymentExpired ? (
            <div className="w-60 h-60 sm:w-72 sm:h-72 bg-stone-100 rounded-xl flex flex-col items-center justify-center text-stone-800 text-center p-6 gap-2">
              <div className="text-lg font-bold">Payment QR Expired</div>
              <div className="text-sm text-stone-600">
                Tap Check Payment if you already paid, or generate a new QR.
              </div>
            </div>
          ) : displayQr ? (
            <img
              src={displayQr}
              alt="UPI Payment QR"
              onError={() => {
                if (!proxyFailed && qrImageUrl) {
                  setProxyFailed(true);
                }
              }}
              className="w-60 h-60 sm:w-72 sm:h-72 object-contain"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-60 h-60 sm:w-72 sm:h-72 bg-stone-100 rounded-xl flex items-center justify-center text-stone-700 text-center p-4 text-sm font-medium">
              {paymentError ? 'Gateway Not Configured' : 'Generating UPI QR...'}
            </div>
          )}
        </div>

        {/* Checkout Details */}
        <div className="max-w-md space-y-5 text-center md:text-left">
          <div className="space-y-1">
            <div className="text-base sm:text-lg text-amber-400 font-semibold">
              {paymentExpired
                ? 'Session Timer Reached Zero'
                : gateway === 'razorpay'
                  ? 'Razorpay UPI QR'
                  : 'Direct Merchant UPI QR'}
            </div>
            <div className="font-display text-5xl sm:text-6xl font-extrabold tabular-nums">
              ₹{priceInr}
            </div>
          </div>

          {paymentError ? (
            <div className="p-4 rounded-xl bg-red-950/60 border border-red-800/80 text-red-100 text-base">
              {paymentError}
            </div>
          ) : paymentExpired ? (
            <p className="text-lg text-[#C8C0B2] leading-relaxed">
              If you completed the payment on your phone, tap Check Payment Status below. Otherwise start a fresh QR code.
            </p>
          ) : (
            <p className="text-lg sm:text-xl text-[#C8C0B2] leading-relaxed">
              {gateway === 'razorpay'
                ? 'Scan the QR with GPay, PhonePe, Paytm, or your phone camera. The booth starts the camera automatically once payment clears.'
                : 'Scan the QR with GPay, PhonePe, or Paytm to pay directly to the merchant UPI ID. The operator or booth confirms once received.'}
            </p>
          )}

          {paymentExpired ? (
            <div className="space-y-3">
              {onRetryPayment && (
                <button
                  type="button"
                  onClick={onRetryPayment}
                  className="w-full min-h-[64px] px-8 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-xl font-bold transition-colors"
                >
                  Generate New QR
                </button>
              )}
              {gateway === 'razorpay' && onCheckPayment && (
                <button
                  type="button"
                  disabled={checkingPayment}
                  onClick={onCheckPayment}
                  className="w-full min-h-[58px] px-6 rounded-xl bg-[#221F1A] hover:bg-[#2E2A23] disabled:opacity-60 border border-[#342F27] text-[#F5F2EB] text-lg font-semibold transition-colors"
                >
                  {checkingPayment ? 'Checking Razorpay...' : 'I Already Paid — Check Status'}
                </button>
              )}
              {onCancelToStart && (
                <button
                  type="button"
                  onClick={onCancelToStart}
                  className="w-full min-h-[48px] px-6 rounded-xl text-[#B8B1A3] hover:text-[#F5F2EB] text-base font-medium transition-colors"
                >
                  Back to Start
                </button>
              )}
            </div>
          ) : (
            <>
              {gateway === 'razorpay' && onCheckPayment && (
                <button
                  type="button"
                  disabled={checkingPayment}
                  onClick={onCheckPayment}
                  className="w-full min-h-[60px] px-6 rounded-xl bg-[#24201A] hover:bg-[#302B23] disabled:opacity-60 border border-[#3A342B] text-[#F5F2EB] text-lg font-semibold transition-colors"
                >
                  {checkingPayment ? 'Checking Razorpay...' : 'I Have Paid — Check Status'}
                </button>
              )}
              <div className="pt-2">{renderPromoBlock()}</div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function OutOfServiceScreen({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-full w-full p-8 text-center gap-6">
      <div className="w-16 h-16 rounded-2xl bg-[#1D1A16] border border-[#342F27] flex items-center justify-center text-amber-400">
        <Camera className="w-8 h-8" />
      </div>
      <h2 className="font-display text-4xl sm:text-5xl font-bold">Booth Paused</h2>
      <p className="text-xl sm:text-2xl text-[#B8B1A3] max-w-xl leading-relaxed">{message}</p>
    </div>
  );
}

const FILTER_PRESETS: {
  id: PhotoFilterPreset;
  label: string;
  swatchClass: string;
}[] = [
  { id: 'original', label: 'Natural', swatchClass: 'from-amber-200 via-stone-300 to-stone-500' },
  { id: 'bw', label: 'Classic B&W', swatchClass: 'from-white via-neutral-400 to-neutral-900' },
  { id: 'noir', label: 'High-Contrast B&W', swatchClass: 'from-neutral-200 via-neutral-700 to-black' },
  { id: 'sepia', label: 'Vintage Sepia', swatchClass: 'from-amber-100 via-amber-700 to-stone-900' },
  { id: 'warm', label: 'Golden Warm', swatchClass: 'from-yellow-200 via-orange-400 to-amber-800' },
  { id: 'cool', label: 'Nordic Cool', swatchClass: 'from-sky-100 via-cyan-400 to-slate-800' },
  { id: 'vivid', label: 'Vivid Pop', swatchClass: 'from-rose-400 via-amber-300 to-emerald-500' },
  { id: 'fade', label: 'Film Matte', swatchClass: 'from-stone-200 via-stone-400 to-stone-600' },
];

interface PreviewScreenProps {
  previewDataUrl: string | null;
  previewError?: string | null;
  composing?: boolean;
  retakeUsed: boolean;
  format: PrintFormat;
  sheetsCount?: number;
  autoPrintEnabled?: boolean;
  paperSize?: PrintPaperSize;
  printNotice?: string | null;
  edits: PhotoEditAdjustments;
  selectedLayout: PrintLayoutId;
  selectedTheme: StripTheme;
  onSelectLayout: (layout: PrintLayoutId) => void;
  onSelectTheme: (theme: StripTheme) => void;
  onChangeEdits: (next: PhotoEditAdjustments) => void;
  onChangePaperSize?: (size: PrintPaperSize) => void;
  onSaveAndShare: () => void;
  onRetake: () => void;
}

const PAPER_THEME_SWATCHES: { id: StripTheme; label: string; color: string; ring: string }[] = [
  { id: 'cream', label: 'Cream', color: '#FAF8F4', ring: '#DDD7CC' },
  { id: 'obsidian', label: 'Obsidian', color: '#141311', ring: '#4B443A' },
  { id: 'blush', label: 'Blush', color: '#F5EBE6', ring: '#DCCAC2' },
  { id: 'sage', label: 'Sage', color: '#EAEFE9', ring: '#C2D1BF' },
  { id: 'gold', label: 'Gold', color: '#FAF3E0', ring: '#C5A059' },
  { id: 'rose', label: 'Rose', color: '#F8EBEE', ring: '#DCBAC4' },
];

function LayoutWireframe({ id, active }: { id: PrintLayoutId; active: boolean }) {
  const frameTone = active ? 'bg-amber-400/75' : 'bg-[#6F685B]';
  const cardBg = active ? 'bg-[#F5F2EB]/95 border-amber-400' : 'bg-[#EAE4D9]/85 border-[#5B5449]';

  if (id === 'classic_strips') {
    return (
      <div className={`w-7 h-10 rounded-[3px] border p-[2px] flex gap-[2px] shrink-0 ${cardBg}`}>
        <div className="flex-1 flex flex-col gap-[1.5px]">
          <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
          <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
          <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
          <div className="h-[3px] w-full bg-[#8C8272]/45" />
        </div>
        <div className="w-[1px] border-l border-dashed border-[#8C8272]" />
        <div className="flex-1 flex flex-col gap-[1.5px]">
          <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
          <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
          <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
          <div className="h-[3px] w-full bg-[#8C8272]/45" />
        </div>
      </div>
    );
  }
  if (id === 'grid_2x2') {
    return (
      <div className={`w-7 h-10 rounded-[3px] border p-[2px] flex flex-col gap-[2px] shrink-0 ${cardBg}`}>
        <div className="flex-1 grid grid-cols-2 grid-rows-2 gap-[1.5px]">
          <div className={`rounded-[0.5px] ${frameTone}`} />
          <div className={`rounded-[0.5px] ${frameTone}`} />
          <div className={`rounded-[0.5px] ${frameTone}`} />
          <div className={`rounded-[0.5px] ${frameTone}`} />
        </div>
        <div className="h-[3px] w-2/3 rounded-full bg-[#8C8272]/60" />
      </div>
    );
  }
  if (id === 'hero_plus_strip') {
    return (
      <div className={`w-7 h-10 rounded-[3px] border p-[2px] flex flex-col gap-[2px] shrink-0 ${cardBg}`}>
        <div className={`h-[52%] rounded-[0.5px] ${frameTone}`} />
        <div className="flex-1 grid grid-cols-2 gap-[1.5px]">
          <div className={`rounded-[0.5px] ${frameTone}`} />
          <div className={`rounded-[0.5px] ${frameTone}`} />
        </div>
        <div className="h-[2.5px] w-1/2 rounded-full bg-[#8C8272]/60" />
      </div>
    );
  }
  if (id === 'polaroid_collage') {
    return (
      <div className={`w-7 h-10 rounded-[3px] border relative overflow-hidden shrink-0 ${cardBg}`}>
        <div className="absolute left-[2px] top-[3px] w-[14px] h-[14px] bg-white border border-black/20 -rotate-6 p-[1px]">
          <div className={`w-full h-[9px] ${frameTone}`} />
        </div>
        <div className="absolute right-[2px] top-[12px] w-[14px] h-[14px] bg-white border border-black/20 rotate-6 p-[1px]">
          <div className={`w-full h-[9px] ${frameTone}`} />
        </div>
        <div className="absolute left-[2px] bottom-[4px] w-[14px] h-[14px] bg-white border border-black/20 -rotate-3 p-[1px]">
          <div className={`w-full h-[9px] ${frameTone}`} />
        </div>
      </div>
    );
  }
  if (id === 'film_contact') {
    return (
      <div className={`w-7 h-10 rounded-[3px] border px-[2px] py-[1px] flex justify-center shrink-0 ${cardBg}`}>
        <div className="w-5 h-full bg-[#191714] px-[1.5px] py-[2px] flex gap-[1.5px]">
          <div className="flex flex-col justify-between py-[1px]">
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
          </div>
          <div className="flex-1 flex flex-col gap-[2px]">
            <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
            <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
            <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
          </div>
          <div className="flex flex-col justify-between py-[1px]">
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
            <span className="w-[1.5px] h-[2px] bg-[#FAF8F4]" />
          </div>
        </div>
      </div>
    );
  }
  if (id === 'single_feature') {
    return (
      <div className={`w-7 h-10 rounded-[3px] border p-[2px] flex flex-col gap-[2px] shrink-0 ${cardBg}`}>
        <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
        <div className="h-[3px] w-full rounded-full bg-[#8C8272]/60" />
      </div>
    );
  }
  // newspaper_4x6
  return (
    <div className="w-7 h-10 rounded-[3px] border border-[#8D8169] bg-[#EDE6D6] p-[2px] flex flex-col gap-[1.5px] shrink-0">
      <div className="h-[2.5px] w-full bg-[#24201A]/80" />
      <div className={`flex-1 rounded-[0.5px] ${frameTone}`} />
      <div className="grid grid-cols-2 gap-[1.5px]">
        <div className="h-[3px] bg-[#4A4236]/55" />
        <div className="h-[3px] bg-[#4A4236]/55" />
      </div>
    </div>
  );
}

const STICKER_PALETTE: { symbol: string; label: string; x: number; y: number }[] = [
  { symbol: '❤️', label: 'Heart', x: 0.86, y: 0.18 },
  { symbol: '✨', label: 'Sparkles', x: 0.15, y: 0.18 },
  { symbol: '⭐', label: 'Star', x: 0.86, y: 0.82 },
  { symbol: '👑', label: 'Crown', x: 0.5, y: 0.15 },
  { symbol: '😎', label: 'Cool', x: 0.16, y: 0.82 },
  { symbol: '🎉', label: 'Party', x: 0.84, y: 0.5 },
  { symbol: '📸', label: 'Camera', x: 0.14, y: 0.5 },
  { symbol: '🦋', label: 'Butterfly', x: 0.72, y: 0.2 },
];

export function PreviewScreen({
  previewDataUrl,
  previewError = null,
  composing = false,
  retakeUsed,
  format,
  sheetsCount = 1,
  autoPrintEnabled = true,
  paperSize = '4x6',
  printNotice,
  edits,
  selectedLayout,
  selectedTheme,
  onSelectLayout,
  onSelectTheme,
  onChangeEdits,
  onChangePaperSize,
  onSaveAndShare,
  onRetake,
}: PreviewScreenProps) {
  const [editorTab, setEditorTab] = useState<'layout' | 'filters' | 'adjust' | 'fun'>('layout');
  const defaultPreset: PhotoFilterPreset =
    selectedLayout === 'newspaper_4x6' || format === 'newspaper' ? 'sepia' : 'original';

  const stickers = edits.stickers || [];
  const hasCustomAdjustments =
    edits.brightness !== 0 ||
    edits.contrast !== 0 ||
    edits.saturation !== 0 ||
    edits.warmth !== 0 ||
    edits.zoom !== 1 ||
    Boolean(edits.caption?.trim()) ||
    stickers.length > 0 ||
    edits.filter !== defaultPreset;

  const updateSlider = (
    key: 'brightness' | 'contrast' | 'saturation' | 'warmth' | 'zoom',
    value: number
  ) => {
    onChangeEdits({ ...edits, [key]: value });
  };

  const toggleSticker = (item: { symbol: string; x: number; y: number }) => {
    const exists = stickers.some((s) => s.symbol === item.symbol);
    const nextStickers = exists
      ? stickers.filter((s) => s.symbol !== item.symbol)
      : [...stickers.slice(-5), { id: `${item.symbol}-${Date.now()}`, symbol: item.symbol, x: item.x, y: item.y, scale: 1 }];
    onChangeEdits({ ...edits, stickers: nextStickers });
  };

  const handleResetEdits = () => {
    onChangeEdits({
      ...DEFAULT_PHOTO_EDITS,
      filter: defaultPreset,
      caption: '',
      stickers: [],
    });
  };

  const formatSigned = (n: number) => (n > 0 ? `+${n}` : `${n}`);

  return (
    <div className="flex flex-col lg:flex-row min-h-full w-full p-5 sm:p-8 gap-6 lg:gap-8 max-w-7xl mx-auto">
      {/* Left: Matboard Darkroom Print Canvas */}
      <div className="relative flex-1 min-h-[280px] flex items-center justify-center bg-[#0B0A09] rounded-2xl border border-[#2B261F] p-5 sm:p-8 shadow-inner">
        <div className="pointer-events-none absolute top-4 left-4 w-4 h-4 border-t border-l border-amber-400/35" />
        <div className="pointer-events-none absolute top-4 right-4 w-4 h-4 border-t border-r border-amber-400/35" />
        <div className="pointer-events-none absolute bottom-4 left-4 w-4 h-4 border-b border-l border-amber-400/35" />
        <div className="pointer-events-none absolute bottom-4 right-4 w-4 h-4 border-b border-r border-amber-400/35" />

        {previewDataUrl ? (
          <img
            src={previewDataUrl}
            alt="Photo Layout Preview"
            className={`max-h-[64vh] max-w-full object-contain rounded-lg shadow-[0_24px_60px_rgba(0,0,0,0.75)] transition-opacity duration-150 ${
              composing ? 'opacity-75' : 'opacity-100'
            }`}
          />
        ) : previewError ? (
          <div className="text-center space-y-3 p-6 max-w-md">
            <div className="text-xl font-bold text-red-400">Preview Render Failed</div>
            <p className="text-base text-[#B8B1A3]">{previewError}</p>
          </div>
        ) : (
          <div className="text-xl sm:text-2xl text-[#B8B1A3]">Rendering Photo Layout...</div>
        )}

        <div className="absolute top-4 right-10 px-2.5 py-1 rounded-md bg-black/75 border border-[#3A342B] text-[11px] font-mono text-amber-300">
          4×6 Studio Edition · HD
        </div>

        {composing && previewDataUrl && (
          <div className="absolute bottom-4 right-4 px-3 py-1.5 rounded-lg bg-black/85 border border-[#3A342B] text-xs font-mono text-amber-300">
            Applying edits...
          </div>
        )}
      </div>

      {/* Right: Layout Picker, Filters, Adjustments & Stickers + Save & QR/Retake */}
      <div className="w-full lg:w-[430px] flex flex-col justify-between gap-5 shrink-0">
        <div className="space-y-4">
          <div className="space-y-1">
            <div className="text-sm sm:text-base text-amber-400 font-semibold">
              {autoPrintEnabled
                ? 'Windows Direct Print · Instant QR Download'
                : 'Digital Studio Edition · Instant QR Download'}
            </div>
            <h2 className="font-display text-3xl sm:text-4xl font-bold">Edit &amp; Review</h2>
          </div>

          {/* Segmented Editor Mode Switch */}
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#11100E] border border-[#2C2821]">
            <button
              type="button"
              onClick={() => setEditorTab('layout')}
              className={`min-h-[44px] rounded-lg text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-colors whitespace-nowrap ${
                editorTab === 'layout'
                  ? 'bg-amber-400 text-[#141311]'
                  : 'text-[#B8B1A3] hover:text-[#F5F2EB]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Layout</span>
            </button>
            <button
              type="button"
              onClick={() => setEditorTab('filters')}
              className={`min-h-[44px] rounded-lg text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-colors whitespace-nowrap ${
                editorTab === 'filters'
                  ? 'bg-amber-400 text-[#141311]'
                  : 'text-[#B8B1A3] hover:text-[#F5F2EB]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Filters</span>
            </button>
            <button
              type="button"
              onClick={() => setEditorTab('adjust')}
              className={`min-h-[44px] rounded-lg text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-colors whitespace-nowrap ${
                editorTab === 'adjust'
                  ? 'bg-amber-400 text-[#141311]'
                  : 'text-[#B8B1A3] hover:text-[#F5F2EB]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Adjust</span>
            </button>
            <button
              type="button"
              onClick={() => setEditorTab('fun')}
              className={`min-h-[44px] rounded-lg text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1 transition-colors whitespace-nowrap ${
                editorTab === 'fun'
                  ? 'bg-amber-400 text-[#141311]'
                  : 'text-[#B8B1A3] hover:text-[#F5F2EB]'
              }`}
            >
              <SmilePlus className="w-3.5 h-3.5" />
              <span>Stickers</span>
            </button>
          </div>

          {/* Tab 1: Exact 4x6 Layouts & Paper Color Swatches */}
          {editorTab === 'layout' && (
            <div className="space-y-3.5">
              <div className="grid grid-cols-2 gap-2">
                {PRINT_LAYOUT_OPTIONS.map((item) => {
                  const active = selectedLayout === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectLayout(item.id)}
                      className={`min-h-[60px] px-2.5 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-colors ${
                        active
                          ? 'border-amber-400 bg-[#27231C] text-[#F5F2EB]'
                          : 'border-[#2E2A24] bg-[#191714] hover:bg-[#221F1A] text-[#C8C0B2]'
                      }`}
                    >
                      <LayoutWireframe id={item.id} active={active} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold truncate">{item.label}</span>
                          <span
                            className={`text-[9px] font-mono px-1 py-0.5 rounded shrink-0 ${
                              active
                                ? 'bg-amber-400/20 text-amber-300'
                                : 'bg-[#29251F] text-[#9D9587]'
                            }`}
                          >
                            {item.sizeTag}
                          </span>
                        </div>
                        <div className="text-[10px] text-[#9D9587] truncate">{item.subtitle}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedLayout !== 'newspaper_4x6' ? (
                <div className="p-3 rounded-xl bg-[#191714] border border-[#2E2A24] space-y-2">
                  <div className="text-[11px] font-semibold text-[#C8C0B2]">
                    Frame Color
                  </div>
                  <div className="grid grid-cols-6 gap-2">
                    {PAPER_THEME_SWATCHES.map((swatch) => {
                      const active = selectedTheme === swatch.id;
                      return (
                        <button
                          key={swatch.id}
                          type="button"
                          onClick={() => onSelectTheme(swatch.id)}
                          className="flex flex-col items-center gap-1 group"
                          title={swatch.label}
                        >
                          <span
                            className={`w-8 h-8 rounded-full border-2 transition-transform ${
                              active ? 'border-amber-400 scale-110 shadow-md' : 'border-white/20 group-hover:scale-105'
                            }`}
                            style={{ backgroundColor: swatch.color, boxShadow: active ? `0 0 0 2px ${swatch.ring}55` : undefined }}
                          />
                          <span
                            className={`text-[10px] font-medium ${
                              active ? 'text-amber-300' : 'text-[#9D9587]'
                            }`}
                          >
                            {swatch.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="pt-2 border-t border-[#2E2A24] space-y-2">
                    <div className="text-[11px] font-semibold text-[#C8C0B2]">
                      Border Style
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(
                        [
                          { id: 'classic', label: 'Classic' },
                          { id: 'double', label: 'Double' },
                          { id: 'bold', label: 'Bold' },
                          { id: 'none', label: 'None' },
                        ] as const
                      ).map((b) => {
                        const active = (edits.borderStyle || 'double') === b.id;
                        return (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => onChangeEdits({ ...edits, borderStyle: b.id })}
                            className={`min-h-[38px] rounded-lg border text-xs font-semibold transition-colors ${
                              active
                                ? 'border-amber-400 bg-amber-400/20 text-amber-300'
                                : 'border-[#2E2A24] bg-[#12110F] text-[#B8B1A3] hover:text-[#F5F2EB]'
                            }`}
                          >
                            {b.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-[#191714] border border-[#2E2A24] text-xs text-[#B8B1A3]">
                  Newspaper broadsheet uses classic aged newsprint style at crisp 4×6 resolution (1200×1800 px).
                </div>
              )}
            </div>
          )}

          {/* Tab 2: 8 Color & B&W Presets */}
          {editorTab === 'filters' && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2.5">
              {FILTER_PRESETS.map((preset) => {
                const active = edits.filter === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onChangeEdits({ ...edits, filter: preset.id })}
                    className={`min-h-[54px] px-3 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-colors ${
                      active
                        ? 'border-amber-400 bg-[#27231C] text-[#F5F2EB]'
                        : 'border-[#2E2A24] bg-[#191714] hover:bg-[#221F1A] text-[#C8C0B2]'
                    }`}
                  >
                    <span
                      className={`w-7 h-7 rounded-lg bg-gradient-to-br ${preset.swatchClass} border border-white/20 shrink-0`}
                      aria-hidden="true"
                    />
                    <span className="text-sm font-semibold truncate">{preset.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Tab 2: Live Photo Adjustments */}
          {editorTab === 'adjust' && (
            <div className="p-4 rounded-xl bg-[#191714] border border-[#2E2A24] space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs sm:text-sm">
                  <span className="text-[#C8C0B2] font-medium">Brightness</span>
                  <span className="font-mono text-amber-400 tabular-nums">
                    {formatSigned(edits.brightness)}
                  </span>
                </div>
                <input
                  type="range"
                  min={-40}
                  max={40}
                  step={2}
                  value={edits.brightness}
                  onChange={(e) => updateSlider('brightness', Number(e.target.value))}
                  className="studio-slider"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs sm:text-sm">
                  <span className="text-[#C8C0B2] font-medium">Contrast</span>
                  <span className="font-mono text-amber-400 tabular-nums">
                    {formatSigned(edits.contrast)}
                  </span>
                </div>
                <input
                  type="range"
                  min={-40}
                  max={40}
                  step={2}
                  value={edits.contrast}
                  onChange={(e) => updateSlider('contrast', Number(e.target.value))}
                  className="studio-slider"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs sm:text-sm">
                  <span className="text-[#C8C0B2] font-medium">Saturation</span>
                  <span className="font-mono text-amber-400 tabular-nums">
                    {formatSigned(edits.saturation)}
                  </span>
                </div>
                <input
                  type="range"
                  min={-50}
                  max={50}
                  step={2}
                  value={edits.saturation}
                  onChange={(e) => updateSlider('saturation', Number(e.target.value))}
                  className="studio-slider"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs sm:text-sm">
                  <span className="text-[#C8C0B2] font-medium">Warmth</span>
                  <span className="font-mono text-amber-400 tabular-nums">
                    {formatSigned(edits.warmth)}
                  </span>
                </div>
                <input
                  type="range"
                  min={-40}
                  max={40}
                  step={2}
                  value={edits.warmth}
                  onChange={(e) => updateSlider('warmth', Number(e.target.value))}
                  className="studio-slider"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs sm:text-sm">
                  <span className="text-[#C8C0B2] font-medium">Crop Zoom</span>
                  <span className="font-mono text-amber-400 tabular-nums">
                    {edits.zoom.toFixed(2)}×
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={1.45}
                  step={0.05}
                  value={edits.zoom}
                  onChange={(e) => updateSlider('zoom', Number(e.target.value))}
                  className="studio-slider"
                />
              </div>
            </div>
          )}

          {/* Tab 3: Stickers & Custom Caption */}
          {editorTab === 'fun' && (
            <div className="p-4 rounded-xl bg-[#191714] border border-[#2E2A24] space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs sm:text-sm text-[#C8C0B2] font-medium">
                  Custom Caption on Photo
                </label>
                <input
                  type="text"
                  maxLength={40}
                  value={edits.caption || ''}
                  onChange={(e) => onChangeEdits({ ...edits, caption: e.target.value })}
                  placeholder="e.g. Best Night Ever!"
                  className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#0F0E0C] border border-[#3A342B] text-[#F5F2EB] text-sm focus:outline-none focus:border-amber-400"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs sm:text-sm">
                  <span className="text-[#C8C0B2] font-medium">Tap Stickers to Add</span>
                  {stickers.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onChangeEdits({ ...edits, stickers: [] })}
                      className="text-xs text-amber-300 hover:underline"
                    >
                      Clear ({stickers.length})
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {STICKER_PALETTE.map((item) => {
                    const active = stickers.some((s) => s.symbol === item.symbol);
                    return (
                      <button
                        key={item.symbol}
                        type="button"
                        onClick={() => toggleSticker(item)}
                        className={`min-h-[52px] rounded-xl border text-2xl flex items-center justify-center transition-colors ${
                          active
                            ? 'border-amber-400 bg-amber-400/20'
                            : 'border-[#2E2A24] bg-[#12110F] hover:bg-[#221F1A]'
                        }`}
                        title={item.label}
                      >
                        {item.symbol}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {hasCustomAdjustments && (
            <button
              type="button"
              onClick={handleResetEdits}
              className="w-full min-h-[44px] px-4 rounded-xl bg-[#221F1A] hover:bg-[#2C2822] border border-[#322E27] text-xs font-semibold text-[#D7D0C3] flex items-center justify-center gap-2 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Filter & Adjustments</span>
            </button>
          )}
        </div>

        {/* Print Paper Size + Save & Print / Retake CTA Stack */}
        <div className="space-y-3">
          {autoPrintEnabled && onChangePaperSize && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#191714] border border-[#2E2A24]">
              <span className="text-xs font-semibold text-[#B8B1A3]">Printer Paper</span>
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: '4x6', label: '4×6 Photo' },
                    { id: 'a4', label: 'A4 Sheet' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangePaperSize(opt.id)}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-bold border transition-colors ${
                      paperSize === opt.id
                        ? 'border-amber-400 bg-amber-400/20 text-amber-300'
                        : 'border-[#2E2A24] bg-[#12110F] text-[#9D9587] hover:text-[#F5F2EB]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={!previewDataUrl || composing}
            onClick={onSaveAndShare}
            className="w-full min-h-[76px] px-6 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-[#141311] text-xl sm:text-2xl font-extrabold flex items-center justify-center gap-3 shadow-xl shadow-black/30 transition-colors"
          >
            {autoPrintEnabled ? (
              <Printer className="w-7 h-7 shrink-0" />
            ) : (
              <QrCode className="w-7 h-7 shrink-0" />
            )}
            <span>
              {autoPrintEnabled
                ? sheetsCount > 1
                  ? `Save & Print (${sheetsCount})`
                  : 'Save & Print'
                : 'Save & Get QR'}
            </span>
          </button>

          {printNotice && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-400/10 border border-amber-400/35 text-xs text-amber-200 text-center">
              {printNotice}
            </div>
          )}

          {!retakeUsed ? (
            <button
              type="button"
              onClick={onRetake}
              className="w-full min-h-[60px] px-6 rounded-xl bg-[#1D1A16] hover:bg-[#29241E] border border-[#3A342B] text-[#F5F2EB] text-lg font-bold flex items-center justify-center gap-3 transition-colors"
            >
              <RotateCcw className="w-5 h-5" />
              <span>Retake Once</span>
            </button>
          ) : (
            <div className="w-full min-h-[48px] px-5 rounded-xl bg-[#191714] border border-[#2C2821] text-[#9D9587] text-sm font-medium flex items-center justify-center">
              Retake used (1 of 1)
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface PrintingScreenProps {
  autoPrintEnabled?: boolean;
  printNotice?: string | null;
  onPrintAgain?: () => void;
}

export function PrintingScreen({
  autoPrintEnabled = true,
  printNotice,
  onPrintAgain,
}: PrintingScreenProps) {
  return (
    <div className="flex flex-col items-center justify-center min-h-full w-full p-8 text-center gap-7">
      <div className="w-24 h-24 rounded-3xl bg-amber-400/15 border border-amber-400/40 flex items-center justify-center text-amber-400 shadow-2xl">
        {autoPrintEnabled ? (
          <Printer className="w-12 h-12 animate-pulse" />
        ) : (
          <QrCode className="w-12 h-12 animate-pulse" />
        )}
      </div>

      <div className="space-y-2">
        <h2 className="font-display text-4xl sm:text-5xl font-bold">
          {autoPrintEnabled ? 'Printing Your Photos' : 'Saving Your Photos'}
        </h2>
        <p className="text-xl sm:text-2xl text-[#B8B1A3] max-w-lg mx-auto">
          {autoPrintEnabled
            ? 'Sending directly to your Windows printer and generating your mobile download QR.'
            : 'Preparing your high-resolution photo strip and generating your mobile download QR.'}
        </p>
      </div>

      {printNotice && (
        <div className="max-w-md px-4 py-2.5 rounded-xl bg-amber-400/10 border border-amber-400/35 text-sm text-amber-200">
          {printNotice}
        </div>
      )}

      {autoPrintEnabled && onPrintAgain && (
        <button
          type="button"
          onClick={onPrintAgain}
          className="min-h-[54px] px-6 rounded-xl bg-[#26231E] hover:bg-[#322E27] border border-[#3A342B] text-[#F5F2EB] text-base font-bold flex items-center gap-2 transition-colors"
        >
          <Printer className="w-5 h-5 text-amber-400" />
          <span>Send to Printer Again</span>
        </button>
      )}
    </div>
  );
}

interface ThanksScreenProps {
  qrDataUrl: string;
  galleryUrl: string;
  previewDataUrl: string | null;
  btsPhotos?: string[];
  boomerangDataUrl?: string | null;
  secondsLeft: number;
  retentionHours: number;
  printNotice?: string | null;
  onPrintNow?: () => void;
  onDone: () => void;
}

export function ThanksScreen({
  qrDataUrl,
  galleryUrl,
  previewDataUrl,
  btsPhotos = [],
  boomerangDataUrl = null,
  secondsLeft,
  retentionHours,
  printNotice,
  onPrintNow,
  onDone,
}: ThanksScreenProps) {
  return (
    <div className="flex flex-col lg:flex-row items-center justify-between min-h-full w-full p-6 sm:p-10 gap-8 max-w-7xl mx-auto">
      <div className="flex-1 flex flex-col justify-center items-center lg:items-start text-center lg:text-left gap-5">
        <div className="flex items-center gap-2.5 text-emerald-400 text-lg font-semibold">
          <Check className="w-5 h-5" />
          <span>Ready to Print &amp; Download</span>
        </div>

        <h2 className="font-display text-3xl sm:text-5xl font-extrabold text-balance">
          Scan to Download Your Photos
        </h2>

        <div className="flex flex-col sm:flex-row items-center gap-6 bg-[#191714] border border-[#2F2A23] p-6 rounded-2xl shadow-xl">
          <div className="bg-white p-4 rounded-xl shrink-0">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt="Scan to download studio and behind-the-scenes photos"
                className="w-44 h-44 sm:w-52 sm:h-52"
              />
            ) : (
              <div className="w-44 h-44 sm:w-52 sm:h-52 bg-stone-100 rounded-lg flex flex-col items-center justify-center gap-3 text-stone-700 text-sm font-medium">
                <div className="w-8 h-8 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
                <span>Generating QR...</span>
              </div>
            )}
          </div>

          <div className="space-y-3 text-left max-w-xs">
            <div className="text-xl font-bold text-[#F5F2EB]">
              Studio Photo{btsPhotos.length > 0 ? ' + Behind-the-Scenes' : ''}
            </div>
            <p className="text-base text-[#B8B1A3] leading-relaxed">
              Scan with your phone camera to download your studio photo
              {btsPhotos.length > 0
                ? ` and all ${btsPhotos.length} behind-the-scenes pose photos`
                : ''}
              . Active for {retentionHours} hours.
            </p>
            {galleryUrl && (
              <a
                href={galleryUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-block text-xs font-mono text-amber-400 underline break-all"
              >
                {galleryUrl}
              </a>
            )}
          </div>
        </div>

        {printNotice && (
          <div className="px-4 py-2.5 rounded-xl bg-amber-400/10 border border-amber-400/35 text-xs sm:text-sm text-amber-200 max-w-xl">
            {printNotice}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3.5 pt-2">
          <button
            type="button"
            onClick={onDone}
            className="min-h-[68px] px-10 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#141311] text-2xl font-extrabold transition-colors"
          >
            Done
          </button>
          {previewDataUrl && onPrintNow && (
            <button
              type="button"
              onClick={onPrintNow}
              className="min-h-[68px] px-7 rounded-xl bg-[#26231E] hover:bg-[#322E27] border border-amber-400/40 text-amber-200 text-lg font-bold flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Printer className="w-5 h-5" />
              <span>Print</span>
            </button>
          )}
          {previewDataUrl && (
            <a
              href={previewDataUrl}
              download="click-madi-photo.png"
              className="min-h-[68px] px-7 rounded-xl bg-[#1D1A16] hover:bg-[#29241E] border border-[#3A342B] text-[#F5F2EB] text-lg font-bold flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Download className="w-5 h-5" />
              <span>Save</span>
            </a>
          )}
          <span className="font-mono text-lg text-[#9D9587] tabular-nums ml-1">
            Resetting in {secondsLeft}s
          </span>
        </div>
      </div>

      {(previewDataUrl || btsPhotos.length > 0) && (
        <div className="hidden md:flex flex-1 flex-col gap-4 max-h-[580px] items-center justify-center bg-[#0B0A09] rounded-2xl border border-[#2B261F] p-5 shadow-2xl">
          {previewDataUrl && (
            <img
              src={previewDataUrl}
              alt="Final Studio Photo"
              className="max-h-[380px] max-w-full object-contain rounded-lg shadow-2xl"
            />
          )}
          {(btsPhotos.length > 0 || boomerangDataUrl) && (
            <div className="w-full space-y-2 border-t border-[#2B261F] pt-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-amber-400 text-center">
                {boomerangDataUrl ? 'Boomerang GIF + ' : ''}
                {btsPhotos.length > 0 ? `Behind-the-Scenes (${btsPhotos.length}) ` : ''}included in QR
              </div>
              <div className="flex items-center justify-center gap-2 overflow-x-auto pb-1">
                {boomerangDataUrl && (
                  <div className="relative shrink-0">
                    <img
                      src={boomerangDataUrl}
                      alt="Animated Boomerang GIF"
                      className="h-16 w-20 object-cover rounded-md border-2 border-amber-400"
                    />
                    <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/80 text-[9px] font-bold text-amber-300">
                      GIF
                    </span>
                  </div>
                )}
                {btsPhotos.slice(0, 6).map((pose, idx) => (
                  <img
                    key={idx}
                    src={pose}
                    alt={`Behind-the-scenes pose ${idx + 1}`}
                    className="h-16 w-20 object-cover rounded-md border border-[#3A342B] shrink-0"
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

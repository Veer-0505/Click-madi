import type { KioskScreen, PrintFormat, SessionStatus } from './kioskTypes';

export interface FlowState {
  screen: KioskScreen;
  format: PrintFormat | null;
  sessionStatus: SessionStatus | null;
  retakeUsed: boolean;
  privateMode: boolean;
}

export type FlowAction =
  | { type: 'START' }
  | { type: 'SELECT_FORMAT'; format: PrintFormat }
  | { type: 'SELECT_QUANTITY' }
  | { type: 'PAYMENT_CONFIRMED' }
  | { type: 'CAPTURE_COMPLETE' }
  | { type: 'RETAKE' }
  | { type: 'PRINT' }
  | { type: 'PRINT_SUCCESS' }
  | { type: 'IDLE_TIMEOUT' }
  | { type: 'PAYMENT_TIMEOUT' }
  | { type: 'BACK' }
  | { type: 'RESET' };

export function canRetake(state: Pick<FlowState, 'screen' | 'retakeUsed'>): boolean {
  return state.screen === 'PREVIEW';
}

export function canEnterCapture(
  state: Pick<FlowState, 'privateMode' | 'sessionStatus' | 'screen'>
): boolean {
  if (state.privateMode) return true;
  if (state.screen === 'PREVIEW') return true; // retake on already-paid session
  return state.sessionStatus === 'paid' || state.sessionStatus === 'capturing';
}

export function transitionFlow(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case 'RESET':
      return {
        ...state,
        screen: 'ATTRACT',
        format: null,
        sessionStatus: null,
        retakeUsed: false,
      };

    case 'IDLE_TIMEOUT':
      if (
        state.screen === 'FORMAT' ||
        state.screen === 'QUANTITY' ||
        state.screen === 'THANKS'
      ) {
        return {
          ...state,
          screen: 'ATTRACT',
          format: null,
          sessionStatus: null,
          retakeUsed: false,
        };
      }
      return state;

    case 'PAYMENT_TIMEOUT':
      if (state.screen === 'PAYMENT') {
        return {
          ...state,
          screen: 'ATTRACT',
          format: null,
          sessionStatus: 'expired',
          retakeUsed: false,
        };
      }
      return state;

    case 'START':
      if (state.screen !== 'ATTRACT') return state;
      return { ...state, screen: 'FORMAT', retakeUsed: false, sessionStatus: null };

    case 'SELECT_FORMAT':
      if (state.screen !== 'FORMAT') return state;
      if (action.format === 'newspaper') {
        return {
          ...state,
          format: 'newspaper',
          screen: state.privateMode ? 'CAPTURE' : 'PAYMENT',
          sessionStatus: state.privateMode ? 'capturing' : 'awaiting_payment',
        };
      }
      return {
        ...state,
        format: 'strips',
        screen: 'QUANTITY',
      };

    case 'SELECT_QUANTITY':
      if (state.screen !== 'QUANTITY') return state;
      return {
        ...state,
        screen: state.privateMode ? 'CAPTURE' : 'PAYMENT',
        sessionStatus: state.privateMode ? 'capturing' : 'awaiting_payment',
      };

    case 'PAYMENT_CONFIRMED':
      if (state.screen !== 'PAYMENT') return state;
      return {
        ...state,
        screen: 'CAPTURE',
        sessionStatus: 'paid',
      };

    case 'CAPTURE_COMPLETE':
      if (state.screen !== 'CAPTURE') return state;
      return {
        ...state,
        screen: 'PREVIEW',
        sessionStatus: 'preview',
      };

    case 'RETAKE':
      if (!canRetake(state)) return state;
      return {
        ...state,
        screen: 'CAPTURE',
        retakeUsed: true,
        sessionStatus: 'capturing',
      };

    case 'PRINT':
      if (state.screen !== 'PREVIEW') return state;
      return {
        ...state,
        screen: 'PRINTING',
        sessionStatus: 'printing',
      };

    case 'PRINT_SUCCESS':
      if (state.screen !== 'PRINTING' && state.screen !== 'PREVIEW') return state;
      return {
        ...state,
        screen: 'THANKS',
        sessionStatus: 'printed',
      };

    case 'BACK':
      if (state.screen === 'FORMAT') {
        return { ...state, screen: 'ATTRACT', format: null };
      }
      if (state.screen === 'QUANTITY') {
        return { ...state, screen: 'FORMAT', format: null };
      }
      if (state.screen === 'PAYMENT') {
        return {
          ...state,
          screen: state.format === 'newspaper' ? 'FORMAT' : 'QUANTITY',
          sessionStatus: null,
        };
      }
      return state;

    default:
      return state;
  }
}

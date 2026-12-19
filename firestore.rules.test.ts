/**
 * Security Rules Verification Spec for Click Madi Cloud Booth Settings.
 * Run with @firebase/rules-unit-testing against the Firestore Emulator to verify
 * that all Dirty Dozen attack payloads return PERMISSION_DENIED.
 */

export const DIRTY_DOZEN_CASES = [
  { id: 1, name: 'Unauthenticated gateway flip', path: 'settings/booth', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 2, name: 'Non-admin verified user gateway flip', path: 'settings/booth', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 3, name: 'Unverified admin email spoof', path: 'settings/booth', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 4, name: 'Shadow field injection (operatorPin / isSuperAdmin)', path: 'settings/booth', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 5, name: 'Invalid paymentGateway enum value', path: 'settings/booth', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 6, name: 'Spoofed updatedBy UID', path: 'settings/booth', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 7, name: 'Client-forged updatedAt timestamp', path: 'settings/booth', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 8, name: 'Mutating immutable createdAt', path: 'settings/booth', op: 'update', expect: 'PERMISSION_DENIED' },
  { id: 9, name: 'Oversized announcement string / invalid doc ID', path: 'settings/bad$id', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 10, name: 'Self-assigned admin privilege escalation', path: 'admins/attacker', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 11, name: 'Desynced audit log without atomic settings update', path: 'auditLogs/log_1', op: 'create', expect: 'PERMISSION_DENIED' },
  { id: 12, name: 'Audit log modification / deletion or settings delete', path: 'auditLogs/log_1', op: 'delete', expect: 'PERMISSION_DENIED' },
] as const;

export const VALID_ADMIN_SCENARIOS = [
  { name: 'Bootstrapped verified admin creates settings/booth', path: 'settings/booth', op: 'create', expect: 'ALLOW' },
  { name: 'Bootstrapped verified admin reads settings/booth', path: 'settings/booth', op: 'get', expect: 'ALLOW' },
  { name: 'Bootstrapped verified admin updates paymentGateway atomically with audit log', path: 'settings/booth + auditLogs/log_1', op: 'batch', expect: 'ALLOW' },
  { name: 'Bootstrapped verified admin lists auditLogs scoped to settingId == booth', path: 'auditLogs', op: 'list', expect: 'ALLOW' },
  { name: 'Bootstrapped verified admin adds/removes delegate admin', path: 'admins/uid_2', op: 'create', expect: 'ALLOW' },
] as const;

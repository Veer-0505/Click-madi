# Security Specification — Click Madi Cloud Booth Settings

## 1. Data Invariants
1. **Admin-Only Configuration**: Only the bootstrapped verified admin (`veerrr0505@gmail.com`, `email_verified == true`) or a UID listed in `/admins/{uid}` may read, create, or update `/settings/booth`. Unauthenticated visitors and non-admin Google accounts have zero access.
2. **No Secret Leakage**: Secrets (`operatorPin`, `adminPasscodeHash`, Razorpay keys, server tokens) are strictly forbidden from `/settings/booth` via `keys().hasOnly(...)` allowlisting.
3. **Immutable History & Identity**:
   - On `/settings/booth`, `createdAt` is immutable after creation, `updatedAt` must equal `request.time`, and `updatedBy` must equal `request.auth.uid`.
   - `/settings/booth` cannot be deleted or listed.
   - `/auditLogs/{logId}` entries are strictly append-only (`update`/`delete` denied), must reference an existing `/settings/{settingId}` (`settingId == 'booth'`), and must match `getAfter(/databases/$(database)/documents/settings/booth).data.paymentGateway == incoming().nextGateway`.
4. **No Self-Assigned Admin Roles**: Only the bootstrapped verified admin (`veerrr0505@gmail.com` with `email_verified == true`) can create, update, or delete `/admins/{userId}` documents.
5. **Email Verification Mandate**: Every authenticated write requires `request.auth.token.email_verified == true`.
6. **Strict ID & Size Hardening**: Every document ID path parameter is checked with `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars), and every string field enforces explicit `.size()` bounds matching `firebase-blueprint.json`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Gateway Flip**: `{ "paymentGateway": "mock" }` sent to `UPDATE /settings/booth` with `auth = null`.
2. **Non-Admin Verified User Gateway Flip**: `{ "paymentGateway": "mock", ... }` sent to `UPDATE /settings/booth` by `attacker@gmail.com` (`email_verified: true`).
3. **Email Spoof Attack (Unverified Admin Email)**: `UPDATE /settings/booth` with `auth.token.email = "veerrr0505@gmail.com"`, `email_verified = false`.
4. **Shadow Ghost Field Injection**: Valid admin `UPDATE /settings/booth` adding `{ "isSuperAdmin": true }` or `{ "operatorPin": "1234" }`.
5. **Invalid Payment Gateway Enum**: Valid admin `UPDATE /settings/booth` with `{ "paymentGateway": "free_hack" }`.
6. **Identity Spoofing on `updatedBy`**: Valid admin `CREATE /settings/booth` setting `"updatedBy": "someone_else_uid"`.
7. **Forged Client Timestamp**: Valid admin `UPDATE /settings/booth` setting `"updatedAt": "2020-01-01T00:00:00Z"` instead of `request.time`.
8. **Immutable `createdAt` Tampering**: Valid admin `UPDATE /settings/booth` modifying `"createdAt"`.
9. **Resource Exhaustion / Oversized String**: Valid admin `UPDATE /settings/booth` with `"announcement"` of 5000 chars or path ID `settingId` of 200 chars / invalid characters.
10. **Self-Assigned Admin Escalation**: Non-admin user `CREATE /admins/{ownUid}` with `{ "email": "attacker@gmail.com", "createdAt": request.time }`.
11. **Orphaned / Desynced Audit Log**: Valid admin `CREATE /auditLogs/log_1` with `"nextGateway": "razorpay"` when `/settings/booth` still has `"paymentGateway": "mock"` (no matching `writeBatch`).
12. **Audit Log Tampering or Deletion**: Valid admin `UPDATE /auditLogs/log_1` or `DELETE /auditLogs/log_1`, or `DELETE /settings/booth`.

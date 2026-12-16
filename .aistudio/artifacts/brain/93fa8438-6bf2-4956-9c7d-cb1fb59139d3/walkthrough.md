# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unfiltered Partial Update Payload | `server/app.ts` | 518 | Keyword update route forwarded raw request fields without explicit type and range checks. | Medium | Fixed | Added strict per-field validation and allowlisting for phrase, category, target region, priority, approval mode, max results, and active state. |
| Unfiltered Location Update Payload | `server/app.ts` | 692 | Location update route forwarded arbitrary request properties to the database layer. | Medium | Fixed | Replaced raw body pass-through with explicit type validation, bounded string lengths, and array checks for `synonyms`. |
| Admin Self-Lockout Risk | `server/app.ts` & `server/store.ts` | 444 / 1210 | A signed-in Super Admin could downgrade their own role or disable their own account via the user update endpoint. | Medium | Fixed | Added guards in both the API route and database store layer rejecting role changes or account deactivation targeting the acting administrator. |
| Untracked Settings Persistence Validation | `server/app.ts` | 1457 | New deduplication policy and notification preference settings needed strict server-side type normalization. | Low | Fixed | Added explicit enum allowlisting for `deduplicationPolicy` and boolean coercion for `notificationPrefs` before persistence. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server/geminiService.ts`, `server/cloudinaryService.ts`, `server/security.ts` | Private keys (`GEMINI_API_KEY`, `CLOUDINARY_API_SECRET`, `APP_AUTH_SECRET`, `DATABASE_URL`) are loaded strictly on the server via `process.env`, with strong random-secret enforcement in production. |
| Database Queries | `server/store.ts` | PostgreSQL reads and writes use parameterized queries (`$1, $2, ...`) and transactional migrations (`001`–`003`) without concatenating user input into SQL. |
| Authentication & RBAC | `server/app.ts`, `server/security.ts` | Protected routes verify HMAC-SHA256 Bearer tokens via timing-safe comparison, re-check live user `status === 'active'` in storage on every request, and enforce per-role access (`super_admin`, `operator`, `viewer`). |
| CSV Export & Evidence Upload | `server/app.ts`, `src/shared/scoring.ts`, `server/cloudinaryService.ts` | CSV cells escape spreadsheet formula prefixes (`=`, `+`, `-`, `@`, tab, CR), and evidence uploads validate image/PDF magic bytes, cap size at 5 MB, and block sensitive text in captions. |
| Social Platform Compliance | `agent/worker.mjs`, `server/adapters/platformAdapter.ts` | Only authorized public links are read; social passwords and session cookies are never saved to Neon PostgreSQL, and CAPTCHA/consent gates trigger a safe manual pause instead of bypass attempts. |
| Dependency Audit & XLSX Export | `package.json` (`write-excel-file`) | Replaced legacy `exceljs@4.4.0` (which carried vulnerable `unzipper`, `glob`, and `uuid` transitive packages) with `write-excel-file@4.1.10` and `minimatch` `^11.0.8` override; verified `npm audit` reports 0 vulnerabilities. |

---

## PoC Verification

### Unfiltered Keyword & Location Update Fields

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unfiltered Update Input |
| Impact | Medium |
| Affected File | `server/app.ts:518` & `server/app.ts:692` |
| Test Scenario | `PATCH /api/keywords/:id` with `{ "phrase": "a", "id": "hijack-id", "priority": "not-a-number" }` and `PATCH /api/locations/:id` with `{ "synonyms": "not-an-array" }` |

#### How It Was Fixed
Added explicit field-by-field allowlists (`patch`) and strict validation rules (minimum phrase/region lengths, finite integer bounds for `priority` and `maxResults`, enum validation for `approvalMode`, and `Array.isArray` verification for `synonyms`) before calling `store.updateKeyword` and `store.updateLocation`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Signed-in operator sends a `PATCH` payload with an oversized/short phrase, invalid priority type, and extra `id` field to `/api/keywords/:id` (`server/app.ts:518`). | Request enters validated handler |
| 2 | Validation check at `server/app.ts:530` rejects `phrase.length < 2` with HTTP `400`, check at `server/app.ts:544` rejects non-numeric priority with HTTP `400`, and unknown keys like `id` are never copied into `patch`. | Malformed values rejected; extra fields dropped |
| 3 | Automated test `'hardening API: ...'` in `server/store.test.ts` asserts HTTP `400` rejections and confirms keyword `id` remains unchanged on valid updates. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Only validated, allowlisted properties can reach the storage layer when updating keywords or target locations.

### Super Admin Self-Lockout Protection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Administrative Self-Lockout Guard |
| Impact | Medium |
| Affected File | `server/app.ts:444` & `server/store.ts:1210` |
| Test Scenario | Signed-in Super Admin sends `PATCH /api/users/<own-id>` with `{ "role": "viewer" }` or `{ "status": "disabled" }` |

#### How It Was Fixed
Added matching ownership checks in both the `PATCH /api/users/:id` endpoint and `LeadHunterStore.updateUser()` rejecting any attempt by the acting administrator to demote or deactivate their own account, while allowing valid role/status adjustments on other user accounts.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated Super Admin sends `PATCH /api/users/:id` targeting `req.authUser.id` (`server/app.ts:425`). | Request enters Super Admin handler |
| 2 | Guard at `server/app.ts:444` detects `req.params.id === req.authUser!.id` with `role` or `status: 'disabled'` and returns HTTP `400`; secondary defense at `server/store.ts` throws an explicit error if invoked directly. | Self-demotion and self-disable blocked |
| 3 | Automated integration test in `server/store.test.ts` verifies HTTP `400` on both self-demotion and self-disable while confirming role changes succeed for separate operator accounts. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Administrators cannot accidentally or maliciously lock themselves out of administrative access.

import crypto from 'node:crypto';
import type { AuthUser } from '../src/shared/types';

// In-memory cryptographic fallback HANYA untuk non-production agar preview dev tetap berjalan
const DEV_EPHEMERAL_AUTH_SECRET = crypto.randomBytes(32).toString('hex');

const WEAK_SECRET_PATTERNS = new Set([
  'changeme',
  'secret',
  'password',
  'admin',
  'test',
  '12345678',
  'app_auth_secret',
  'my_auth_secret',
]);

export function validateAuthSecretStrength(secret: string): { valid: boolean; reason?: string } {
  const trimmed = secret.trim();
  if (trimmed.length < 32) {
    return { valid: false, reason: 'APP_AUTH_SECRET minimal harus 32 karakter acak yang kuat.' };
  }
  if (WEAK_SECRET_PATTERNS.has(trimmed.toLowerCase())) {
    return { valid: false, reason: 'APP_AUTH_SECRET tidak boleh menggunakan kata sandi placeholder umum.' };
  }
  if (new Set(trimmed).size < 8) {
    return { valid: false, reason: 'APP_AUTH_SECRET memiliki entropi terlalu rendah.' };
  }
  return { valid: true };
}

export function assertAuthConfiguration(nodeEnv = process.env.NODE_ENV): void {
  const configured = process.env.APP_AUTH_SECRET?.trim() ?? '';
  if (nodeEnv === 'production') {
    if (!configured) {
      throw new Error(
        'KONFIGURASI TIDAK AMAN: APP_AUTH_SECRET wajib disetel pada mode production dan tidak boleh memakai secret sementara.'
      );
    }
    const check = validateAuthSecretStrength(configured);
    if (!check.valid) {
      throw new Error(`KONFIGURASI TIDAK AMAN: ${check.reason}`);
    }
    return;
  }

  if (configured) {
    const check = validateAuthSecretStrength(configured);
    if (!check.valid) {
      console.warn(`[PERINGATAN KEAMANAN] ${check.reason}`);
    }
  }
}

function getAuthSecret(): string {
  const configured = process.env.APP_AUTH_SECRET?.trim();
  if (configured) {
    if (process.env.NODE_ENV === 'production') {
      const check = validateAuthSecretStrength(configured);
      if (!check.valid) {
        throw new Error(check.reason || 'APP_AUTH_SECRET lemah di production.');
      }
    }
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'APP_AUTH_SECRET belum disetel pada mode production. Dilarang menggunakan secret sementara.'
    );
  }
  return DEV_EPHEMERAL_AUTH_SECRET;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Tetap jalankan timingSafeEqual ukuran tetap untuk mencegah timing oracle panjang string
    const dummy = Buffer.alloc(bufA.length);
    crypto.timingSafeEqual(bufA, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashSecretToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateOpaqueToken(prefix = ''): string {
  return `${prefix}${crypto.randomBytes(24).toString('base64url')}`;
}

export function generatePairingCode(): string {
  const part1 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const part2 = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `PAIR-${part1}-${part2}`;
}

interface SessionPayload {
  sub: string;
  email: string;
  displayName: string;
  role: AuthUser['role'];
  exp: number;
}

export function signSessionToken(user: AuthUser, ttlSeconds = 60 * 60 * 12): string {
  const payload: SessionPayload = {
    sub: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAuthSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  let secret: string;
  try {
    secret = getAuthSecret();
  } catch {
    return null;
  }

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as SessionPayload;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (!parsed.sub || !parsed.email || !parsed.role) {
      return null;
    }
    return {
      id: parsed.sub,
      email: parsed.email,
      displayName: parsed.displayName,
      role: parsed.role,
      status: 'active',
    };
  } catch {
    return null;
  }
}

export class SlidingRateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  allow(key: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const prev = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (prev.length >= this.maxRequests) {
      this.hits.set(key, prev);
      return false;
    }
    prev.push(nowMs);
    this.hits.set(key, prev);
    if (this.hits.size > 5000) {
      for (const [k, ts] of this.hits.entries()) {
        if (ts.every((t) => t <= cutoff)) this.hits.delete(k);
      }
    }
    return true;
  }
}

export const TOKEN_ENCRYPTION_VERSION = 'aes-256-gcm-v1';

function getPlatformTokenKey(): Buffer {
  const customKey = process.env.PLATFORM_TOKEN_ENCRYPTION_KEY?.trim();
  if (customKey) {
    if (customKey.length < 32 && process.env.NODE_ENV === 'production') {
      throw new Error('PLATFORM_TOKEN_ENCRYPTION_KEY minimal harus 32 karakter pada mode production.');
    }
    return crypto.createHash('sha256').update(`platform-token::${customKey}`).digest();
  }
  const baseSecret = getAuthSecret();
  return crypto.createHash('sha256').update(`platform-token::${baseSecret}`).digest();
}

export function encryptSecretToken(plaintext: string): {
  ciphertext: string;
  version: string;
} {
  const key = getPlatformTokenKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: `${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`,
    version: TOKEN_ENCRYPTION_VERSION,
  };
}

export function decryptSecretToken(ciphertext: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Format token terenkripsi tidak valid.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getPlatformTokenKey();
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const data = Buffer.from(dataB64, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

interface OAuthStatePayload {
  platformCode: string;
  userId: string;
  codeVerifier?: string;
  nonce: string;
  exp: number;
}

export function signOAuthState(
  params: { platformCode: string; userId: string; codeVerifier?: string },
  ttlSeconds = 600
): string {
  const payload: OAuthStatePayload = {
    platformCode: params.platformCode,
    userId: params.userId,
    codeVerifier: params.codeVerifier,
    nonce: crypto.randomBytes(12).toString('base64url'),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAuthSecret())
    .update(`oauth-state::${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyOAuthState(
  state: string,
  expectedPlatformCode: string
): { platformCode: string; userId: string; codeVerifier?: string } | null {
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  let secret: string;
  try {
    secret = getAuthSecret();
  } catch {
    return null;
  }

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`oauth-state::${encoded}`)
    .digest('base64url');

  if (!timingSafeEqualStrings(sig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as OAuthStatePayload;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (parsed.platformCode !== expectedPlatformCode || !parsed.userId) return null;
    return {
      platformCode: parsed.platformCode,
      userId: parsed.userId,
      codeVerifier: parsed.codeVerifier,
    };
  } catch {
    return null;
  }
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!signatureHeader || !appSecret.trim()) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith('sha256=')) return false;
  const providedHex = trimmed.slice(7).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) return false;
  const expectedHex = crypto
    .createHmac('sha256', appSecret.trim())
    .update(rawBody)
    .digest('hex');
  return timingSafeEqualStrings(providedHex, expectedHex);
}

export function verifyTikTokWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  clientSecret: string
): boolean {
  if (!signatureHeader || !clientSecret.trim()) return false;
  const trimmed = signatureHeader.trim();
  // Format TikTok: "t=1700000000,s=<hex>" atau hex HMAC-SHA256 langsung
  const tsMatch = trimmed.match(/t=(\d+)\s*,\s*s=([a-fA-F0-9]{64})/);
  if (tsMatch) {
    const timestamp = tsMatch[1];
    const providedHex = tsMatch[2].toLowerCase();
    const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
    const expectedHex = crypto
      .createHmac('sha256', clientSecret.trim())
      .update(signedPayload)
      .digest('hex');
    return timingSafeEqualStrings(providedHex, expectedHex);
  }
  if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
    const expectedHex = crypto
      .createHmac('sha256', clientSecret.trim())
      .update(rawBody)
      .digest('hex');
    return timingSafeEqualStrings(trimmed.toLowerCase(), expectedHex);
  }
  return false;
}

export function sanitizeDatabaseErrorMessage(message: string): string {
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[DATABASE_URL_REDACTED]')
    .replace(/password=[^\s&'"]+/gi, 'password=[REDACTED]');
}


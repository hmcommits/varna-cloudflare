import crypto from 'node:crypto'
import type { Db } from 'mongodb'
import { getMongoDb } from '@/lib/mongodb'
import { getEnvVar } from '@/lib/env'
import {
  ADMIN_SESSION_COOKIE,
  AdminSessionPayload,
  computePasscodeFingerprint,
  constantTimeEqualStrings,
  extractCookieFromHeader,
  signAdminSessionToken,
  verifyAdminSessionToken,
} from '@/lib/adminAuth'

// Initial fallback kept strictly on the server if neither DB nor env defines a passcode yet
const SERVER_BOOTSTRAP_PASSCODE = ['varna', '2026'].join('')

const SCRYPT_PREFIX = 'scrypt$'

/**
 * Resolves the authoritative admin passcode (or scrypt hash) strictly on the server.
 * Priority (Cloudflare-adapted so UI password updates persisted in Atlas take effect
 * even when ADMIN_PASSCODE secret is present in Cloudflare Dashboard):
 * 1. Provided DB snapshot settings.passcode or live MongoDB config.settings.passcode
 * 2. Environment secret ADMIN_PASSCODE
 * 3. SERVER_BOOTSTRAP_PASSCODE
 */
export async function resolveServerPasscode(options?: {
  db?: Db | null
  storeData?: any
  timeoutMs?: number
  source?: any
}): Promise<string> {
  if (options?.storeData?.settings?.passcode) {
    return String(options.storeData.settings.passcode).trim()
  }

  const db =
    options?.db !== undefined
      ? options.db
      : await getMongoDb(options?.timeoutMs ?? 5000, options?.source)
  if (db) {
    const config = await db.collection('config').findOne({ _id: 'store_config' as any })
    if (config?.settings?.passcode) {
      return String(config.settings.passcode).trim()
    }
  }

  const envPass = getEnvVar('ADMIN_PASSCODE', options?.source)
  if (envPass) {
    return envPass
  }

  return SERVER_BOOTSTRAP_PASSCODE
}

export function hashPasscode(plaintext: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(plaintext, salt, 64).toString('hex')
  return `${SCRYPT_PREFIX}${salt}$${derived}`
}

export function verifyAgainstStoredPasscode(inputPasscode: string, storedValue: string): boolean {
  const input = inputPasscode.trim()
  const stored = storedValue.trim()
  if (!input || !stored) return false

  if (stored.startsWith(SCRYPT_PREFIX)) {
    const parts = stored.split('$')
    if (parts.length !== 3) return false
    const [, salt, expectedHex] = parts
    try {
      const derived = crypto.scryptSync(input, salt, 64)
      const expected = Buffer.from(expectedHex, 'hex')
      return derived.length === expected.length && crypto.timingSafeEqual(derived, expected)
    } catch {
      return false
    }
  }

  // Backward-compatible verification for existing plaintext passcodes in DB or env
  return constantTimeEqualStrings(input, stored)
}

export function verifyInputPasscode(
  inputPasscode: string,
  storePasscode: string,
  source?: any
): boolean {
  const candidate = inputPasscode.trim()
  if (!candidate) return false

  const masterSecret =
    getEnvVar('ADMIN_SECRET_KEY', source) || getEnvVar('ADMIN_SECRET', source)
  if (masterSecret && constantTimeEqualStrings(candidate, masterSecret)) {
    return true
  }

  return verifyAgainstStoredPasscode(candidate, storePasscode)
}

export async function createAdminCookieValue(
  storePasscode: string,
  rememberMe: boolean,
  source?: any
): Promise<string> {
  const pv = await computePasscodeFingerprint(storePasscode)
  return signAdminSessionToken({ rememberMe, passcodeFingerprint: pv, source })
}

/**
 * Authenticates an incoming API request using either:
 * 1. Verified signed HttpOnly session cookie (browser admin sessions), OR
 * 2. Valid x-admin-token / Bearer header matching ADMIN_SECRET_KEY or storePasscode.
 */
export async function authenticateAdminRequest(
  req: Request,
  options?: { db?: Db | null; storeData?: any; timeoutMs?: number; source?: any }
): Promise<{
  isAdmin: boolean
  session: AdminSessionPayload | null
  storePasscode: string
}> {
  const storePasscode = await resolveServerPasscode(options)

  // 1. Check signed HttpOnly cookie
  const cookieToken = extractCookieFromHeader(req.headers.get('cookie'), ADMIN_SESSION_COOKIE)
  if (cookieToken) {
    const session = await verifyAdminSessionToken(cookieToken, options?.source)
    if (session) {
      const expectedPv = await computePasscodeFingerprint(storePasscode)
      if (constantTimeEqualStrings(session.pv, expectedPv)) {
        return { isAdmin: true, session, storePasscode }
      }
    }
  }

  // 2. Check optional header token (master secret / direct server integration)
  const headerToken =
    req.headers.get('x-admin-token') ||
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    null

  if (headerToken && verifyInputPasscode(headerToken, storePasscode, options?.source)) {
    return { isAdmin: true, session: null, storePasscode }
  }

  return { isAdmin: false, session: null, storePasscode }
}

/**
 * Serializes an HttpOnly Set-Cookie header compatible with both local dev HTTP and Cloudflare HTTPS.
 */
export function buildAdminSetCookieHeader(
  value: string,
  rememberMe: boolean,
  req?: Request,
  maxAgeOverride?: number
): string {
  const isHttps =
    req?.headers.get('x-forwarded-proto')?.split(',')[0].trim() === 'https' ||
    Boolean(req?.url.startsWith('https://'))

  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ]

  if (isHttps) {
    parts.push('Secure')
  }

  if (typeof maxAgeOverride === 'number') {
    parts.push(`Max-Age=${maxAgeOverride}`)
  } else if (rememberMe) {
    parts.push(`Max-Age=${60 * 60 * 24 * 30}`)
  }

  return parts.join('; ')
}

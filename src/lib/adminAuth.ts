import { getEnvVar } from '@/lib/env'

/**
 * Edge-compatible admin session token utilities using Web Crypto API (HMAC-SHA256).
 * Safe to import in both Astro Middleware (Cloudflare Workers) and API endpoints.
 * Never import this file from 'use client' components.
 */

export const ADMIN_SESSION_COOKIE = 'varna_admin_session'

export interface AdminSessionPayload {
  role: 'admin'
  iat: number
  exp: number
  rememberMe: boolean
  pv: string // Short SHA-256 fingerprint of active passcode so password changes invalidate older cookies
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function getSigningSecret(source?: any): string {
  return (
    getEnvVar('AUTH_SECRET', source) ||
    getEnvVar('ADMIN_SECRET_KEY', source) ||
    getEnvVar('ADMIN_SECRET', source) ||
    getEnvVar('MONGODB_URI', source) ||
    'varna-local-dev-signing-key-only'
  ).trim()
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  return constantTimeEqualBytes(encoder.encode(a), encoder.encode(b))
}

async function importHmacKey(source?: any): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(getSigningSecret(source)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

export async function computePasscodeFingerprint(passcodeValue: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    encoder.encode(passcodeValue)
  )
  const bytes = new Uint8Array(digest)
  return Array.from(bytes.slice(0, 8))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export async function signAdminSessionToken(options: {
  rememberMe: boolean
  passcodeFingerprint: string
  source?: any
}): Promise<string> {
  const now = Date.now()
  // Remember Me: 30 days; non-remembered: 12 hours
  const ttlMs = options.rememberMe ? 30 * 24 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000
  const payload: AdminSessionPayload = {
    role: 'admin',
    iat: now,
    exp: now + ttlMs,
    rememberMe: options.rememberMe,
    pv: options.passcodeFingerprint,
  }

  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)))
  const key = await importHmacKey(options.source)
  const sigBuffer = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64))
  const sigB64 = toBase64Url(new Uint8Array(sigBuffer))
  return `${payloadB64}.${sigB64}`
}

export async function verifyAdminSessionToken(
  token: string | undefined | null,
  source?: any
): Promise<AdminSessionPayload | null> {
  if (!token || typeof token !== 'string') return null
  const parts = token.trim().split('.')
  if (parts.length !== 2) return null

  const [payloadB64, sigB64] = parts
  if (!payloadB64 || !sigB64) return null

  try {
    const key = await importHmacKey(source)
    const sigBytes = fromBase64Url(sigB64)
    const sigArrayBuffer = sigBytes.buffer.slice(
      sigBytes.byteOffset,
      sigBytes.byteOffset + sigBytes.byteLength
    ) as ArrayBuffer
    const isValid = await globalThis.crypto.subtle.verify(
      'HMAC',
      key,
      sigArrayBuffer,
      encoder.encode(payloadB64)
    )
    if (!isValid) return null

    const payloadJson = decoder.decode(fromBase64Url(payloadB64))
    const payload = JSON.parse(payloadJson) as AdminSessionPayload
    if (
      payload?.role !== 'admin' ||
      typeof payload.exp !== 'number' ||
      Date.now() > payload.exp
    ) {
      return null
    }
    return payload
  } catch {
    return null
  }
}

export function extractCookieFromHeader(
  cookieHeader: string | null,
  cookieName: string
): string | null {
  if (!cookieHeader) return null
  const pairs = cookieHeader.split(';')
  for (const pair of pairs) {
    const idx = pair.indexOf('=')
    if (idx === -1) continue
    const name = pair.slice(0, idx).trim()
    if (name === cookieName) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim())
      } catch {
        return pair.slice(idx + 1).trim()
      }
    }
  }
  return null
}

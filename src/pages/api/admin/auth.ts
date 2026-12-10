import type { APIRoute } from 'astro'
import { getMongoDb } from '@/lib/mongodb'
import {
  authenticateAdminRequest,
  buildAdminSetCookieHeader,
  createAdminCookieValue,
  verifyInputPasscode,
} from '@/lib/adminServerAuth'

export const prerender = false

// Lightweight per-isolate IP brute-force rate limiting (10 attempts per 5 minutes)
const MAX_ATTEMPTS = 10
const WINDOW_MS = 5 * 60 * 1000
const loginAttempts = new Map<string, { count: number; resetAt: number }>()

function getClientIp(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip')
  if (cfIp) return cfIp.trim()
  const forwarded = req.headers.get('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim()
  return req.headers.get('x-real-ip') || 'local'
}

function isRateLimited(ip: string): boolean {
  const now = Date.now()
  const entry = loginAttempts.get(ip)
  if (!entry || now > entry.resetAt) {
    return false
  }
  return entry.count >= MAX_ATTEMPTS
}

function recordFailedAttempt(ip: string): void {
  const now = Date.now()
  const entry = loginAttempts.get(ip)
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MS })
  } else {
    entry.count += 1
  }
}

function clearAttempts(ip: string): void {
  loginAttempts.delete(ip)
}

/**
 * GET /api/admin/auth
 * Verifies the caller's signed HttpOnly session cookie (and passcode fingerprint) on the server.
 */
export const GET: APIRoute = async ({ request, locals }) => {
  try {
    const db = await getMongoDb(3000, locals)
    const { isAdmin, session } = await authenticateAdminRequest(request, { db, source: locals })

    return new Response(
      JSON.stringify({
        authenticated: isAdmin,
        rememberMe: Boolean(session?.rememberMe),
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'private, no-store, max-age=0',
        },
      }
    )
  } catch (err) {
    console.error('Auth status check failed:', err)
    return new Response(JSON.stringify({ authenticated: false, rememberMe: false }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store, max-age=0',
      },
    })
  }
}

/**
 * POST /api/admin/auth
 * Server-side passcode verification. Issues a signed HttpOnly session cookie.
 * Never returns the raw passcode or secrets to the browser.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  try {
    const clientIp = getClientIp(request)
    if (isRateLimited(clientIp)) {
      return new Response(
        JSON.stringify({ error: 'Too many login attempts. Please wait a few minutes and try again.' }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    const body: any = await request.json()
    const passcode = typeof body?.passcode === 'string' ? body.passcode : ''
    const rememberMe = body?.rememberMe !== false

    if (!passcode.trim()) {
      return new Response(JSON.stringify({ error: 'Passcode is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const db = await getMongoDb(5000, locals)
    const { storePasscode } = await authenticateAdminRequest(request, { db, source: locals })
    const isAuthorized = verifyInputPasscode(passcode, storePasscode, locals)

    if (!isAuthorized) {
      recordFailedAttempt(clientIp)
      return new Response(JSON.stringify({ error: 'Invalid passcode' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    clearAttempts(clientIp)

    const cookieValue = await createAdminCookieValue(storePasscode, rememberMe, locals)
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store, max-age=0',
      'Set-Cookie': buildAdminSetCookieHeader(cookieValue, rememberMe, request),
    })

    return new Response(
      JSON.stringify({
        success: true,
        rememberMe,
      }),
      {
        status: 200,
        headers,
      }
    )
  } catch (err: any) {
    console.error('Auth API error:', err)
    return new Response(JSON.stringify({ error: 'Authentication failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

/**
 * DELETE /api/admin/auth
 * Ends the admin session cleanly by expiring the HttpOnly cookie.
 */
export const DELETE: APIRoute = async ({ request }) => {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'private, no-store, max-age=0',
    'Set-Cookie': buildAdminSetCookieHeader('', false, request, 0),
  })

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers,
  })
}

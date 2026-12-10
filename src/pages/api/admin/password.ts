import type { APIRoute } from 'astro'
import { getMongoDb } from '@/lib/mongodb'
import {
  authenticateAdminRequest,
  buildAdminSetCookieHeader,
  createAdminCookieValue,
  hashPasscode,
  verifyAgainstStoredPasscode,
} from '@/lib/adminServerAuth'

export const prerender = false

/**
 * POST /api/admin/password
 * Authenticated server-side password update for Cloudflare Workers + MongoDB Atlas.
 * Verifies current password, hashes the new password with scrypt, persists it to Atlas,
 * and rotates the signed HttpOnly session cookie.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  try {
    const db = await getMongoDb(8000, locals)
    const { isAdmin, session, storePasscode } = await authenticateAdminRequest(request, {
      db,
      source: locals,
    })

    if (!isAdmin) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: Please sign in again to change the vault password.' }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    const body: any = await request.json()
    const currentPassword =
      typeof body?.currentPassword === 'string' ? body.currentPassword.trim() : ''
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword.trim() : ''

    if (!currentPassword || !newPassword) {
      return new Response(
        JSON.stringify({ error: 'Current password and new password are required.' }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    if (newPassword.length < 4) {
      return new Response(
        JSON.stringify({ error: 'New password must be at least 4 characters long.' }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    if (!verifyAgainstStoredPasscode(currentPassword, storePasscode)) {
      return new Response(
        JSON.stringify({ error: 'Current password is incorrect. Please enter your existing passcode.' }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    if (!db) {
      return new Response(
        JSON.stringify({ error: 'Cloud database unavailable. Unable to update password.' }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    const hashed = hashPasscode(newPassword)
    const nowIso = new Date().toISOString()

    await db.collection('config').updateOne(
      { _id: 'store_config' as any },
      {
        $set: {
          'settings.passcode': hashed,
          lastUpdated: nowIso,
        },
      }
    )

    // Re-sign the HttpOnly cookie with the new passcode fingerprint so this admin stays signed in
    const rememberMe = session ? session.rememberMe : true
    const nextCookie = await createAdminCookieValue(hashed, rememberMe, locals)

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store, max-age=0',
        'Set-Cookie': buildAdminSetCookieHeader(nextCookie, rememberMe, request),
      },
    })
  } catch (err: any) {
    console.error('Password update error:', err)
    return new Response(
      JSON.stringify({ error: err?.message || 'Failed to update password.' }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    )
  }
}

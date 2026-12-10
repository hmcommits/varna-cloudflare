import type { APIRoute } from 'astro'
import { getMongoDb, getLastMongoError } from '@/lib/mongodb'
import { defaultStoreData } from '@/data/defaultStoreData'
import { StoreState } from '@/types/store'
import { reconcileStoreCategories } from '@/lib/categoryUtils'
import { authenticateAdminRequest } from '@/lib/adminServerAuth'

export const prerender = false

/**
 * Strips both the admin passcode/hash AND customer enquiry PII before sending
 * store data to unauthenticated public storefront visitors.
 */
function sanitizeForPublic(data: any): any {
  const sanitized = { ...data, enquiries: [] }
  if (sanitized.settings) {
    sanitized.settings = { ...sanitized.settings }
    delete sanitized.settings.passcode
  }
  return sanitized
}

/**
 * Strips the passcode/hash even for authenticated admin reads so passwords
 * never leave the server. Keeps enquiries intact for dashboard/orders views.
 */
function sanitizeForAdmin(data: any): any {
  const sanitized = { ...data }
  if (sanitized.settings) {
    sanitized.settings = { ...sanitized.settings }
    delete sanitized.settings.passcode
  }
  return sanitized
}

export const GET: APIRoute = async ({ request, locals }) => {
  try {
    const db = await getMongoDb(5000, locals)
    let storeData: any = null

    if (db) {
      const config = await db.collection('config').findOne({ _id: 'store_config' as any })
      if (config) {
        const { _id: _, ...data } = config
        storeData = data
      } else {
        // Seed MongoDB Atlas on first connect
        const initialData = defaultStoreData
        await db.collection('config').updateOne(
          { _id: 'store_config' as any },
          { $set: { ...initialData, _id: 'store_config' } },
          { upsert: true }
        )
        storeData = initialData
      }
    } else {
      storeData = defaultStoreData
    }

    const { isAdmin } = await authenticateAdminRequest(request, {
      db,
      storeData: db ? storeData : undefined,
      source: locals,
    })

    // Ensure stale emblem, raw fabric photo, or older boxed logo is replaced with transparent brandmark
    if (
      !storeData?.settings?.logoUrl ||
      storeData.settings.logoUrl.includes('varna-emblem') ||
      storeData.settings.logoUrl.includes('1793867092112') ||
      storeData.settings.logoUrl.includes('varna-curved-brandmark')
    ) {
      if (storeData && storeData.settings) {
        storeData.settings.logoUrl =
          'https://res.cloudinary.com/o6jv6xte/image/upload/v1793872122/varna_store/logo/varna-brandmark-transparent-v3.webp'
      }
    }

    // Ensure category titles and product categories are trimmed of accidental whitespace
    if (storeData?.categories && Array.isArray(storeData.categories)) {
      storeData.categories = storeData.categories.map((c: any) => ({
        ...c,
        title: typeof c.title === 'string' ? c.title.trim() : c.title,
      }))
    }
    if (storeData?.products && Array.isArray(storeData.products)) {
      storeData.products = storeData.products.map((p: any) => ({
        ...p,
        category: typeof p.category === 'string' ? p.category.trim() : p.category,
      }))
    }

    // Reconcile and normalize product categories against active store categories
    storeData = reconcileStoreCategories(storeData)

    // Strip passcode everywhere, and strip customer enquiry PII from public storefront responses
    const responseData = isAdmin ? sanitizeForAdmin(storeData) : sanitizeForPublic(storeData)

    return new Response(JSON.stringify(responseData), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': isAdmin
          ? 'private, no-store, max-age=0'
          : 'no-store, max-age=0, must-revalidate',
      },
    })
  } catch (err: any) {
    console.error('Error fetching store state:', err)
    return new Response(JSON.stringify(sanitizeForPublic(defaultStoreData)), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, max-age=0, must-revalidate',
      },
    })
  }
}

export const POST: APIRoute = async ({ request, locals }) => {
  try {
    // Allow up to 8000ms for connection to ensure data is safely persisted on Edge
    const db = await getMongoDb(8000, locals)

    let existingSnapshot: any = null
    if (db) {
      existingSnapshot = await db.collection('config').findOne({ _id: 'store_config' as any })
    }

    const { isAdmin, storePasscode } = await authenticateAdminRequest(request, {
      db,
      storeData: existingSnapshot,
      source: locals,
    })

    if (!isAdmin) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: Invalid or missing administrator session' }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    if (!db) {
      const detail =
        getLastMongoError() ||
        'Could not establish connection to MongoDB Atlas. Ensure 0.0.0.0/0 is enabled in Atlas Network Access.'
      return new Response(
        JSON.stringify({
          error: `Database unavailable: ${detail}`,
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    const body: StoreState = await request.json()
    body.lastUpdated = new Date().toISOString()

    // Always preserve server-side passcode/hash (never wiped or overwritten via generic store save)
    body.settings = {
      ...(body.settings || ({} as any)),
      passcode: existingSnapshot?.settings?.passcode || storePasscode,
    }

    // Prevent stale empty enquiries list from wiping existing customer enquiries
    if (
      (!Array.isArray(body.enquiries) || body.enquiries.length === 0) &&
      Array.isArray(existingSnapshot?.enquiries) &&
      existingSnapshot.enquiries.length > 0
    ) {
      body.enquiries = existingSnapshot.enquiries
    }

    // Trim category titles and product categories before persisting
    if (body.categories && Array.isArray(body.categories)) {
      body.categories = body.categories.map((c) => ({
        ...c,
        title: typeof c.title === 'string' ? c.title.trim() : c.title,
      }))
    }
    if (body.products && Array.isArray(body.products)) {
      body.products = body.products.map((p) => ({
        ...p,
        category: typeof p.category === 'string' ? p.category.trim() : p.category,
      }))
    }

    const reconciledBody = reconcileStoreCategories(body)

    await db.collection('config').updateOne(
      { _id: 'store_config' as any },
      { $set: { ...reconciledBody, _id: 'store_config' } },
      { upsert: true }
    )

    return new Response(
      JSON.stringify({
        success: true,
        timestamp: reconciledBody.lastUpdated,
        storage: 'mongodb-atlas',
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'private, no-store, max-age=0',
        },
      }
    )
  } catch (err: any) {
    console.error('Error saving store state:', err)
    return new Response(JSON.stringify({ error: err.message || 'Failed to save store state' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

import type { APIRoute } from 'astro'
import { processAndUploadImage } from '@/lib/cloudinary'
import { getMongoDb } from '@/lib/mongodb'
import { authenticateAdminRequest } from '@/lib/adminServerAuth'

export const prerender = false

const MAX_FILE_SIZE = 10 * 1024 * 1024 // 10MB limit

export const POST: APIRoute = async ({ request, locals }) => {
  try {
    // 1. Authentication check (signed HttpOnly cookie or server token)
    const db = await getMongoDb(5000, locals)
    const { isAdmin } = await authenticateAdminRequest(request, { db, source: locals })

    if (!isAdmin) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized: Invalid or missing administrator session' }),
        {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    // 2. Parse form data
    const formData = await request.formData()
    const file = formData.get('file') as File | null

    if (!file) {
      return new Response(JSON.stringify({ error: 'No image file provided' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // 3. File size ceiling check (10MB limit)
    if (file.size > MAX_FILE_SIZE) {
      return new Response(
        JSON.stringify({
          error: `File size (${(file.size / (1024 * 1024)).toFixed(1)}MB) exceeds the 10MB limit. Please upload an image under 10MB.`,
        }),
        {
          status: 413,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    // 4. File type check - Supports all image formats (JPEG, PNG, WEBP, HEIC, HEIF, AVIF, GIF, SVG, TIFF, BMP, JFIF)
    const isImage =
      (file.type && file.type.startsWith('image/')) ||
      Boolean(file.name.match(/\.(jpe?g|png|webp|heic|heif|avif|gif|svg|tiff?|bmp|jfif)$/i))

    if (!isImage) {
      return new Response(
        JSON.stringify({
          error:
            'Invalid file format. Please upload a valid image file (JPEG, PNG, WEBP, HEIC, HEIF, AVIF, GIF, SVG, TIFF, BMP, JFIF).',
        }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
      )
    }

    // 5. Upload to Cloudinary with Edge HMAC-SHA1 Web Crypto
    const result = await processAndUploadImage(file, file.name, locals)

    return new Response(
      JSON.stringify({
        success: true,
        url: result.url,
        provider: result.provider,
        format: 'webp',
        filename: file.name,
        size: file.size,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    )
  } catch (err: any) {
    console.error('Upload API failure:', err)
    return new Response(
      JSON.stringify({ error: err.message || 'Image processing and upload failed' }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    )
  }
}

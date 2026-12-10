import { defineMiddleware } from 'astro:middleware'
import { initRuntimeEnv } from '@/lib/env'
import {
  ADMIN_SESSION_COOKIE,
  extractCookieFromHeader,
  verifyAdminSessionToken,
} from '@/lib/adminAuth'

function buildRedirectUrl(request: Request, targetPathname: string): URL {
  const url = new URL(request.url)
  url.pathname = targetPathname
  url.search = ''

  const hostHeader =
    request.headers.get('x-forwarded-host') || request.headers.get('host')
  if (hostHeader) {
    url.host = hostHeader.split(',')[0].trim()
  }

  const protoHeader = request.headers.get('x-forwarded-proto')
  if (protoHeader) {
    url.protocol = `${protoHeader.split(',')[0].trim()}:`
  }

  return url
}

function applySecurityHeaders(headers: Headers, request: Request) {
  headers.set('X-Frame-Options', 'DENY')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  headers.set('X-DNS-Prefetch-Control', 'on')

  const isHttps =
    request.headers.get('x-forwarded-proto')?.split(',')[0].trim() === 'https' ||
    request.url.startsWith('https://')
  if (isHttps) {
    headers.set(
      'Strict-Transport-Security',
      'max-age=63072000; includeSubDomains; preload'
    )
  }
}

function finalizeResponse(
  res: Response,
  request: Request,
  isAdminPath: boolean
): Response {
  const headers = new Headers(res.headers)
  applySecurityHeaders(headers, request)
  if (isAdminPath) {
    headers.set('Cache-Control', 'private, no-store, max-age=0')
  }
  const body = [204, 205, 304].includes(res.status) ? null : res.body
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  })
}

/**
 * Astro Edge Middleware for Cloudflare Workers:
 * 1. Injects Cloudflare Workers runtime environment bindings/secrets into runtime bridge.
 * 2. Enforces signed HttpOnly session cookies for all /admin routes.
 * 3. Attaches production HTTP security headers to dynamic SSR & API responses.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const cfEnv = (context.locals as any)?.runtime?.env
  if (cfEnv) {
    initRuntimeEnv(cfEnv)
  }

  const { request, url } = context
  const { pathname, searchParams } = url

  const isLoginRoute =
    pathname === '/admin/login' || pathname.startsWith('/admin/login/')
  const isAdminRoute =
    pathname === '/admin' || pathname.startsWith('/admin/')

  if (isAdminRoute) {
    const cookieValue =
      context.cookies.get(ADMIN_SESSION_COOKIE)?.value ||
      extractCookieFromHeader(request.headers.get('cookie'), ADMIN_SESSION_COOKIE)
    const session = await verifyAdminSessionToken(cookieValue, context.locals)

    if (isLoginRoute) {
      if (session && searchParams.get('logged_out') !== '1') {
        const headers = new Headers({
          Location: buildRedirectUrl(request, '/admin').toString(),
          'Cache-Control': 'private, no-store, max-age=0',
        })
        applySecurityHeaders(headers, request)
        return new Response(null, { status: 302, headers })
      }
      const res = await next()
      return finalizeResponse(res, request, true)
    }

    // Protected /admin routes: require valid HMAC-signed HttpOnly session cookie
    if (!session) {
      const headers = new Headers({
        Location: buildRedirectUrl(request, '/admin/login').toString(),
        'Cache-Control': 'private, no-store, max-age=0',
      })
      applySecurityHeaders(headers, request)
      return new Response(null, { status: 302, headers })
    }

    const res = await next()
    return finalizeResponse(res, request, true)
  }

  const res = await next()
  return finalizeResponse(res, request, false)
})

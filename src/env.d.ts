/// <reference types="astro/client" />
/// <reference path="../.astro/types.d.ts" />

type CloudflareEnv = {
  MONGODB_URI?: string
  CLOUDINARY_CLOUD_NAME?: string
  CLOUDINARY_API_KEY?: string
  CLOUDINARY_API_SECRET?: string
  CLOUDINARY_URL?: string
  ADMIN_PASSCODE?: string
  ADMIN_SECRET_KEY?: string
  ADMIN_SECRET?: string
  AUTH_SECRET?: string
  PUBLIC_SITE_URL?: string
  NODE_VERSION?: string
}

type CloudflareRuntime = import('@astrojs/cloudflare').Runtime<CloudflareEnv>

declare namespace App {
  interface Locals extends CloudflareRuntime {}
}

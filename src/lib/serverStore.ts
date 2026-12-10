import { getMongoDb } from '@/lib/mongodb'
import { defaultStoreData } from '@/data/defaultStoreData'
import { StoreState, Product } from '@/types/store'
import { getEnvVar } from '@/lib/env'
import { reconcileStoreCategories } from '@/lib/categoryUtils'

export function getSiteUrl(origin?: string): string {
  if (origin) {
    return origin.replace(/\/$/, '')
  }
  const publicSiteUrl = getEnvVar('PUBLIC_SITE_URL')
  if (publicSiteUrl) {
    return publicSiteUrl.replace(/\/$/, '')
  }
  if (typeof window !== 'undefined') {
    return window.location.origin
  }
  return ''
}

function sanitizeServerStore(data: StoreState): StoreState {
  if (!data) return data
  const cleaned = { ...data, enquiries: [] }
  if (cleaned.settings) {
    cleaned.settings = { ...cleaned.settings }
    delete (cleaned.settings as any).passcode
  }
  if (cleaned.categories && Array.isArray(cleaned.categories)) {
    cleaned.categories = cleaned.categories.map((c) => ({
      ...c,
      title: typeof c.title === 'string' ? c.title.trim() : c.title,
    }))
  }
  if (cleaned.products && Array.isArray(cleaned.products)) {
    cleaned.products = cleaned.products.map((p) => ({
      ...p,
      category: typeof p.category === 'string' ? p.category.trim() : p.category,
    }))
  }
  return reconcileStoreCategories(cleaned)
}

export async function getStoreDataForServer(source?: any): Promise<StoreState> {
  try {
    const db = await getMongoDb(2000, source)
    if (db) {
      const config = await db.collection('config').findOne({ _id: 'store_config' as any })
      if (config) {
        const { _id: _, ...data } = config
        return sanitizeServerStore(data as unknown as StoreState)
      }
    }
  } catch (err) {
    console.warn('Could not read store from MongoDB, falling back to defaultStoreData:', err)
  }

  return sanitizeServerStore(defaultStoreData)
}

export async function getAllProducts(source?: any): Promise<Product[]> {
  const store = await getStoreDataForServer(source)
  return store.products || []
}

export async function getProductById(id: string, source?: any): Promise<Product | null> {
  const products = await getAllProducts(source)
  const found = products.find((p) => p.id === id)
  if (found) return found

  const fallback = (defaultStoreData.products || []).find((p) => p.id === id)
  return fallback || null
}

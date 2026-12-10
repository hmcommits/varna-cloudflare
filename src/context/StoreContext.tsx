'use client'
import React, { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { StoreState, EnquiryItem } from '@/types/store'
import { defaultStoreData } from '@/data/defaultStoreData'
import { reconcileStoreCategories } from '@/lib/categoryUtils'

const LOCAL_STORAGE_KEY = 'varna_store_data_v4'

const OLD_LOGOS = [
  'varna-emblem.webp',
  '1793867092112-varna_clothing_co__elegant_log.webp',
  'varna-transparent-brandmark.webp',
  'varna-curved-brandmark.webp',
  'varna-curved-brandmark-v2.webp',
]

const DEFAULT_BRAND_LOGO =
  'https://res.cloudinary.com/o6jv6xte/image/upload/v1793872122/varna_store/logo/varna-brandmark-transparent-v3.webp'

function sanitizeStoreLogo(data: StoreState): StoreState {
  if (!data) return data
  let cleaned = { ...data }
  if (cleaned.settings) {
    const restSettings = { ...cleaned.settings }
    delete restSettings.passcode
    cleaned = { ...cleaned, settings: restSettings }
  }
  const currentLogo = cleaned.settings?.logoUrl || ''
  if (!currentLogo || OLD_LOGOS.some((old) => currentLogo.includes(old))) {
    cleaned = {
      ...cleaned,
      settings: {
        ...cleaned.settings,
        logoUrl: DEFAULT_BRAND_LOGO,
      },
    }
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
  cleaned = reconcileStoreCategories(cleaned)
  return cleaned
}

/**
 * Strips private customer enquiries and secrets before persisting public catalog cache in localStorage.
 */
function sanitizeForLocalCache(data: StoreState): StoreState {
  const cleaned = sanitizeStoreLogo(data)
  const settings = cleaned.settings ? { ...cleaned.settings } : cleaned.settings
  if (settings) delete settings.passcode
  return {
    ...cleaned,
    settings,
    enquiries: [],
  }
}

export interface ActiveViewingProduct {
  productId: string
  name: string
  category?: string
  color?: string
  size?: string
  quantity?: number
  price?: number
  originalPrice?: number
  url?: string
  customOptions?: string[]
  customNotes?: string
  isBulkOrder?: boolean
}

interface StoreContextType {
  store: StoreState
  draft: StoreState
  isDirty: boolean
  isSaving: boolean
  isLoading: boolean
  globalPreviewMode: boolean
  setGlobalPreviewMode: (enabled: boolean) => void
  refreshStore: () => Promise<StoreState | null>
  updateDraft: (updater: (prev: StoreState) => StoreState) => void
  saveDraft: (overrideDraft?: StoreState) => Promise<boolean>
  discardDraft: () => void
  logEnquiry: (enquiry: Partial<EnquiryItem>) => Promise<void>
  updateEnquiries: (updater: (prev: EnquiryItem[]) => EnquiryItem[]) => void
  activeStore: StoreState
  catalogFilter: string
  setCatalogFilter: (filter: string) => void
  searchQuery: string
  setSearchQuery: (query: string) => void
  selectCatalogFilter: (filter: string, scrollToSection?: boolean) => void
  activeViewingProduct: ActiveViewingProduct | null
  setActiveViewingProduct: (product: ActiveViewingProduct | null) => void
}

const StoreContext = createContext<StoreContextType | undefined>(undefined)

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [store, setStore] = useState<StoreState>(defaultStoreData)
  const [draft, setDraft] = useState<StoreState>(defaultStoreData)
  const [isDirty, setIsDirty] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [globalPreviewMode, setGlobalPreviewMode] = useState(false)
  const [catalogFilter, setCatalogFilter] = useState('All')
  const [searchQuery, setSearchQuery] = useState('')
  const [activeViewingProduct, setActiveViewingProduct] = useState<ActiveViewingProduct | null>(null)

  const selectCatalogFilter = useCallback((filter: string, scrollToSection = true) => {
    setCatalogFilter(filter)
    if (scrollToSection && typeof window !== 'undefined') {
      const el = document.getElementById('new-arrivals')
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
  }, [])

  const refreshStore = useCallback(async (): Promise<StoreState | null> => {
    try {
      const res = await fetch('/api/admin/store', {
        cache: 'no-store',
        credentials: 'include',
      })
      if (res.ok) {
        const rawRemote: StoreState = await res.json()
        if (rawRemote && Array.isArray(rawRemote.products)) {
          const remoteData = sanitizeStoreLogo(rawRemote)
          setStore(remoteData)
          setDraft(remoteData)
          try {
            if (typeof window !== 'undefined') {
              localStorage.setItem(
                LOCAL_STORAGE_KEY,
                JSON.stringify(sanitizeForLocalCache(remoteData))
              )
            }
          } catch {
            // localStorage may be full or restricted in some browsers
          }
          return remoteData
        }
      }
    } catch (err) {
      console.warn('Could not fetch from server API, using local fallback:', err)
    }
    return null
  }, [])

  // 1. Initial Load: Stale-While-Revalidate (Instant 0ms first-time and returning load speed)
  useEffect(() => {
    // Immediate 0ms synchronous local hydration: use localStorage if available, or defaultStoreData
    let initialSeed = defaultStoreData
    try {
      if (typeof window !== 'undefined') {
        const cached = localStorage.getItem(LOCAL_STORAGE_KEY)
        if (cached) {
          const parsed = JSON.parse(cached)
          if (parsed && Array.isArray(parsed.products) && parsed.products.length > 0) {
            const validProducts = parsed.products.filter(
              (p: any) => p && typeof p === 'object' && p.id && p.name
            )
            if (validProducts.length > 0) {
              initialSeed = { ...parsed, products: validProducts }
            }
          }
        }
      }
    } catch {
      // LocalStorage access restricted or invalid JSON
    }

    // Instantly hydrate storefront so first-time visitors see products in 0ms without waiting
    const cleanInitial = sanitizeForLocalCache(initialSeed)
    setStore(cleanInitial)
    setDraft(cleanInitial)
    setIsLoading(false)

    refreshStore()
  }, [refreshStore])

  // 2. Update Draft (In-memory staging buffer)
  const updateDraft = useCallback((updater: (prev: StoreState) => StoreState) => {
    setDraft((prev) => {
      const next = updater(prev)
      setIsDirty(true)
      return next
    })
  }, [])

  // 3. Save Draft -> Commit to Server API (MongoDB Atlas) & LocalStorage (cookie-authenticated)
  const saveDraft = useCallback(async (overrideDraft?: StoreState): Promise<boolean> => {
    setIsSaving(true)
    try {
      const dataToSave = overrideDraft || draft
      const updatedDraft = sanitizeStoreLogo({
        ...dataToSave,
        lastUpdated: new Date().toISOString(),
      })

      const res = await fetch('/api/admin/store', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(updatedDraft),
      })

      if (res.ok) {
        setStore(updatedDraft)
        setDraft(updatedDraft)
        setIsDirty(false)
        try {
          if (typeof window !== 'undefined') {
            localStorage.setItem(
              LOCAL_STORAGE_KEY,
              JSON.stringify(sanitizeForLocalCache(updatedDraft))
            )
          }
        } catch {
          // localStorage quota exceeded — non-fatal
        }
        setIsSaving(false)
        return true
      } else {
        const errorData = await res.json().catch(() => ({}))
        console.error('Server rejected store save:', errorData)
        if (typeof window !== 'undefined') {
          alert(`Save Failed: ${errorData.error || res.statusText || 'Unable to sync to database'}`)
        }
        setIsSaving(false)
        return false
      }
    } catch (err) {
      console.error('Error saving store to server:', err)
      setIsSaving(false)
      return false
    }
  }, [draft])

  // 4. Discard Draft -> Revert staging to published store
  const discardDraft = useCallback(() => {
    setDraft(store)
    setIsDirty(false)
  }, [store])

  // 5. Customer Enquiry Logging
  const logEnquiry = useCallback(async (enquiryData: Partial<EnquiryItem>) => {
    try {
      const res = await fetch('/api/admin/enquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(enquiryData),
      })

      if (res.ok) {
        const data = await res.json()
        if (data.enquiry) {
          setStore((prev) => ({
            ...prev,
            enquiries: [data.enquiry, ...(prev.enquiries || [])],
          }))
          setDraft((prev) => ({
            ...prev,
            enquiries: [data.enquiry, ...(prev.enquiries || [])],
          }))
        }
      }
    } catch (err) {
      console.warn('Could not log enquiry to API:', err)
    }
  }, [])

  // Dedicated enquiry / order updater that syncs immediately WITHOUT marking draft dirty
  const updateEnquiries = useCallback((updater: (prev: EnquiryItem[]) => EnquiryItem[]) => {
    setStore((prev) => ({
      ...prev,
      enquiries: updater(prev.enquiries || []),
    }))
    setDraft((prev) => ({
      ...prev,
      enquiries: updater(prev.enquiries || []),
    }))
  }, [])

  // Auto-rehydrate cross-page catalog filter or search navigation
  useEffect(() => {
    try {
      if (typeof window !== 'undefined') {
        const savedFilter = sessionStorage.getItem('varna_catalog_filter')
        if (savedFilter) {
          setCatalogFilter(savedFilter)
          sessionStorage.removeItem('varna_catalog_filter')
        }
        const savedQuery = sessionStorage.getItem('varna_search_query')
        if (savedQuery) {
          setSearchQuery(savedQuery)
          sessionStorage.removeItem('varna_search_query')
        }
      }
    } catch {
      // sessionStorage restricted
    }
  }, [])

  // The active store consumed by components:
  // If globalPreviewMode is ON, we show the draft state; otherwise published store state!
  const activeStore = globalPreviewMode ? draft : store

  return (
    <StoreContext.Provider
      value={{
        store,
        draft,
        isDirty,
        isSaving,
        isLoading,
        globalPreviewMode,
        setGlobalPreviewMode,
        refreshStore,
        updateDraft,
        saveDraft,
        discardDraft,
        logEnquiry,
        updateEnquiries,
        activeStore,
        catalogFilter,
        setCatalogFilter,
        searchQuery,
        setSearchQuery,
        selectCatalogFilter,
        activeViewingProduct,
        setActiveViewingProduct,
      }}
    >
      {children}
    </StoreContext.Provider>
  )
}

export function useStore() {
  const context = useContext(StoreContext)
  if (!context) {
    throw new Error('useStore must be used within a StoreProvider')
  }
  return context
}

import { StoreState } from '@/types/store'

/**
 * Universal category matching and normalization utility for Varna Store.
 * Provides resilient, typo-tolerant, and variation-proof category comparison
 * without falsely conflating distinct categories that share generic words.
 */

const STOP_WORDS = new Set(['and', 'the', 'for', 'of', 'with', 'in', 'by'])

function preprocessCategoryText(val?: string | null): string {
  if (!val) return ''
  return val
    .toLowerCase()
    .trim()
    .replace(/['’]/g, '')
    // Collapse compound apparel phrases BEFORE splitting on hyphens/punctuation
    // so "T-Shirts" never degenerates into the standalone word "shirts".
    .replace(/\bt[\s-]*shirts?\b/g, 'tee')
    .replace(/\bsweat[\s-]*shirts?\b/g, 'sweatshirt')
    .replace(/\bco[\s-]*ords?\b/g, 'coord')
    .replace(/\bone[\s-]*pieces?\b/g, 'onepiece')
    .replace(/\bover[\s-]*se?iz(ed|e)?\b/g, 'oversized')
    .replace(/\bover[\s-]*ziz(ed|e)?\b/g, 'oversized')
}

function normalizeToken(token: string): string {
  let w = token.toLowerCase().trim()
  if (!w) return ''

  // Known phonetic/spelling typos and singular/plural variations in apparel categories
  w = w
    .replace(/^overseiz(ed|e)?$/g, 'oversized')
    .replace(/^oversiz(ed|e)?$/g, 'oversized')
    .replace(/^overziz(ed|e)?$/g, 'oversized')
    .replace(/^hodd(ie|ies|y)$/g, 'hoodie')
    .replace(/^hod(ie|ies|y)$/g, 'hoodie')
    .replace(/^hood(ie|ies|y)$/g, 'hoodie')
    .replace(/^swe?atshirts?$/g, 'sweatshirt')
    .replace(/^tshirts?$/g, 'tee')
    .replace(/^tees?$/g, 'tee')
    .replace(/^shirts?$/g, 'shirt')
    .replace(/^jerseys?$/g, 'jersey')
    .replace(/^dresses?$/g, 'dress')
    .replace(/^trousers?$/g, 'trouser')
    .replace(/^jeans?$/g, 'jean')
    .replace(/^blouses?$/g, 'blouse')
    .replace(/^tops?$/g, 'top')
    .replace(/^coords?$/g, 'coord')
    .replace(/^sets?$/g, 'set')

  if (w.endsWith('ies') && w.length > 4) {
    w = w.slice(0, -3) + 'y'
  } else if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) {
    w = w.slice(0, -1)
  }
  return w
}

export function extractNormalizedCategoryTokens(val?: string | null): string[] {
  const pre = preprocessCategoryText(val)
  if (!pre) return []
  return pre
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t))
    .map(normalizeToken)
    .filter(Boolean)
}

export function normalizeCategoryKey(val?: string | null): string {
  return extractNormalizedCategoryTokens(val).join('')
}

/**
 * Checks if two category names refer to the exact same category,
 * handling case, whitespace, punctuation, singular/plural (tee/tees, hoodie/hoodies),
 * word reordering, and common spelling typos (overseized/oversized, hoddies/hoodies),
 * while keeping distinct categories (e.g. "Oversized Tees" vs "Regular Tees"
 * or "Linen & Casual Shirts" vs "T-Shirts & Custom Jerseys") strictly separate.
 */
export function areCategoriesMatching(cat1?: string | null, cat2?: string | null): boolean {
  if (!cat1 || !cat2) return false
  const c1 = cat1.toLowerCase().trim()
  const c2 = cat2.toLowerCase().trim()
  if (!c1 || !c2) return false
  if (c1 === c2) return true

  const key1 = normalizeCategoryKey(c1)
  const key2 = normalizeCategoryKey(c2)
  if (key1 && key2 && key1 === key2) return true

  // Match identical full-token sets even if connector words or word order differ
  const tokens1 = extractNormalizedCategoryTokens(c1)
  const tokens2 = extractNormalizedCategoryTokens(c2)
  if (tokens1.length > 0 && tokens1.length === tokens2.length) {
    const set1 = Array.from(new Set(tokens1)).sort()
    const set2 = Array.from(new Set(tokens2)).sort()
    if (set1.length === set2.length && set1.every((t, i) => t === set2[i])) {
      return true
    }
  }

  return false
}

/**
 * Checks if a product belongs to any of the active categories configured in admin.
 */
export function isProductInActiveCategories(
  productCategory?: string | null,
  activeCategoryTitles: string[] = []
): boolean {
  if (!activeCategoryTitles || activeCategoryTitles.length === 0) return true
  if (!productCategory) return false

  return activeCategoryTitles.some((act) => areCategoriesMatching(productCategory, act))
}

/**
 * Automatically reconciles product categories to the canonical category title
 * ONLY when a category was renamed/typo-fixed or has case/whitespace drift.
 * Never overrides a product whose category already matches an existing store category.
 */
export function reconcileStoreCategories(data: StoreState): StoreState {
  if (!data || !Array.isArray(data.categories) || !Array.isArray(data.products)) {
    return data
  }

  const allCats = data.categories.filter((c) => typeof c.title === 'string' && c.title.trim())
  if (allCats.length === 0) return data

  const activeCats = allCats.filter((c) => c.visible !== false)
  // Search active categories first, then hidden categories so intentionally assigned
  // hidden categories are never overwritten by unrelated active ones.
  const orderedCats = [...activeCats, ...allCats.filter((c) => c.visible === false)]

  const updatedProducts = data.products.map((p) => {
    if (!p.category) return p
    const currentCat = p.category.trim()
    if (!currentCat) return p
    const currentLower = currentCat.toLowerCase()

    // 1. Exact case-insensitive match takes absolute priority (never reassign to another category)
    const exactMatch = orderedCats.find((c) => c.title.trim().toLowerCase() === currentLower)
    if (exactMatch) {
      const canonical = exactMatch.title.trim()
      return canonical !== p.category ? { ...p, category: canonical } : p
    }

    // 2. Full normalized match for spelling typos, plurals, punctuation, or word-order changes
    const normalizedMatch = orderedCats.find((c) => areCategoriesMatching(c.title, currentCat))
    if (normalizedMatch) {
      const canonical = normalizedMatch.title.trim()
      return canonical !== p.category ? { ...p, category: canonical } : p
    }

    // 3. Unambiguous orphaned legacy category fallback (only if product's category matches no
    //    configured category above, e.g., legacy "Shirts" -> "Linen & Casual Shirts")
    const currentTokens = Array.from(new Set(extractNormalizedCategoryTokens(currentCat)))
    if (currentTokens.length > 0 && activeCats.length > 0) {
      const subsetMatches = activeCats.filter((c) => {
        const catTokens = new Set(extractNormalizedCategoryTokens(c.title))
        return currentTokens.every((t) => catTokens.has(t))
      })
      if (subsetMatches.length === 1) {
        const canonical = subsetMatches[0].title.trim()
        return canonical !== p.category ? { ...p, category: canonical } : p
      }
    }

    return currentCat !== p.category ? { ...p, category: currentCat } : p
  })

  return { ...data, products: updatedProducts }
}

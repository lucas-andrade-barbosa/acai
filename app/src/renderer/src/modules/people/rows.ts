/** the most rows one request may ask for */
const MOST = 5000

/** The first `limit` rows, in as many requests as that takes. */
export async function firstRows<T>(limit: number, load: (page: { offset: number; limit: number }) => Promise<{ items: T[]; total: number }>): Promise<{ items: T[]; total: number }> {
  const items: T[] = []
  for (;;) {
    const page = await load({ offset: items.length, limit: Math.min(MOST, limit - items.length) })
    items.push(...page.items)
    if (!page.items.length || items.length >= Math.min(limit, page.total)) return { items, total: page.total }
  }
}

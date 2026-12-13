/**
 * Shared Overpass response validation.
 * A non-2xx response or malformed payload is an error, never a successful empty result.
 */
export async function fetchOsmElements<T>(
  url: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<T[]> {
  const response = await fetcher(url, { signal })
  if (!response.ok) throw new Error(`Overpass HTTP ${response.status}`)

  const payload: unknown = await response.json()
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('elements' in payload) ||
    !Array.isArray((payload as { elements?: unknown }).elements)
  ) {
    throw new Error('Invalid Overpass response: elements must be an array')
  }

  return (payload as { elements: T[] }).elements
}

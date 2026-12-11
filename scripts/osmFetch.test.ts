import assert from 'node:assert/strict'
import { fetchOsmElements } from '../src/lib/osmFetch.ts'

const controller = () => new AbortController()
const mockFetch = (response: Response): typeof fetch =>
  (async () => response) as unknown as typeof fetch

async function rejectsStatus(status: number) {
  await assert.rejects(
    fetchOsmElements('https://overpass.test', controller().signal, mockFetch(new Response('', { status }))),
    new RegExp(`Overpass HTTP ${status}`),
  )
}

await rejectsStatus(429)
await rejectsStatus(500)
await rejectsStatus(503)

const empty = await fetchOsmElements(
  'https://overpass.test',
  controller().signal,
  mockFetch(new Response(JSON.stringify({ elements: [] }), { status: 200 })),
)
assert.deepEqual(empty, [])

const nonEmpty = await fetchOsmElements<{ id: number }>(
  'https://overpass.test',
  controller().signal,
  mockFetch(new Response(JSON.stringify({ elements: [{ id: 7 }] }), { status: 200 })),
)
assert.deepEqual(nonEmpty, [{ id: 7 }])

await assert.rejects(
  fetchOsmElements('https://overpass.test', controller().signal, mockFetch(new Response('not-json', { status: 200 }))),
)
await assert.rejects(
  fetchOsmElements('https://overpass.test', controller().signal, mockFetch(new Response(JSON.stringify({ elements: null }), { status: 200 }))),
)

const abortController = new AbortController()
const abortingFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
  })) as typeof fetch
const abortedRequest = fetchOsmElements('https://overpass.test', abortController.signal, abortingFetch)
abortController.abort()
await assert.rejects(abortedRequest, { name: 'AbortError' })

console.log('osmFetch: HTTP errors, malformed payloads, empty responses and cancellation passed')

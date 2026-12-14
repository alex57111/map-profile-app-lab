const LOG_WORKER_URL = 'https://map-profile-test-logs.avan77333.workers.dev'

export async function onRequest({ request, params }: {
  request: Request
  params: { path?: string | string[] }
}): Promise<Response> {
  const segments = Array.isArray(params.path) ? params.path : params.path ? [params.path] : []
  const endpoint = segments.join('/')

  if (endpoint === 'health' && request.method === 'GET') {
    try {
      const response = await fetch(`${LOG_WORKER_URL}/health`)
      const payload = await response.text()
      return new Response(payload, {
        status: response.status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    } catch {
      return Response.json({ ok: false, error: 'log_transport_unavailable' }, { status: 502 })
    }
  }

  if (request.method !== 'POST' || endpoint !== 'ingest') {
    return Response.json({ error: 'not_found' }, { status: 404 })
  }

  try {
    // The payload is capped at 24 KiB by the Worker. Buffer it before forwarding:
    // this avoids passing a locked/duplex-less incoming Request stream upstream.
    const body = await request.arrayBuffer()
    const headers = new Headers(request.headers)
    headers.set('Origin', new URL(request.url).origin)
    headers.set('X-Request-ID', crypto.randomUUID())
    headers.delete('content-length')
    const upstream = await fetch(`${LOG_WORKER_URL}/ingest`, {
      method: 'POST',
      headers,
      body,
    })
    console.log('test_log_proxy_result', { status: upstream.status, requestId: headers.get('X-Request-ID') })
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    })
  } catch (error) {
    console.error('test_log_proxy_failed', error instanceof Error ? error.message : 'unknown')
    return Response.json({ error: 'log_transport_unavailable' }, { status: 502 })
  }
}

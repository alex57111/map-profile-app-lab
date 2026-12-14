const LOG_WORKER_URL = 'https://map-profile-test-logs.avan77333.workers.dev'

export async function onRequest({ request, params }: {
  request: Request
  params: { path?: string | string[] }
}): Promise<Response> {
  const segments = Array.isArray(params.path) ? params.path : params.path ? [params.path] : []
  const endpoint = segments.join('/')

  if (request.method !== 'POST' || endpoint !== 'ingest') {
    return Response.json({ error: 'not_found' }, { status: 404 })
  }

  try {
    console.log('test_log_proxy_request', { endpoint, method: request.method })
    const upstreamRequest = new Request(`${LOG_WORKER_URL}/ingest`, request)
    upstreamRequest.headers.set('Origin', new URL(request.url).origin)
    return await fetch(upstreamRequest)
  } catch (error) {
    console.error('test_log_proxy_failed', error instanceof Error ? error.message : 'unknown')
    return Response.json({ error: 'log_transport_unavailable' }, { status: 502 })
  }
}

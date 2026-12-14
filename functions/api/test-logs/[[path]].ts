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
    const upstreamRequest = new Request(`${LOG_WORKER_URL}/ingest`, request)
    upstreamRequest.headers.set('Origin', new URL(request.url).origin)
    return await fetch(upstreamRequest)
  } catch {
    return Response.json({ error: 'log_transport_unavailable' }, { status: 502 })
  }
}

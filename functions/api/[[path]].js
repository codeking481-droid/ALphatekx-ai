const API_ORIGIN = 'https://129.213.161.206.sslip.io'

export async function onRequest({ request }) {
  const incomingUrl = new URL(request.url)
  const upstreamUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, API_ORIGIN)

  // WebSocket upgrade (Biz Browser live view + owner controls): pass
  // the upgrade through untouched. Rebuilding the Request dropped the
  // Upgrade/Connection headers, so the API saw a plain HTTP GET on
  // its status route, frames fell back to polling, and every viewer
  // control (approve/reject/apply-edits/takeover) queued forever in
  // the page until the approval timed out (EX-13, 2026-12-24).
  if ((request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
    return fetch(upstreamUrl, {
      method: request.method,
      headers: request.headers,
    })
  }

  const proxyRequest = new Request(upstreamUrl, request)
  const headers = new Headers(proxyRequest.headers)
  headers.delete('host')

  return fetch(new Request(proxyRequest, {
    headers,
    redirect: 'manual',
  }))
}

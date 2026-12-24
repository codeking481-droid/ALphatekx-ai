const API_ORIGIN = 'https://129.213.161.206.sslip.io'

export async function onRequest({ request }) {
  const incomingUrl = new URL(request.url)
  const upstreamUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, API_ORIGIN)

  // WebSocket upgrade (Biz Browser live view + owner controls).
  // Rebuilding the Request dropped the Upgrade/Connection headers, so
  // the API saw a plain HTTP GET on its status route, frames fell
  // back to polling, and every viewer control (approve/reject/
  // apply-edits/takeover) queued forever in the page until the
  // approval timed out (EX-13, 2026-12-24). Returning the upstream
  // fetch response does not establish the socket either, so accept
  // the client socket here and pipe it to an upstream WebSocket.
  // Critical controls ALSO travel over HTTP with ack/retry in the
  // card, so a socket failure can never lose an approval again.
  if ((request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
    const upstream = await fetch(upstreamUrl, {
      headers: {
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        Cookie: request.headers.get('cookie') || '',
        Origin: request.headers.get('origin') || '',
        'User-Agent': request.headers.get('user-agent') || '',
      },
    })
    if (!upstream.webSocket) return upstream
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    server.accept()
    upstream.webSocket.accept()
    server.addEventListener('message', (event) => {
      try { upstream.webSocket.send(event.data) } catch { /* closed */ }
    })
    upstream.webSocket.addEventListener('message', (event) => {
      try { server.send(event.data) } catch { /* closed */ }
    })
    const closeBoth = () => {
      try { server.close() } catch { /* already closed */ }
      try { upstream.webSocket.close() } catch { /* already closed */ }
    }
    server.addEventListener('close', closeBoth)
    server.addEventListener('error', closeBoth)
    upstream.webSocket.addEventListener('close', closeBoth)
    upstream.webSocket.addEventListener('error', closeBoth)
    return new Response(null, { status: 101, webSocket: client })
  }

  const proxyRequest = new Request(upstreamUrl, request)
  const headers = new Headers(proxyRequest.headers)
  headers.delete('host')

  return fetch(new Request(proxyRequest, {
    headers,
    redirect: 'manual',
  }))
}

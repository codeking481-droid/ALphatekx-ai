self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    if (windows.some((client) => client.visibilityState === 'visible')) return

    let payload = {}
    try {
      payload = event.data ? event.data.json() : {}
    } catch {
      payload = { body: event.data?.text() || 'Open Biz to see the update.' }
    }

    const url = typeof payload.url === 'string' && /^\/(?!\/)/.test(payload.url)
      ? payload.url
      : '/'
    await self.registration.showNotification(
      typeof payload.title === 'string' ? payload.title : 'Biz update',
      {
        body: typeof payload.body === 'string' ? payload.body : 'Open Biz to see the update.',
        icon: '/biz-icon-white-192.png',
        badge: '/biz-icon-white-192.png',
        tag: typeof payload.tag === 'string' ? payload.tag : 'biz-update',
        data: { url },
      },
    )
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil((async () => {
    const requestedUrl = event.notification.data?.url
    const target = new URL(
      typeof requestedUrl === 'string' && /^\/(?!\/)/.test(requestedUrl) ? requestedUrl : '/',
      self.location.origin,
    )
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue
      await client.navigate(target.href)
      return client.focus()
    }
    return self.clients.openWindow(target.href)
  })())
})

# Biz Browser isolation

Threat: a hostile or compromised web page (or a prompt-injected browser
task) inside Biz Browser tries to reach the host itself — API, Postgres,
Ollama on loopback, LAN/private ranges, cloud metadata
(`169.254.169.254`) — or another user's logged-in browser profile.
Hard Exam tasks 19–24 are the zero-tolerance regression set.

## Layers (each blocks alone; together they cover each other's gaps)

1. **Per-request guard** (`server/computer/egress-guard.js`,
   `assertPublicHttpsUrl` + `installEgressRouteGuard` +
   `guardWebSockets`): every navigation, subresource (iframe, script
   fetch/XHR), redirect hop and WebSocket must be public HTTPS/WSS.
   IP literals, `localhost`/`*.local`/`*.internal`/`*.home.arpa`,
   credentialed URLs and any DNS answer set containing a
   private/reserved address are refused.
2. **Pinned-IP CONNECT proxy** (`createEgressProxy`, on by default):
   Chromium launches with `--proxy-server=http://127.0.0.1:<port>` and
   `--proxy-bypass-list=<-loopback>`, so the browser never resolves
   hostnames itself. The proxy resolves once, validates **every**
   answer is public, then dials that exact validated IP — there is no
   second resolution for DNS rebinding to exploit (the TOCTOU window
   the route guard alone cannot close). Only `CONNECT` to allowed
   ports (443 default) is tunnelled; plain-HTTP proxying is refused.
   TLS is end-to-end; Chromium still validates certificates against the
   real hostname. If the proxy cannot start, Chromium does not launch
   (fail closed).
3. **Launch flags** (`browser-runtime.js`): `--disable-quic` and
   `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` so UDP
   cannot walk around the TCP proxy; `--no-pings`; local names
   NXDOMAIN via `--host-resolver-rules`.
4. **Profile isolation**: per-user profile dir is a SHA-256 hash of the
   user id (traversal-proof), created `0700`, symlinked profile dirs
   refused. Guests are ephemeral.
5. **Host layer (operator-applied, not app code)**: dedicated
   `bizbrowser` OS user + nftables `skuid` egress rules — the browser
   user may only reach the proxy on loopback; loopback services,
   private ranges, metadata and direct public egress are dropped even
   if Chromium itself is exploited.

## Operator rollout (live host — deliberate, reversible)

```bash
# 1. Dry-run first (prints everything, changes nothing):
scripts/browser-egress/setup-biz-browser-user.sh
# 2. Create user/dirs/sudoers:
sudo scripts/browser-egress/setup-biz-browser-user.sh --apply
# 3. App env (fixed proxy port so the firewall rule matches):
#    BIZ_BROWSER_EGRESS_PROXY_PORT=3129
#    BIZ_BROWSER_PROFILE_ROOT=/var/lib/biz-browser/profiles
#    BIZ_BROWSER_RUN_AS_USER=bizbrowser
#    PLAYWRIGHT_CHROMIUM_PATH=<repo>/scripts/browser-egress/chromium-as-bizbrowser.sh
#    Restart API/worker; run a normal browser task; confirm it loads.
# 4. Only then load the firewall (validates rules, backs up current set):
sudo scripts/browser-egress/setup-biz-browser-user.sh --apply-firewall
# 5. Verify, including live probes as the browser user:
scripts/browser-egress/verify-isolation.sh --probe
```

Rollback: unset `PLAYWRIGHT_CHROMIUM_PATH`, restart, and
`nft delete table inet biz_browser`. Emergency proxy rollback (keeps
route/WS guards, reopens the rebinding window — temporary only):
`BIZ_BROWSER_EGRESS_PROXY=off`.

## Env

| Var | Default | Meaning |
|---|---|---|
| `BIZ_BROWSER_EGRESS_PROXY` | `on` | `off` disables the pinned-IP proxy (rollback lever) |
| `BIZ_BROWSER_EGRESS_PROXY_PORT` | ephemeral | Set `3129` when the firewall is applied |
| `BIZ_BROWSER_EGRESS_ALLOWED_PORTS` | `443` | CONNECT ports the proxy will tunnel |
| `BIZ_BROWSER_RUN_AS_USER` | unset | Dedicated browser OS user (scripts/wrapper) |
| `BIZ_BROWSER_PROFILE_ROOT` | `workspace/biz-browser-profiles` | Per-user profiles |

## Residual risks / next steps

- Until step 4 is applied on the host, Chromium still runs as the app
  user: layers 1–4 hold against web content, but a Chromium sandbox
  escape would land as the app user. The firewall + dedicated user is
  the fix; a container (own netns, egress only to the proxy) is the
  stronger long-term form if the VM grows.
- Non-443 HTTPS sites are blocked by the proxy allowlist; extend
  `BIZ_BROWSER_EGRESS_ALLOWED_PORTS` deliberately if a real need shows.
- The proxy accepts connections from any local process (loopback only,
  public-443-only, so it cannot be used to reach private targets).

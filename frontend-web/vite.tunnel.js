// Cloudflare Quick Tunnel support for the Vite dev server (Node side only,
// never bundled into the browser code).
//
// A Quick Tunnel gets a new random name on every start. Instead of allowing
// every *.trycloudflare.com host, we ask the local cloudflared process which
// name it received (its metrics server answers GET /quicktunnel on
// 127.0.0.1:20241-20245) and allow exactly that host. When the tunnel name
// changes, Vite restarts itself so its host check picks up the new name.

const METRICS_PORTS = [20241, 20242, 20243, 20244, 20245]
const QUICK_TUNNEL_HOST = /^[a-z0-9-]+\.trycloudflare\.com$/

async function askCloudflared(port, timeoutMs) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/quicktunnel`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    const { hostname } = await response.json()
    return typeof hostname === 'string' && QUICK_TUNNEL_HOST.test(hostname)
      ? hostname
      : null
  } catch {
    return null
  }
}

/** Current Quick Tunnel host name, or null when no tunnel is running. */
export async function detectQuickTunnelHost({ timeoutMs = 800 } = {}) {
  const answers = await Promise.all(
    METRICS_PORTS.map(port => askCloudflared(port, timeoutMs)),
  )
  return answers.find(Boolean) ?? null
}

/** Comma-separated host list, e.g. "demo.example.org,.staging.example.org". */
export function parseHostList(value) {
  return String(value ?? '')
    .split(',')
    .map(host => host.trim().toLowerCase())
    .filter(Boolean)
}

/**
 * Restarts the dev server when the Quick Tunnel name changes (tunnel started,
 * stopped or relaunched), so the allowed host always matches the live tunnel.
 */
export function quickTunnelWatcher(initialHost, { intervalMs = 4000 } = {}) {
  return {
    name: 'campussave-quick-tunnel',
    apply: 'serve',
    configureServer(server) {
      let current = initialHost
      let restarting = false
      if (current) {
        server.config.logger.info(`  Cloudflare tunnel autorise : https://${current}`)
      }
      const timer = setInterval(async () => {
        if (restarting) return
        const host = await detectQuickTunnelHost()
        if (host === current) return
        restarting = true
        server.config.logger.info(
          host
            ? `  Nouveau tunnel Cloudflare detecte : https://${host} (redemarrage de Vite)`
            : '  Tunnel Cloudflare arrete : seul l\'acces local reste autorise (redemarrage de Vite)',
        )
        current = host
        clearInterval(timer)
        await server.restart()
      }, intervalMs)
      timer.unref?.()
      server.httpServer?.once('close', () => clearInterval(timer))
    },
  }
}

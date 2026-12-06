import process from 'node:process'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { detectQuickTunnelHost, parseHostList, quickTunnelWatcher } from './vite.tunnel.js'

// Three environments:
// - Local development: http://localhost:5173, /api is proxied to the local backend.
// - Remote demo: a Cloudflare Quick Tunnel to http://127.0.0.1:5173. The tunnel's
//   current host name is detected automatically and is the only extra host allowed.
//   Visitors call /api on the tunnel domain, Vite relays it to the backend, which
//   is never exposed directly.
// - Production: `npm run build`, served by real hosting, with VITE_API_URL set to
//   the HTTPS backend URL (see .env.example). Nothing here applies to the build.
export default defineConfig(async ({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const tunnelHost = command === 'serve' ? await detectQuickTunnelHost() : null

  // Extra fixed hosts (named tunnel, staging): CAMPUSSAVE_ALLOWED_HOSTS in .env.local
  const allowedHosts = [...parseHostList(env.CAMPUSSAVE_ALLOWED_HOSTS), tunnelHost].filter(Boolean)
  const proxy = {
    '/api': {
      target: env.CAMPUSSAVE_BACKEND_URL || 'http://127.0.0.1:5000',
      changeOrigin: true,
    },
  }

  return {
    plugins: [react(), quickTunnelWatcher(tunnelHost)],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      allowedHosts,
      proxy,
    },
    preview: {
      host: '127.0.0.1',
      allowedHosts,
      proxy,
    },
  }
})

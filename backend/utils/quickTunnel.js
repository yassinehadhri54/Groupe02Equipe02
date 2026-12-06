
// Current Cloudflare Quick Tunnel host name, asked to the local cloudflared
// process (metrics server, GET /quicktunnel on 127.0.0.1:20241-20245).
// Used to accept the tunnel as a payment return address during a demo.
// Returns null when no tunnel runs. Cached a few seconds.

const METRICS_PORTS = [20241, 20242, 20243, 20244, 20245];
const QUICK_TUNNEL_HOST = /^[a-z0-9-]+\.trycloudflare\.com$/;
const CACHE_MS = 10000;

let cached = { host: null, at: 0 };

const askCloudflared = async (port) => {
    try {
        const response = await fetch(`http://127.0.0.1:${port}/quicktunnel`, {
            signal: AbortSignal.timeout(700)
        });
        if (!response.ok) return null;
        const { hostname } = await response.json();
        return typeof hostname === "string" && QUICK_TUNNEL_HOST.test(hostname)
            ? hostname
            : null;
    } catch {
        return null;
    }
};

const currentQuickTunnelHost = async () => {
    if (Date.now() - cached.at < CACHE_MS) return cached.host;

    const answers = await Promise.all(METRICS_PORTS.map(askCloudflared));
    cached = { host: answers.find(Boolean) ?? null, at: Date.now() };

    return cached.host;
};

module.exports = { currentQuickTunnelHost };

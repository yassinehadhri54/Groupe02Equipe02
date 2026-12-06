
// Small in-memory rate limiter for public endpoints (login, register).
// It protects against password guessing and mass account creation, which
// matters as soon as the API is reachable from Internet (demo through a
// Cloudflare tunnel). One process only: enough for this backend.

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

// Client address. Behind the local Vite proxy / cloudflared every request
// comes from the loopback interface, so the visitor address is taken from
// Cloudflare's CF-Connecting-IP header. That header is only trusted when the
// request really comes from this machine; a remote client cannot spoof it.
const clientKey = (req) => {
    const remote = req.socket?.remoteAddress || "unknown";
    const forwarded = req.headers["cf-connecting-ip"];

    if (LOOPBACK.has(remote) && typeof forwarded === "string" && forwarded.trim()) {
        return forwarded.trim();
    }

    return remote;
};

const rateLimit = ({ windowMs, max, message, now = () => Date.now() }) => {
    const hits = new Map();

    return (req, res, next) => {
        const time = now();
        const key = clientKey(req);
        let entry = hits.get(key);

        if (!entry || entry.resetAt <= time) {
            entry = { count: 0, resetAt: time + windowMs };
            hits.set(key, entry);
        }

        entry.count += 1;

        // Forget expired entries from time to time (bounded memory).
        if (hits.size > 5000) {
            for (const [storedKey, stored] of hits) {
                if (stored.resetAt <= time) hits.delete(storedKey);
            }
        }

        if (entry.count > max) {
            res.setHeader("Retry-After", Math.ceil((entry.resetAt - time) / 1000));
            return res.status(429).json({
                success: false,
                message
            });
        }

        return next();
    };
};

module.exports = { rateLimit, clientKey };

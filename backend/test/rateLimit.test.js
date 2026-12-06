const test = require("node:test");
const assert = require("node:assert/strict");
const { rateLimit, clientKey } = require("../middlewares/rateLimitMiddleware");

const request = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });

const response = () => ({
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

const run = (middleware, req) => {
    const res = response();
    let passed = false;
    middleware(req, res, () => { passed = true; });
    return { res, passed };
};

test("blocks a visitor after the limit and lets them back after the window", () => {
    let clock = 0;
    const limit = rateLimit({ windowMs: 1000, max: 2, message: "Trop", now: () => clock });
    const req = request("203.0.113.5");

    assert.equal(run(limit, req).passed, true);
    assert.equal(run(limit, req).passed, true);

    const blocked = run(limit, req);
    assert.equal(blocked.passed, false);
    assert.equal(blocked.res.statusCode, 429);
    assert.deepEqual(blocked.res.body, { success: false, message: "Trop" });
    assert.equal(blocked.res.headers["Retry-After"], 1);

    clock = 1000;
    assert.equal(run(limit, req).passed, true);
});

test("counts tunnel visitors separately using CF-Connecting-IP from the local proxy", () => {
    const limit = rateLimit({ windowMs: 1000, max: 1, message: "Trop", now: () => 0 });

    assert.equal(run(limit, request("127.0.0.1", { "cf-connecting-ip": "198.51.100.1" })).passed, true);
    assert.equal(run(limit, request("127.0.0.1", { "cf-connecting-ip": "198.51.100.2" })).passed, true);
    assert.equal(run(limit, request("127.0.0.1", { "cf-connecting-ip": "198.51.100.1" })).passed, false);
});

test("ignores CF-Connecting-IP sent directly by a remote client", () => {
    assert.equal(clientKey(request("192.0.2.9", { "cf-connecting-ip": "1.2.3.4" })), "192.0.2.9");
    assert.equal(clientKey(request("::1", { "cf-connecting-ip": "1.2.3.4" })), "1.2.3.4");
});

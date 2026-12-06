const assert = require("node:assert/strict");
const Module = require("node:module");
const test = require("node:test");

// Fake Firebase Identity Toolkit (axios) : no network, no real e-mail.
const calls = [];
let reply = () => ({ data: {} });

const load = Module._load;
let controller;
try {
    Module._load = function (name, parent, isMain) {
        if (name === "axios") {
            return {
                post: async (url, body) => {
                    const method = url.match(/accounts:(\w+)/)[1];
                    calls.push({ method, body });
                    return reply(method, body);
                }
            };
        }
        if (name === "../config/firebase") return { auth: {}, db: {} };
        if (name === "firebase-admin/firestore") return { FieldValue: {} };
        if (name === "./notificationService") return { removeToken: async () => {}, notifyAdminsOfNewUser: async () => {} };
        return load.call(this, name, parent, isMain);
    };
    process.env.FIREBASE_WEB_API_KEY = "test-key";
    controller = require("../controllers/authController");
} finally {
    Module._load = load;
}

const firebaseError = (message, status = 400) =>
    Object.assign(new Error(message), { response: { status, data: { error: { message } } } });

function call(handler, body, user = { uid: "u1", email: "etu@essect.tn" }) {
    return new Promise((resolve) => {
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(payload) { resolve({ status: this.statusCode, body: payload }); }
        };
        handler({ body, user }, res);
    });
}

const silence = (t) => t.mock.method(console, "error", () => {});

test.beforeEach(() => { calls.length = 0; reply = () => ({ data: {} }); });

test("change-password: reauthenticates, updates and returns new tokens", async () => {
    reply = (method) => method === "signInWithPassword"
        ? { data: { localId: "u1", idToken: "fresh" } }
        : { data: { idToken: "new-id", refreshToken: "new-refresh", expiresIn: "3600" } };

    const result = await call(controller.changePassword, { currentPassword: "ancienMot1", newPassword: "nouveauMot1" });

    assert.equal(result.status, 200);
    assert.equal(result.body.tokens.idToken, "new-id");
    assert.deepEqual(calls.map((c) => c.method), ["signInWithPassword", "update"]);
    assert.equal(calls[0].body.email, "etu@essect.tn");
    assert.equal(calls[1].body.idToken, "fresh");
    assert.equal(calls[1].body.password, "nouveauMot1");
});

test("change-password: validation happens before any Firebase call", async () => {
    for (const body of [{}, { currentPassword: "abcdefgh" }, { currentPassword: "abcdefgh", newPassword: "court" },
        { currentPassword: "memeMot12", newPassword: "memeMot12" }]) {
        const result = await call(controller.changePassword, body);
        assert.equal(result.status, 400);
    }
    assert.equal(calls.length, 0);
});

test("change-password: wrong current password is a 400 (not 401) and nothing is updated", async (t) => {
    silence(t);
    reply = () => { throw firebaseError("INVALID_LOGIN_CREDENTIALS"); };
    const result = await call(controller.changePassword, { currentPassword: "fauxMot12", newPassword: "nouveauMot1" });
    assert.equal(result.status, 400);
    assert.equal(result.body.message, "Current password is incorrect.");
    assert.deepEqual(calls.map((c) => c.method), ["signInWithPassword"]);
});

test("change-password: weak password, network failure and expired credentials", async (t) => {
    const log = silence(t);
    reply = (method) => {
        if (method === "signInWithPassword") return { data: { localId: "u1", idToken: "fresh" } };
        throw firebaseError("WEAK_PASSWORD : Password should be at least 6 characters");
    };
    let result = await call(controller.changePassword, { currentPassword: "ancienMot1", newPassword: "nouveauMot1" });
    assert.equal(result.status, 400);
    assert.equal(result.body.message, "Password is too weak.");

    reply = () => { throw new Error("ECONNRESET"); };
    result = await call(controller.changePassword, { currentPassword: "ancienMot1", newPassword: "nouveauMot1" });
    assert.equal(result.status, 503);

    reply = (method) => {
        if (method === "signInWithPassword") return { data: { localId: "u1", idToken: "fresh" } };
        throw firebaseError("CREDENTIAL_TOO_OLD_LOGIN_AGAIN");
    };
    result = await call(controller.changePassword, { currentPassword: "ancienMot1", newPassword: "nouveauMot1" });
    assert.equal(result.status, 401);

    // Logs never contain a password.
    const logged = JSON.stringify(log.mock.calls.map((c) => c.arguments));
    assert.ok(!logged.includes("ancienMot1") && !logged.includes("nouveauMot1"));
});

test("forgot-password: official reset e-mail and a generic answer", async (t) => {
    silence(t);
    const result = await call(controller.forgotPassword, { email: " etu@essect.tn " }, undefined);
    assert.equal(result.status, 200);
    assert.deepEqual(calls[0], { method: "sendOobCode", body: { requestType: "PASSWORD_RESET", email: "etu@essect.tn" } });

    reply = () => { throw firebaseError("EMAIL_NOT_FOUND"); };
    const unknown = await call(controller.forgotPassword, { email: "inconnu@essect.tn" }, undefined);
    assert.deepEqual(unknown, result, "same answer whether the account exists or not");
});

test("forgot-password: invalid e-mail refused, Firebase outage reported", async (t) => {
    silence(t);
    const invalid = await call(controller.forgotPassword, { email: "pas-un-email" }, undefined);
    assert.equal(invalid.status, 400);
    assert.equal(calls.length, 0);

    reply = () => { throw new Error("ETIMEDOUT"); };
    const outage = await call(controller.forgotPassword, { email: "etu@essect.tn" }, undefined);
    assert.equal(outage.status, 503);
});

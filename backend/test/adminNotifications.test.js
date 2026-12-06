const assert = require("node:assert/strict");
const Module = require("node:module");
const test = require("node:test");

// Minimal in-memory Firestore: users + notifications.
const data = new Map();
let pushes = 0;

function reference(path) {
    return {
        path,
        id: path.split("/").at(-1),
        async get() {
            const document = data.get(path);
            return { id: this.id, exists: document !== undefined, data: () => document };
        },
        async create(fields) {
            if (data.has(path)) {
                const error = new Error("ALREADY_EXISTS");
                error.code = 6;
                throw error;
            }
            data.set(path, fields);
        },
        async update(fields) {
            data.set(path, { ...data.get(path), ...fields });
        }
    };
}

function collection(path, filters = []) {
    return {
        doc: (id) => reference(`${path}/${id}`),
        where: (field, operator, value) => collection(path, [...filters, [field, value]]),
        async add(fields) {
            data.set(`${path}/auto-${data.size}`, fields);
        },
        async get() {
            const docs = [...data.keys()]
                .filter((key) => key.startsWith(`${path}/`))
                .filter((key) => filters.every(([field, value]) => data.get(key)[field] === value))
                .map((key) => ({ id: key.split("/").at(-1), data: () => data.get(key) }));
            return { docs, empty: docs.length === 0 };
        }
    };
}

const load = Module._load;
let notificationService;
try {
    Module._load = function (name, parent, isMain) {
        if (name === "../config/firebase") return { firebaseApp: {}, db: { collection } };
        if (name === "firebase-admin/firestore") return { FieldValue: { serverTimestamp: () => "now" } };
        if (name === "firebase-admin/messaging") {
            return {
                getMessaging: () => ({
                    async sendEachForMulticast({ tokens }) {
                        pushes += tokens.length;
                        return { successCount: tokens.length, failureCount: 0, responses: tokens.map(() => ({ success: true })) };
                    }
                })
            };
        }
        return load.call(this, name, parent, isMain);
    };
    delete require.cache[require.resolve("../services/notificationService")];
    notificationService = require("../services/notificationService");
} finally {
    Module._load = load;
}

const newUser = { uid: "student-1", fullName: "Amira", email: "private@example.test", role: "student", status: "active" };

test.beforeEach(() => {
    data.clear();
    pushes = 0;
    data.set("users/admin-1", { role: "admin", status: "active", fcmTokens: ["token-admin-1-xxxxxxxxxxxxxxxx"] });
    data.set("users/admin-2", { role: "admin", status: "suspended" });
    data.set("users/merchant-1", { role: "merchant", status: "active" });
    data.set("users/student-1", { role: "student", status: "active" });
});

test("notifies only active administrators, without the e-mail address", async () => {
    const result = await notificationService.notifyAdminsOfNewUser(newUser);

    assert.deepEqual(result, { admins: 1, stored: 1 });
    const stored = data.get("notifications/newUser_admin-1_student-1");
    assert.equal(stored.userId, "admin-1");
    assert.equal(stored.type, "new_user");
    assert.equal(stored.title, "Nouveau compte créé");
    assert.equal(stored.read, false);
    assert.deepEqual(stored.data, { userId: "student-1", fullName: "Amira", role: "student", status: "active" });
    assert.equal(JSON.stringify(stored).includes("private@example.test"), false);
    assert.equal([...data.keys()].filter((key) => key.startsWith("notifications/")).length, 1);
    assert.equal(pushes, 1);
});

test("never creates a duplicate notification for the same account", async () => {
    await notificationService.notifyAdminsOfNewUser(newUser);
    const second = await notificationService.notifyAdminsOfNewUser(newUser);

    assert.deepEqual(second, { admins: 1, stored: 0 });
    assert.equal([...data.keys()].filter((key) => key.startsWith("notifications/")).length, 1);
    assert.equal(pushes, 1);
});

test("does nothing without a created account and never throws", async () => {
    assert.deepEqual(await notificationService.notifyAdminsOfNewUser(null), { admins: 0, stored: 0 });
    assert.equal([...data.keys()].filter((key) => key.startsWith("notifications/")).length, 0);
});

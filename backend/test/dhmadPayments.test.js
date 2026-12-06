const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

const backendRoot = path.resolve(__dirname, "..");
const servicePath = path.join(backendRoot, "services", "paymentService.js");

const state = {
    collections: new Map(),
    nextId: 0,
    currentCharge: null,
    createError: null,
    getCalls: [],
    postCalls: [],
    axiosOptions: null,
    notifications: [],
    receipts: [],
    receiptError: null
};

const collectionData = (name) => {
    if (!state.collections.has(name)) {
        state.collections.set(name, new Map());
    }
    return state.collections.get(name);
};

const makeSnapshot = (ref) => {
    const data = collectionData(ref.collectionName).get(ref.id);
    return {
        id: ref.id,
        ref,
        exists: data !== undefined,
        data: () => data === undefined ? undefined : { ...data }
    };
};

class DocumentReference {
    constructor(collectionName, id) {
        this.collectionName = collectionName;
        this.id = id;
        this.path = `${collectionName}/${id}`;
    }

    async get() {
        return makeSnapshot(this);
    }

    async update(fields) {
        const current = collectionData(this.collectionName).get(this.id);
        if (!current) throw new Error("Document does not exist.");
        Object.assign(current, fields);
    }

    async set(fields, options = {}) {
        const documents = collectionData(this.collectionName);
        documents.set(
            this.id,
            options.merge
                ? { ...(documents.get(this.id) || {}), ...fields }
                : { ...fields }
        );
    }

    collection(name) {
        return new Query(`${this.collectionName}/${this.id}/${name}`);
    }
}

class Query {
    constructor(collectionName, filters = [], maximum = Infinity) {
        this.collectionName = collectionName;
        this.filters = filters;
        this.maximum = maximum;
    }

    doc(id) {
        return new DocumentReference(
            this.collectionName,
            id || `test-${++state.nextId}`
        );
    }

    where(field, operator, value) {
        return new Query(
            this.collectionName,
            [...this.filters, [field, operator, value]],
            this.maximum
        );
    }

    limit(maximum) {
        return new Query(this.collectionName, this.filters, maximum);
    }

    async get() {
        const documents = collectionData(this.collectionName);
        const docs = [...documents.entries()]
            .filter(([, data]) => this.filters.every(([field, operator, value]) =>
                operator === "==" && data[field] === value
            ))
            .slice(0, this.maximum)
            .map(([id]) => makeSnapshot(new DocumentReference(this.collectionName, id)));

        return { docs, empty: docs.length === 0 };
    }
}

const db = {
    collection: (name) => new Query(name),
    async runTransaction(callback) {
        const writes = [];
        const transaction = {
            async get(reference) {
                return reference.get();
            },
            update(reference, fields) {
                writes.push(() => reference.update(fields));
            },
            set(reference, fields, options) {
                writes.push(() => {
                    if (options?.merge) {
                        const current = collectionData(reference.collectionName)
                            .get(reference.id) || {};
                        collectionData(reference.collectionName).set(
                            reference.id,
                            { ...current, ...fields }
                        );
                    } else {
                        return reference.set(fields);
                    }
                });
            }
        };
        const result = await callback(transaction);
        for (const write of writes) await write();
        return result;
    }
};

const fakeConfig = {
    mode: "sandbox",
    baseURL: "https://sandbox.dhmad.tn/api/v1",
    apiKey: "sandbox-test-key",
    webhookSecret: "webhook-test-secret",
    redirectUrl: "http://localhost:5000/payment-return"
};

const originalLoad = Module._load;
Module._load = function (requestName, parent, isMain) {
    if (parent?.filename === servicePath) {
        if (requestName === "axios") {
            return {
                create(options) {
                    state.axiosOptions = options;
                    return {
                        async post(endpoint, body) {
                            state.postCalls.push({ endpoint, body });
                            if (state.createError) {
                                const error = state.createError;
                                if (state.createErrorOnce) state.createError = null;
                                throw error;
                            }
                            const charge = {
                                id: "dhmad-charge-1",
                                status: "pending",
                                url: "https://sandbox.dhmad.tn/checkout/test",
                                expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
                                currency: "TND",
                                amount: body.amount,
                                merchantReference: body.merchantReference
                            };
                            state.currentCharge = charge;
                            return { data: { charge } };
                        },
                        async get(endpoint) {
                            state.getCalls.push(endpoint);
                            return { data: { charge: { ...state.currentCharge } } };
                        }
                    };
                }
            };
        }
        if (requestName === "../config/firebase") return { db };
        if (requestName === "firebase-admin/firestore") {
            return {
                FieldValue: { serverTimestamp: () => "SERVER_TIMESTAMP" },
                Timestamp: {
                    fromMillis(milliseconds) {
                        return {
                            toMillis: () => milliseconds,
                            toDate: () => new Date(milliseconds)
                        };
                    }
                }
            };
        }
        if (requestName === "../config/dhmad") return fakeConfig;
        if (requestName === "./notificationService") {
            return {
                async notifyUser(uid, notification) {
                    state.notifications.push({ uid, notification });
                },
                async notifyShopOwner(shopId, notification) {
                    state.notifications.push({ shopId, notification });
                }
            };
        }
        if (requestName === "./emailService") {
            return {
                async sendPaymentReceipt(receipt) {
                    state.receipts.push(receipt);
                    if (state.receiptError) throw state.receiptError;
                }
            };
        }
        if (requestName === "./reservationService") {
            return {
                async cancelRefundedReservation(
                    transaction,
                    reservationReference,
                    reservationSnapshot
                ) {
                    const reservation = reservationSnapshot.data();
                    if (
                        reservation.status === "completed" ||
                        ["cancelled", "rejected"].includes(reservation.status)
                    ) {
                        return false;
                    }

                    const offerReference = db
                        .collection("offers")
                        .doc(reservation.offerId);
                    const offerSnapshot = await transaction.get(offerReference);
                    if (offerSnapshot.exists) {
                        transaction.update(offerReference, {
                            availableQuantity:
                                Number(offerSnapshot.data().availableQuantity) +
                                Number(reservation.quantity)
                        });
                    }
                    transaction.update(reservationReference, {
                        status: "cancelled",
                        paymentStatus: "refunded"
                    });
                    return true;
                }
            };
        }
    }
    return originalLoad.call(this, requestName, parent, isMain);
};
const paymentService = require(servicePath);
Module._load = originalLoad;

const reset = () => {
    state.collections.clear();
    state.nextId = 0;
    state.currentCharge = null;
    state.createError = null;
    state.createErrorOnce = false;
    state.getCalls = [];
    state.postCalls = [];
    state.axiosOptions = null;
    state.notifications = [];
    state.receipts = [];
    state.receiptError = null;
};

const seedReservation = () => {
    collectionData("reservations").set("reservation-1", {
        reservationId: "reservation-1",
        studentId: "student-1",
        offerId: "offer-1",
        shopId: "shop-1",
        offerName: "Repas test",
        quantity: 2,
        totalPrice: 12.5,
        status: "pending",
        paymentStatus: "unpaid"
    });
    collectionData("offers").set("offer-1", { availableQuantity: 3 });
    collectionData("users").set("student-1", {
        email: "student@example.test",
        role: "student"
    });
};

const createSandboxPayment = async () => {
    seedReservation();
    return paymentService.createPayment("student-1", "reservation-1");
};

const makeWebhook = (merchantReference, eventId = "event-1") => {
    const payload = {
        id: eventId,
        type: "charge.status.updated",
        timestamp: new Date().toISOString(),
        data: {
            charge: {
                id: "dhmad-charge-1",
                merchantReference,
                status: "completed",
                amount: 12.5,
                currency: "TND"
            }
        }
    };
    const serialized = JSON.stringify(payload);
    return {
        payload,
        rawBody: Buffer.from(serialized),
        headers: {
            "x-webhook-signature": crypto
                .createHmac("sha256", fakeConfig.webhookSecret)
                .update(serialized)
                .digest("hex"),
            "x-webhook-id": eventId,
            "x-webhook-event": "charge.status.updated",
            "x-webhook-timestamp": new Date().toISOString()
        }
    };
};

const makeRefundWebhook = ({
    merchantReference,
    eventId = "refund-event-1",
    eventType = "charge.refunded",
    refundId = "dhmad-refund-1",
    refundAmount = 2,
    refundStatus = "pending",
    isFull = false,
    amountRefunded = refundAmount,
    amountRefundable = 12.5 - amountRefunded,
    chargeRefundStatus = amountRefunded >= 12.5 ? "full" : "partial"
}) => {
    const payload = {
        id: eventId,
        type: eventType,
        timestamp: new Date().toISOString(),
        data: {
            charge: {
                id: "dhmad-charge-1",
                merchantReference,
                status: "completed",
                amount: 12.5,
                currency: "TND",
                amountRefunded,
                amountRefundable,
                refundStatus: chargeRefundStatus
            },
            refund: {
                id: refundId,
                amount: refundAmount,
                currency: "TND",
                status: refundStatus,
                isFull,
                merchantRefundReference: "campussave-refund-1",
                reason: "requested_by_customer",
                destinations: []
            }
        }
    };
    const serialized = JSON.stringify(payload);
    return {
        payload,
        rawBody: Buffer.from(serialized),
        headers: {
            "x-webhook-signature": crypto
                .createHmac("sha256", fakeConfig.webhookSecret)
                .update(serialized)
                .digest("hex"),
            "x-webhook-id": eventId,
            "x-webhook-event": eventType,
            "x-webhook-timestamp": new Date().toISOString()
        }
    };
};

const flushAsyncEffects = () =>
    new Promise((resolve) => setTimeout(resolve, 10));

test("creates a DHMAD Sandbox checkout and confirms only a verified completed charge", async () => {
    reset();
    const payment = await createSandboxPayment();

    assert.equal(payment.status, "pending");
    assert.equal(payment.provider, "dhmad");
    assert.equal(payment.amount, 12.5);
    assert.equal(state.postCalls[0].endpoint, "/charges");
    assert.equal(state.postCalls[0].body.amount, 12.5);
    assert.equal(state.postCalls[0].body.currency, "TND");
    assert.equal(state.axiosOptions.baseURL, fakeConfig.baseURL);
    assert.equal(
        collectionData("reservations").get("reservation-1").paymentStatus,
        "pending"
    );

    state.currentCharge.status = "completed";
    const verified = await paymentService.verifyDhmadPayment(
        "student-1",
        payment.paymentId
    );
    await flushAsyncEffects();

    assert.equal(verified.status, "paid");
    const reservation = collectionData("reservations").get("reservation-1");
    assert.equal(reservation.paymentStatus, "paid");
    assert.equal(reservation.status, "confirmed");
    assert.equal(collectionData("payments").get(payment.paymentId).status, "paid");
    assert.equal(state.notifications.length, 2);
    assert.equal(state.receipts.length, 1);
    assert.equal(state.receipts[0].to, "student@example.test");

    await paymentService.verifyDhmadPayment("student-1", payment.paymentId);
    await flushAsyncEffects();
    assert.equal(state.notifications.length, 2);
    assert.equal(state.receipts.length, 1);
});

test("does not confirm or send side effects while DHMAD still reports pending", async () => {
    reset();
    const payment = await createSandboxPayment();

    const result = await paymentService.verifyDhmadPayment(
        "student-1",
        payment.paymentId
    );
    await flushAsyncEffects();

    assert.equal(result.status, "pending");
    assert.equal(collectionData("payments").get(payment.paymentId).status, "pending");
    assert.equal(
        collectionData("reservations").get("reservation-1").paymentStatus,
        "pending"
    );
    assert.equal(state.notifications.length, 0);
    assert.equal(state.receipts.length, 0);
});

test("reuses the merchant reference when retrying an expired checkout", async () => {
    reset();
    const payment = await createSandboxPayment();
    const merchantReference = payment.merchantReference;
    state.currentCharge.expiresAt = new Date(Date.now() - 1000).toISOString();

    const retry = await paymentService.createPayment("student-1", "reservation-1");

    assert.equal(retry.paymentId, payment.paymentId);
    assert.equal(retry.merchantReference, merchantReference);
    assert.equal(state.postCalls.length, 2);
    assert.equal(state.postCalls[1].body.merchantReference, merchantReference);
    assert.equal(collectionData("payments").get(payment.paymentId).status, "pending");
    assert.equal(
        collectionData("reservations").get("reservation-1").paymentStatus,
        "pending"
    );
});

test("marks a failed charge creation without blocking later reservation actions", async () => {
    reset();
    seedReservation();
    state.createError = new Error("Sandbox unavailable");
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
        await assert.rejects(
            paymentService.createPayment("student-1", "reservation-1"),
            /Sandbox unavailable/
        );
    } finally {
        console.error = originalConsoleError;
    }

    const payment = [...collectionData("payments").values()][0];
    assert.equal(payment.status, "failed");
    assert.equal(
        collectionData("reservations").get("reservation-1").paymentStatus,
        "failed"
    );
    assert.equal(state.notifications.length, 0);
    assert.equal(state.receipts.length, 0);
});

test("a verified payment confirms the reservation once, notifies the right student once and blocks a new payment", async () => {
    reset();
    const payment = await createSandboxPayment();
    state.currentCharge.status = "completed";

    await paymentService.verifyDhmadPayment("student-1", payment.paymentId);
    await paymentService.verifyDhmadPayment("student-1", payment.paymentId);
    await flushAsyncEffects();

    const studentNotices = state.notifications.filter(entry => entry.uid === "student-1");
    assert.equal(studentNotices.length, 1);
    assert.deepEqual(
        {
            id: studentNotices[0].notification.id,
            title: studentNotices[0].notification.title,
            body: studentNotices[0].notification.body
        },
        {
            id: `payment_confirmed_${payment.paymentId}`,
            title: "Paiement confirmé",
            body: "Votre paiement a été effectué avec succès. Votre réservation est confirmée."
        }
    );
    const merchantNotice = state.notifications.find(entry => entry.shopId === "shop-1");
    assert.equal(merchantNotice.notification.id, `reservation_paid_${payment.paymentId}`);

    const reservation = collectionData("reservations").get("reservation-1");
    assert.equal(reservation.status, "confirmed");
    assert.equal(reservation.ecoPointsEarned, undefined);

    await assert.rejects(
        paymentService.createPayment("student-1", "reservation-1"),
        /not eligible for payment/
    );
});

test("uses the student's site as return address only when it is allowed", async () => {
    reset();
    seedReservation();
    await paymentService.createPayment("student-1", "reservation-1", {
        returnUrl: "http://127.0.0.1:5173/#bookings?steal=1"
    });
    assert.equal(state.postCalls.at(-1).body.redirectUrl, "http://127.0.0.1:5173/");

    for (const returnUrl of ["https://evil.example/", "javascript:alert(1)", "http://user:pw@localhost:5173/", 42]) {
        reset();
        seedReservation();
        await paymentService.createPayment("student-1", "reservation-1", { returnUrl });
        assert.equal(state.postCalls.at(-1).body.redirectUrl, fakeConfig.redirectUrl, String(returnUrl));
    }
});

test("falls back to the configured return address when DHMAD refuses the student's one", async () => {
    reset();
    seedReservation();
    state.createError = Object.assign(new Error("Request failed with status code 400"), {
        response: { status: 400, data: { code: "REDIRECT_URL_NOT_ALLOWED" } }
    });
    state.createErrorOnce = true;
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
        const payment = await paymentService.createPayment("student-1", "reservation-1", {
            returnUrl: "http://localhost:5173/"
        });
        assert.equal(payment.status, "pending");
    } finally {
        console.error = originalConsoleError;
    }

    assert.deepEqual(
        state.postCalls.map(call => call.body.redirectUrl),
        ["http://localhost:5173/", fakeConfig.redirectUrl]
    );
});

test("explains a DHMAD redirect URL setup error with a 503", async () => {
    reset();
    seedReservation();
    state.createError = Object.assign(new Error("Request failed with status code 400"), {
        response: { status: 400, data: { code: "NO_REDIRECT_URLS_CONFIGURED", message: "No allowed redirect URLs configured." } }
    });
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
        await assert.rejects(
            paymentService.createPayment("student-1", "reservation-1"),
            (error) => error.status === 503 && /URL de retour/.test(error.message)
        );
    } finally {
        console.error = originalConsoleError;
    }

    const payment = [...collectionData("payments").values()][0];
    assert.equal(payment.status, "failed");
});

test("rejects webhook signatures that do not match before calling DHMAD", async () => {
    reset();
    const payment = await createSandboxPayment();
    const webhook = makeWebhook(payment.merchantReference);
    webhook.headers["x-webhook-signature"] = "0".repeat(64);

    await assert.rejects(
        paymentService.handleDhmadWebhook(webhook),
        (error) =>
            error.message === "Invalid DHMAD webhook signature." &&
            error.status === 401
    );

    assert.equal(state.getCalls.length, 0);
    assert.equal(collectionData("payments").get(payment.paymentId).status, "pending");
});

test("deduplicates webhook delivery and sends FCM and receipt once", async () => {
    reset();
    const payment = await createSandboxPayment();
    state.currentCharge.status = "completed";
    const webhook = makeWebhook(payment.merchantReference);

    const first = await paymentService.handleDhmadWebhook(webhook);
    const duplicate = await paymentService.handleDhmadWebhook(webhook);
    await flushAsyncEffects();

    assert.equal(first.status, "paid");
    assert.equal(duplicate.status, "duplicate");
    assert.equal(state.getCalls.length, 1);
    assert.equal(state.notifications.length, 2);
    assert.equal(state.receipts.length, 1);
    assert.ok(collectionData("paymentWebhookEvents").has("event-1"));
});

test("records a pending partial refund without changing reservation or QR", async () => {
    reset();
    const payment = await createSandboxPayment();
    state.currentCharge.status = "completed";
    await paymentService.verifyDhmadPayment("student-1", payment.paymentId);

    const reservation = collectionData("reservations").get("reservation-1");
    reservation.status = "confirmed";
    reservation.qr = { tokenHash: "stored-hash", usedAt: null };
    const before = { ...reservation, qr: { ...reservation.qr } };

    const webhook = makeRefundWebhook({
        merchantReference: payment.merchantReference,
        refundAmount: 2,
        refundStatus: "pending",
        amountRefunded: 2,
        amountRefundable: 10.5,
        chargeRefundStatus: "partial"
    });
    const result = await paymentService.handleDhmadWebhook(webhook);

    assert.equal(result.refundStatus, "partial");
    assert.equal(result.fullRefund, false);
    assert.deepEqual(
        collectionData("reservations").get("reservation-1"),
        before
    );
    assert.equal(collectionData("offers").get("offer-1").availableQuantity, 3);
    assert.equal(
        collectionData("payments").get(payment.paymentId).amountRefunded,
        2
    );
    const refunds = collectionData(`payments/${payment.paymentId}/refunds`);
    assert.equal(refunds.get("dhmad-refund-1").amount, 2);
    assert.equal(refunds.get("dhmad-refund-1").merchantRefundReference, "campussave-refund-1");
});

test("cancels and restores stock once when DHMAD reports a full refund", async () => {
    reset();
    const payment = await createSandboxPayment();
    state.currentCharge.status = "completed";
    await paymentService.verifyDhmadPayment("student-1", payment.paymentId);

    const webhook = makeRefundWebhook({
        merchantReference: payment.merchantReference,
        refundAmount: 12.5,
        refundStatus: "pending",
        isFull: true,
        amountRefunded: 12.5,
        amountRefundable: 0,
        chargeRefundStatus: "full"
    });
    const first = await paymentService.handleDhmadWebhook(webhook);
    const duplicate = await paymentService.handleDhmadWebhook(webhook);
    const updated = await paymentService.handleDhmadWebhook(
        makeRefundWebhook({
            merchantReference: payment.merchantReference,
            eventId: "refund-update-1",
            eventType: "charge.refund.updated",
            refundAmount: 12.5,
            refundStatus: "succeeded",
            isFull: true,
            amountRefunded: 12.5,
            amountRefundable: 0,
            chargeRefundStatus: "full"
        })
    );

    assert.equal(first.fullRefund, true);
    assert.equal(first.reservationCancelled, true);
    assert.equal(duplicate.status, "duplicate");
    assert.equal(updated.reservationCancelled, false);
    assert.equal(collectionData("offers").get("offer-1").availableQuantity, 5);
    assert.equal(
        collectionData("reservations").get("reservation-1").status,
        "cancelled"
    );
    assert.equal(
        collectionData("reservations").get("reservation-1").paymentStatus,
        "refunded"
    );
    assert.equal(
        collectionData("payments").get(payment.paymentId).refundStatus,
        "full"
    );
    assert.equal(
        collectionData(`payments/${payment.paymentId}/refunds`).size,
        1
    );
    assert.equal(
        collectionData(`payments/${payment.paymentId}/refunds`)
            .get("dhmad-refund-1").status,
        "succeeded"
    );
});

test("a full refund does not alter a completed reservation or its stock", async () => {
    reset();
    const payment = await createSandboxPayment();
    state.currentCharge.status = "completed";
    await paymentService.verifyDhmadPayment("student-1", payment.paymentId);

    const reservation = collectionData("reservations").get("reservation-1");
    reservation.status = "completed";
    reservation.qr = {
        tokenHash: "stored-hash",
        usedAt: new Date().toISOString()
    };
    const before = { ...reservation, qr: { ...reservation.qr } };

    const result = await paymentService.handleDhmadWebhook(
        makeRefundWebhook({
            merchantReference: payment.merchantReference,
            refundAmount: 12.5,
            refundStatus: "pending",
            isFull: true,
            amountRefunded: 12.5,
            amountRefundable: 0,
            chargeRefundStatus: "full"
        })
    );

    assert.equal(result.fullRefund, true);
    assert.equal(result.reservationCancelled, false);
    assert.deepEqual(
        collectionData("reservations").get("reservation-1"),
        before
    );
    assert.equal(collectionData("offers").get("offer-1").availableQuantity, 3);
});

test("rejects completed charges with an amount or currency mismatch", async (t) => {
    for (const mismatch of [
        { amount: 13, currency: "TND" },
        { amount: 12.5, currency: "USD" }
    ]) {
        await t.test(JSON.stringify(mismatch), async () => {
            reset();
            const payment = await createSandboxPayment();
            state.currentCharge = {
                ...state.currentCharge,
                ...mismatch,
                status: "completed"
            };

            await assert.rejects(
                paymentService.verifyDhmadPayment("student-1", payment.paymentId),
                /amount or currency does not match/
            );

            assert.equal(collectionData("payments").get(payment.paymentId).status, "pending");
            assert.equal(
                collectionData("reservations").get("reservation-1").paymentStatus,
                "pending"
            );
            assert.equal(state.notifications.length, 0);
            assert.equal(state.receipts.length, 0);
        });
    }
});

test("SMTP errors do not roll back a verified payment or cause repeated sends", async () => {
    reset();
    const payment = await createSandboxPayment();
    state.currentCharge.status = "completed";
    state.receiptError = new Error("SMTP is not configured.");

    const originalConsoleError = console.error;
    console.error = () => {};
    try {
        const result = await paymentService.verifyDhmadPayment(
            "student-1",
            payment.paymentId
        );
        await flushAsyncEffects();

        assert.equal(result.status, "paid");
        assert.equal(collectionData("payments").get(payment.paymentId).status, "paid");
        assert.equal(
            collectionData("reservations").get("reservation-1").paymentStatus,
            "paid"
        );

        await paymentService.verifyDhmadPayment("student-1", payment.paymentId);
        await flushAsyncEffects();
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(state.receipts.length, 1);
    assert.equal(state.notifications.length, 2);
});

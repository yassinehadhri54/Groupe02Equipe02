
const axios = require("axios");
const crypto = require("crypto");
const { db } = require("../config/firebase");
const { FieldValue, Timestamp } = require("firebase-admin/firestore");
const dhmadConfig = require("../config/dhmad");
const notificationService = require("./notificationService");
const emailService = require("./emailService");
const reservationService = require("./reservationService");

const paymentsCollection = db.collection("payments");
const reservationsCollection = db.collection("reservations");
const usersCollection = db.collection("users");
const webhookEventsCollection = db.collection("paymentWebhookEvents");

const WEBHOOK_MAX_AGE_MS = 5 * 60 * 1000;

// --------------------------------------------------
// PAYMENT RETURN ADDRESS
// The browser sends the address it is opened at (returnUrl), so the student
// comes back to the same site after DHMAD and keeps the session stored by
// that site. It is never trusted as is: only the root of the configured
// DHMAD_REDIRECT_URL site, of localhost, or (HTTPS) of the Cloudflare Quick
// Tunnel currently running on this machine is accepted. DHMAD also checks it
// against the allowed redirect URLs of the developer dashboard.
// --------------------------------------------------

const resolveRedirectUrl = async (returnUrl) => {
    const fallback = dhmadConfig.redirectUrl;

    if (typeof returnUrl !== "string" || returnUrl.length > 300) {
        return fallback;
    }

    let candidate;

    try {
        candidate = new URL(returnUrl);
    } catch {
        return fallback;
    }

    if (
        !["http:", "https:"].includes(candidate.protocol) ||
        candidate.username ||
        candidate.password
    ) {
        return fallback;
    }

    // Always the site root: no path, query or fragment from the client.
    const root = `${candidate.origin}/`;
    const configured = (() => {
        try {
            return fallback ? `${new URL(fallback).origin}/` : null;
        } catch {
            return null;
        }
    })();

    if (root === configured) return fallback;

    const host = candidate.hostname;

    if (["localhost", "127.0.0.1"].includes(host)) return root;

    if (candidate.protocol === "https:") {
        const { currentQuickTunnelHost } = require("../utils/quickTunnel");

        if (host === await currentQuickTunnelHost()) return root;
    }

    return fallback;
};

// DHMAD refuses a redirect URL missing from its allowed list.
const isRedirectRefused = (error) =>
    String(error.response?.data?.code || "").includes("REDIRECT");

const REFUND_STATUSES = [
    "pending",
    "awaiting_payer_details",
    "awaiting_manual_payout",
    "succeeded",
    "failed"
];

// --------------------------------------------------
// DHMAD CLIENT
// --------------------------------------------------

const getDhmadClient = () => {
    if (dhmadConfig.mode !== "sandbox") {
        throw new Error("DHMAD Sandbox is not enabled.");
    }

    if (!dhmadConfig.apiKey) {
        throw new Error("DHMAD Sandbox API key is missing.");
    }

    return axios.create({
        baseURL: dhmadConfig.baseURL,
        timeout: 15000,
        headers: {
            Authorization: `Bearer ${dhmadConfig.apiKey}`,
            "Content-Type": "application/json"
        }
    });
};

// --------------------------------------------------
// NOTIFICATIONS AND EMAIL RECEIPTS
// --------------------------------------------------

const notifyPaymentConfirmed = (payment) => {
    void (async () => {
        const snapshot = await reservationsCollection
            .doc(payment.reservationId)
            .get();

        const reservation = snapshot.exists ? snapshot.data() : {};

        const label =
            `${reservation.quantity || ""} × ${reservation.offerName || "offre"}`.trim();

        // Fixed ids: one notification per payment, even if the webhook and
        // the student's verification arrive at the same time.
        await notificationService.notifyUser(payment.studentId, {
            id: `payment_confirmed_${payment.paymentId}`,
            type: "payment_confirmed",
            title: "Paiement confirmé",
            body: "Votre paiement a été effectué avec succès. Votre réservation est confirmée.",
            data: {
                reservationId: payment.reservationId,
                paymentId: payment.paymentId
            }
        });

        if (reservation.shopId) {
            await notificationService.notifyShopOwner(
                reservation.shopId,
                {
                    id: `reservation_paid_${payment.paymentId}`,
                    type: "reservation_paid",
                    title: "Réservation payée",
                    body: `${label} a été payée (${payment.amount} TND). L'étudiant présentera son QR code au retrait.`,
                    data: {
                        reservationId: payment.reservationId
                    }
                }
            );
        }
    })().catch((error) => {
        console.error(
            "Payment notification error:",
            error.message
        );
    });
};

const sendPaymentReceipt = (payment) => {
    void (async () => {
        const [userSnapshot, reservationSnapshot] =
            await Promise.all([
                usersCollection.doc(payment.studentId).get(),
                reservationsCollection.doc(payment.reservationId).get()
            ]);

        if (!reservationSnapshot.exists) {
            throw new Error(
                "Reservation not found for payment receipt."
            );
        }

        const email = userSnapshot.exists
            ? userSnapshot.data().email
            : null;

        await emailService.sendPaymentReceipt({
            to: email,
            payment,
            reservation: reservationSnapshot.data()
        });
    })().catch((error) => {
        console.error(
            "Payment receipt email error:",
            error.message
        );
    });
};

// --------------------------------------------------
// PAYMENT EXPIRATION
// --------------------------------------------------

const getExpirationMillis = (payment, providerPayment) => {
    const providerDate = Date.parse(providerPayment?.expiresAt);

    if (Number.isFinite(providerDate)) {
        return providerDate;
    }

    if (
        payment.expiresAt &&
        typeof payment.expiresAt.toMillis === "function"
    ) {
        return payment.expiresAt.toMillis();
    }

    return null;
};

const isPaymentExpired = (payment, providerPayment) => {
    const expirationMillis = getExpirationMillis(
        payment,
        providerPayment
    );

    return (
        expirationMillis !== null &&
        Date.now() > expirationMillis
    );
};

// --------------------------------------------------
// CLOSE PENDING PAYMENT
// --------------------------------------------------

const closePendingPayment = async (
    paymentDocument,
    reservationId,
    paymentStatus,
    reservationPaymentStatus,
    extraPaymentFields = {}
) => {
    const reservationDocument =
        reservationsCollection.doc(reservationId);

    await db.runTransaction(async (transaction) => {
        const freshPaymentSnapshot =
            await transaction.get(paymentDocument);

        const reservationSnapshot =
            await transaction.get(reservationDocument);

        if (!freshPaymentSnapshot.exists) {
            throw new Error("Payment not found.");
        }

        if (freshPaymentSnapshot.data().status !== "pending") {
            throw new Error("This payment is not pending.");
        }

        transaction.update(paymentDocument, {
            ...extraPaymentFields,
            status: paymentStatus,
            updatedAt: FieldValue.serverTimestamp()
        });

        if (reservationSnapshot.exists) {
            const reservation = reservationSnapshot.data();

            if (
                reservation.status === "pending" &&
                ["pending", "processing"].includes(
                    reservation.paymentStatus
                )
            ) {
                transaction.update(reservationDocument, {
                    paymentStatus: reservationPaymentStatus,
                    updatedAt: FieldValue.serverTimestamp()
                });
            }
        }
    });
};

// --------------------------------------------------
// VERIFY A DHMAD CHARGE
// --------------------------------------------------

const validateCompletedCharge = (payment, charge) => {
    const chargeAmountMillimes =
        Math.round(Number(charge.amount) * 1000);

    if (
        charge.currency !== "TND" ||
        !Number.isFinite(chargeAmountMillimes) ||
        chargeAmountMillimes !== payment.amountMillimes
    ) {
        throw new Error(
            "Payment amount or currency does not match the reservation."
        );
    }

    if (
        charge.merchantReference &&
        charge.merchantReference !== payment.merchantReference
    ) {
        throw new Error(
            "DHMAD payment reference does not match."
        );
    }
};

// --------------------------------------------------
// APPLY VERIFIED CHARGE
// --------------------------------------------------

const applyVerifiedCharge = async (
    paymentId,
    charge,
    eventId = null
) => {
    const paymentDocument =
        paymentsCollection.doc(paymentId);

    const paymentSnapshot =
        await paymentDocument.get();

    if (!paymentSnapshot.exists) {
        throw new Error("Payment not found.");
    }

    // Include Firestore document ID in the payment object.
    const payment = {
        ...paymentSnapshot.data(),
        paymentId
    };

    const reservationDocument =
        reservationsCollection.doc(payment.reservationId);

    const eventDocument = eventId
        ? webhookEventsCollection.doc(eventId)
        : null;

    if (charge.status === "completed") {
        validateCompletedCharge(payment, charge);
    }

    const result = await db.runTransaction(
        async (transaction) => {
            if (eventDocument) {
                const eventSnapshot =
                    await transaction.get(eventDocument);

                if (eventSnapshot.exists) {
                    return {
                        duplicate: true,
                        justPaid: false
                    };
                }
            }

            const freshPaymentSnapshot =
                await transaction.get(paymentDocument);

            if (!freshPaymentSnapshot.exists) {
                throw new Error("Payment not found.");
            }

            const freshPayment =
                freshPaymentSnapshot.data();

            if (freshPayment.status === "paid") {
                if (eventDocument) {
                    transaction.set(eventDocument, {
                        type: "charge.status.updated",
                        processedAt: FieldValue.serverTimestamp()
                    });
                }

                return {
                    duplicate: false,
                    justPaid: false
                };
            }

            if (charge.status !== "completed") {
                if (eventDocument) {
                    transaction.set(eventDocument, {
                        type: "charge.status.updated",
                        providerStatus: charge.status || "unknown",
                        processedAt: FieldValue.serverTimestamp()
                    });
                }

                return {
                    duplicate: false,
                    justPaid: false
                };
            }

            const reservationSnapshot =
                await transaction.get(reservationDocument);

            if (!reservationSnapshot.exists) {
                throw new Error(
                    "Payment or reservation not found."
                );
            }

            const reservation =
                reservationSnapshot.data();

            if (reservation.status !== "pending") {
                throw new Error(
                    "Reservation is no longer eligible for payment."
                );
            }

            if (
                !["pending", "processing", "failed"].includes(
                    reservation.paymentStatus
                )
            ) {
                throw new Error(
                    "Reservation payment status is invalid."
                );
            }

            if (
                !["pending", "initiating", "failed"].includes(
                    freshPayment.status
                )
            ) {
                throw new Error(
                    "This payment is not eligible for confirmation."
                );
            }

            transaction.update(paymentDocument, {
                status: "paid",
                providerStatus: charge.status,
                providerPaymentId:
                    charge.id ||
                    freshPayment.providerPaymentId ||
                    null,
                paidAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });

            // A verified payment confirms the reservation: a paid
            // reservation can no longer be rejected or cancelled, so the
            // QR code is ready for pickup.
            transaction.update(reservationDocument, {
                paymentStatus: "paid",
                status: "confirmed",
                confirmedAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });

            if (eventDocument) {
                transaction.set(eventDocument, {
                    type: "charge.status.updated",
                    paymentId,
                    processedAt: FieldValue.serverTimestamp()
                });
            }

            return {
                duplicate: false,
                justPaid: true
            };
        }
    );

    // Send notifications and receipt only on the first successful payment.
    if (result.justPaid) {
        notifyPaymentConfirmed(payment);
        sendPaymentReceipt(payment);
    }

    return {
        paymentId,
        status:
            charge.status === "completed"
                ? "paid"
                : payment.status,
        providerStatus: charge.status || "unknown",
        message:
            charge.status === "completed"
                ? "Payment successfully verified with DHMAD."
                : "Payment has not been confirmed by DHMAD yet.",
        ...(result.duplicate ? { duplicate: true } : {})
    };
};

// --------------------------------------------------
// GET DHMAD CHARGE
// --------------------------------------------------

const getDhmadCharge = async (merchantReference) => {
    const client = getDhmadClient();

    const response = await client.get(
        `/charges/${encodeURIComponent(merchantReference)}`
    );

    const charge = response.data?.charge;

    if (!charge) {
        throw new Error(
            "Unable to retrieve charge details from DHMAD."
        );
    }

    return charge;
};

// --------------------------------------------------
// SYNC DHMAD PAYMENT
// --------------------------------------------------

const syncDhmadPayment = async (
    paymentId,
    eventId = null
) => {
    const paymentSnapshot =
        await paymentsCollection.doc(paymentId).get();

    if (!paymentSnapshot.exists) {
        throw new Error("Payment not found.");
    }

    const payment = paymentSnapshot.data();

    if (
        payment.mode !== "sandbox" ||
        !payment.merchantReference
    ) {
        throw new Error(
            "Invalid DHMAD Sandbox payment reference."
        );
    }

    if (payment.status === "paid") {
        return {
            paymentId,
            status: "paid",
            message: "Payment has already been confirmed."
        };
    }

    // The charge was never created at DHMAD: there is nothing to look up.
    if (payment.status === "failed" && !payment.paymentRef) {
        return {
            paymentId,
            status: "failed",
            message:
                "Ce paiement n'a jamais été créé chez DHMAD. " +
                "Relancez le paiement."
        };
    }

    const charge = await getDhmadCharge(
        payment.merchantReference
    );

    if (
        charge.status !== "completed" &&
        isPaymentExpired(payment, charge)
    ) {
        return {
            paymentId,
            status: "expired",
            providerStatus: charge.status || "unknown",
            message:
                "Payment link expired without a successful payment. " +
                "Start a new payment or cancel the reservation."
        };
    }

    return applyVerifiedCharge(
        paymentId,
        charge,
        eventId
    );
};

// --------------------------------------------------
// CREATE PAYMENT
// --------------------------------------------------

const createPayment = async (studentId, reservationId, { returnUrl } = {}) => {
    if (!studentId || !reservationId) {
        throw new Error(
            "Student ID and reservation ID are required."
        );
    }

    // Reconcile an earlier Sandbox attempt.
    if (dhmadConfig.mode === "sandbox") {
        const previousPayments = await paymentsCollection
            .where("reservationId", "==", reservationId)
            .where("studentId", "==", studentId)
            .get();

        for (const doc of previousPayments.docs) {
            const data = doc.data();

            if (
                data.mode === "sandbox" &&
                data.status === "pending" &&
                data.merchantReference
            ) {
                try {
                    await syncDhmadPayment(doc.id);
                } catch (error) {
                    console.error(
                        "DHMAD sync before new payment failed:",
                        error.response?.data || error.message
                    );
                }
            }
        }
    }

    const reservationRef =
        reservationsCollection.doc(reservationId);

    const paymentRef = paymentsCollection.doc();

    const result = await db.runTransaction(
        async (transaction) => {
            const reservationSnapshot =
                await transaction.get(reservationRef);

            if (!reservationSnapshot.exists) {
                throw new Error("Reservation not found.");
            }

            const reservation =
                reservationSnapshot.data();

            if (reservation.studentId !== studentId) {
                throw new Error(
                    "You are not allowed to pay for this reservation."
                );
            }

            if (reservation.status !== "pending") {
                throw new Error(
                    "This reservation is not eligible for payment."
                );
            }

            if (reservation.paymentStatus === "paid") {
                throw new Error(
                    "This reservation has already been paid."
                );
            }

            const amount = Number(reservation.totalPrice);

            if (!Number.isFinite(amount) || amount <= 0) {
                throw new Error("Invalid reservation amount.");
            }

            const amountMillimes =
                Math.round(amount * 1000);

            const existingQuery = paymentsCollection
                .where("reservationId", "==", reservationId)
                .where("studentId", "==", studentId);

            const existingSnapshot =
                await transaction.get(existingQuery);

            const existingPayment =
                existingSnapshot.docs.find((doc) => {
                    const data = doc.data();

                    return (
                        data.mode === dhmadConfig.mode &&
                        data.status === "pending" &&
                        (
                            dhmadConfig.mode === "mock" ||
                            Boolean(data.merchantReference)
                        )
                    );
                });

            if (existingPayment) {
                return {
                    paymentId: existingPayment.id,
                    payment: existingPayment.data(),
                    reused: true
                };
            }

            if (
                reservation.paymentStatus === "processing" ||
                reservation.paymentStatus === "pending"
            ) {
                throw new Error(
                    "A payment is already in progress for this reservation."
                );
            }

            const paymentData = {
                paymentId: paymentRef.id,
                reservationId,
                studentId,
                amount,
                amountMillimes,
                currency: "TND",
                provider:
                    dhmadConfig.mode === "mock"
                        ? "mock"
                        : "dhmad",
                mode: dhmadConfig.mode,
                status:
                    dhmadConfig.mode === "mock"
                        ? "pending"
                        : "initiating",
                paymentRef: null,
                merchantReference:
                    `campussave_${paymentRef.id}`,
                payUrl: null,
                expiresAt: null,
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            };

            transaction.set(paymentRef, paymentData);

            transaction.update(reservationRef, {
                paymentStatus:
                    dhmadConfig.mode === "mock"
                        ? "pending"
                        : "processing",
                updatedAt: FieldValue.serverTimestamp()
            });

            return {
                paymentId: paymentRef.id,
                payment: paymentData,
                reused: false
            };
        }
    );

    if (dhmadConfig.mode === "mock") {
        return {
            ...result.payment,
            paymentId: result.paymentId,
            reused: result.reused
        };
    }

    const paymentDocument =
        paymentsCollection.doc(result.paymentId);

    try {
        const client = getDhmadClient();
        const redirectUrl = await resolveRedirectUrl(returnUrl);

        const createCharge = (url) => client.post("/charges", {
            title: `CampusSave reservation ${reservationId}`,
            amount: result.payment.amount,
            currency: "TND",
            merchantReference:
                result.payment.merchantReference,
            redirectUrl: url,
            metadata: {
                paymentId: result.paymentId,
                reservationId
            }
        });

        let response;

        try {
            response = await createCharge(redirectUrl);
        } catch (error) {
            // Return address not allowed in the DHMAD dashboard (e.g. a new
            // tunnel name): pay anyway with the configured address.
            if (redirectUrl === dhmadConfig.redirectUrl || !isRedirectRefused(error)) {
                throw error;
            }
            console.error("DHMAD refused the return address; using DHMAD_REDIRECT_URL instead.");
            response = await createCharge(dhmadConfig.redirectUrl);
        }

        const charge = response.data?.charge;

        if (
            !charge?.id ||
            charge.merchantReference !==
                result.payment.merchantReference ||
            (
                charge.status !== "completed" &&
                !charge.url
            )
        ) {
            throw new Error(
                "DHMAD returned an invalid charge response."
            );
        }

        const expiryMillis = Date.parse(charge.expiresAt);

        const expiresAt = Number.isFinite(expiryMillis)
            ? Timestamp.fromMillis(expiryMillis)
            : null;

        await db.runTransaction(async (transaction) => {
            const freshPaymentSnapshot =
                await transaction.get(paymentDocument);

            const freshReservationSnapshot =
                await transaction.get(reservationRef);

            if (
                !freshPaymentSnapshot.exists ||
                !freshReservationSnapshot.exists
            ) {
                throw new Error(
                    "Payment or reservation not found."
                );
            }

            const reservation =
                freshReservationSnapshot.data();

            if (
                reservation.status !== "pending" ||
                !["processing", "pending"].includes(
                    reservation.paymentStatus
                )
            ) {
                throw new Error(
                    "Reservation is no longer eligible for payment."
                );
            }

            transaction.update(paymentDocument, {
                status: "pending",
                providerStatus: charge.status || "pending",
                providerPaymentId: charge.id,
                paymentRef: charge.id,
                payUrl: charge.url || null,
                expiresAt,
                updatedAt: FieldValue.serverTimestamp()
            });

            transaction.update(reservationRef, {
                paymentStatus: "pending",
                updatedAt: FieldValue.serverTimestamp()
            });
        });

        return {
            ...result.payment,
            paymentId: result.paymentId,
            status: "pending",
            provider: "dhmad",
            providerStatus: charge.status || "pending",
            paymentRef: charge.id,
            providerPaymentId: charge.id,
            payUrl: charge.url || null,
            expiresAt: expiresAt
                ? expiresAt.toDate().toISOString()
                : null,
            reused: result.reused
        };

    } catch (error) {
        console.error(
            "DHMAD charge creation error:",
            error.response?.data || error.message
        );

        if (!result.reused) {
            await db.runTransaction(async (transaction) => {
                const freshPaymentSnapshot =
                    await transaction.get(paymentDocument);

                const freshReservationSnapshot =
                    await transaction.get(reservationRef);

                if (
                    !freshPaymentSnapshot.exists ||
                    !freshReservationSnapshot.exists
                ) {
                    return;
                }

                const reservation =
                    freshReservationSnapshot.data();

                if (
                    reservation.paymentStatus === "processing"
                ) {
                    transaction.update(paymentDocument, {
                        status: "failed",
                        errorMessage:
                            "Unable to initiate payment with DHMAD.",
                        updatedAt: FieldValue.serverTimestamp()
                    });

                    transaction.update(reservationRef, {
                        paymentStatus: "failed",
                        updatedAt: FieldValue.serverTimestamp()
                    });
                }
            });
        }

        // DHMAD refuses the redirect URL (none configured, or this one not in
        // the allowed list): a setup problem of the DHMAD account, not of the
        // student. Answer 503 with a message that says what to fix.
        const providerCode = String(error.response?.data?.code || "");

        if (providerCode.includes("REDIRECT")) {
            const setupError = new Error(
                "Paiement DHMAD Sandbox indisponible : l'URL de retour " +
                "n'est pas autorisée dans le tableau de bord développeur DHMAD " +
                "(Paramètres > URL de redirection autorisées)."
            );
            setupError.status = 503;
            throw setupError;
        }

        throw new Error(
            error.response?.data?.message ||
            error.message ||
            "Unable to initiate DHMAD payment."
        );
    }
};

// --------------------------------------------------
// VERIFY DHMAD PAYMENT
// --------------------------------------------------

const verifyDhmadPayment = async (studentId, paymentId) => {
    if (dhmadConfig.mode !== "sandbox") {
        throw new Error(
            "Payment verification is only available in Sandbox mode."
        );
    }

    const paymentSnapshot =
        await paymentsCollection.doc(paymentId).get();

    if (!paymentSnapshot.exists) {
        throw new Error("Payment not found.");
    }

    if (paymentSnapshot.data().studentId !== studentId) {
        throw new Error(
            "You are not allowed to verify this payment."
        );
    }

    return syncDhmadPayment(paymentId);
};

// --------------------------------------------------
// DHMAD WEBHOOK SIGNATURE
// --------------------------------------------------

const verifyDhmadWebhookSignature = (
    payload,
    signature,
    rawBody
) => {
    if (
        typeof signature !== "string" ||
        !/^[a-f0-9]{64}$/i.test(signature)
    ) {
        return false;
    }

    const expectedCanonical = crypto
        .createHmac("sha256", dhmadConfig.webhookSecret)
        .update(JSON.stringify(payload))
        .digest();

    const received = Buffer.from(signature, "hex");

    if (
        received.length === expectedCanonical.length &&
        crypto.timingSafeEqual(
            received,
            expectedCanonical
        )
    ) {
        return true;
    }

    if (!Buffer.isBuffer(rawBody)) {
        return false;
    }

    const expectedRaw = crypto
        .createHmac("sha256", dhmadConfig.webhookSecret)
        .update(rawBody)
        .digest();

    return (
        received.length === expectedRaw.length &&
        crypto.timingSafeEqual(received, expectedRaw)
    );
};

// --------------------------------------------------
// DHMAD WEBHOOK
// --------------------------------------------------

const handleDhmadWebhook = async ({
    headers,
    payload,
    rawBody
}) => {
    if (dhmadConfig.mode !== "sandbox") {
        throw new Error(
            "DHMAD webhook is disabled outside Sandbox mode."
        );
    }

    if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload)
    ) {
        const error = new Error(
            "Invalid DHMAD webhook payload."
        );
        error.status = 400;
        throw error;
    }

    const signature = headers["x-webhook-signature"];

    if (
        !verifyDhmadWebhookSignature(
            payload,
            signature,
            rawBody
        )
    ) {
        const error = new Error(
            "Invalid DHMAD webhook signature."
        );
        error.status = 401;
        throw error;
    }

    const eventId = headers["x-webhook-id"];
    const eventType = headers["x-webhook-event"];

    const timestamp = Date.parse(
        headers["x-webhook-timestamp"]
    );

    if (
        typeof eventId !== "string" ||
        eventId.trim().length === 0 ||
        eventId.length > 256 ||
        eventId !== eventId.trim() ||
        eventId.includes("/") ||
        !Number.isFinite(timestamp) ||
        Math.abs(Date.now() - timestamp) >
            WEBHOOK_MAX_AGE_MS
    ) {
        const error = new Error(
            "Invalid or expired DHMAD webhook."
        );
        error.status = 400;
        throw error;
    }

    const supportedEventTypes = [
        "charge.status.updated",
        "charge.refunded",
        "charge.refund.updated"
    ];

    if (
        !supportedEventTypes.includes(eventType) ||
        payload?.type !== eventType
    ) {
        return {
            status: "ignored",
            message: "Webhook event ignored."
        };
    }

    const merchantReference =
        payload?.data?.charge?.merchantReference;

    if (
        typeof merchantReference !== "string" ||
        !merchantReference
    ) {
        throw new Error(
            "DHMAD charge reference is missing."
        );
    }

    const existingEvent =
        await webhookEventsCollection.doc(eventId).get();

    if (existingEvent.exists) {
        return {
            status: "duplicate",
            message: "Webhook event already processed."
        };
    }

    const snapshot = await paymentsCollection
        .where(
            "merchantReference",
            "==",
            merchantReference
        )
        .limit(1)
        .get();

    if (snapshot.empty) {
        throw new Error("Payment not found.");
    }

    if (eventType !== "charge.status.updated") {
        return processDhmadRefundWebhook(
            snapshot.docs[0].id,
            eventId,
            payload
        );
    }

    return syncDhmadPayment(
        snapshot.docs[0].id,
        eventId
    );
};

// --------------------------------------------------
// PROCESS REFUND WEBHOOK
// --------------------------------------------------

const processDhmadRefundWebhook = async (
    paymentId,
    eventId,
    payload
) => {
    const charge = payload?.data?.charge;
    const refund = payload?.data?.refund;

    const amountMillimes =
        Math.round(Number(charge?.amount) * 1000);

    const refundedMillimes =
        Math.round(Number(charge?.amountRefunded) * 1000);

    const refundableMillimes =
        Math.round(Number(charge?.amountRefundable) * 1000);

    const refundAmountMillimes =
        Math.round(Number(refund?.amount) * 1000);

    const providerEventAt =
        Date.parse(payload.timestamp);

    if (
        !charge ||
        !refund ||
        typeof charge.id !== "string" ||
        typeof charge.merchantReference !== "string" ||
        typeof refund.id !== "string" ||
        !refund.id ||
        refund.id.includes("/") ||
        !Number.isFinite(amountMillimes) ||
        !Number.isFinite(refundedMillimes) ||
        !Number.isFinite(refundableMillimes) ||
        !Number.isFinite(refundAmountMillimes) ||
        refundAmountMillimes <= 0 ||
        refundedMillimes < 0 ||
        refundAmountMillimes > refundedMillimes ||
        refundableMillimes < 0 ||
        !Number.isFinite(providerEventAt) ||
        charge.currency !== "TND" ||
        refund.currency !== "TND" ||
        !["none", "partial", "full"].includes(
            charge.refundStatus
        ) ||
        !REFUND_STATUSES.includes(refund.status)
    ) {
        const error = new Error(
            "Invalid DHMAD refund webhook payload."
        );
        error.status = 400;
        throw error;
    }

    const paymentDocument =
        paymentsCollection.doc(paymentId);

    const eventDocument =
        webhookEventsCollection.doc(eventId);

    const initialPaymentSnapshot =
        await paymentDocument.get();

    if (!initialPaymentSnapshot.exists) {
        throw new Error("Payment not found.");
    }

    const initialPayment =
        initialPaymentSnapshot.data();

    if (!initialPayment.reservationId) {
        throw new Error(
            "Reservation reference is missing from payment."
        );
    }

    const refundDocument = paymentDocument
        .collection("refunds")
        .doc(refund.id);

    const reservationDocument =
        reservationsCollection.doc(
            initialPayment.reservationId
        );

    return db.runTransaction(async (transaction) => {
        const [
            paymentSnapshot,
            eventSnapshot,
            refundSnapshot,
            reservationSnapshot
        ] = await Promise.all([
            transaction.get(paymentDocument),
            transaction.get(eventDocument),
            transaction.get(refundDocument),
            transaction.get(reservationDocument)
        ]);

        if (eventSnapshot.exists) {
            return {
                status: "duplicate",
                message: "Webhook event already processed."
            };
        }

        if (
            !paymentSnapshot.exists ||
            !reservationSnapshot.exists
        ) {
            throw new Error(
                "Payment or reservation not found."
            );
        }

        const payment = paymentSnapshot.data();
        const reservation = reservationSnapshot.data();

        if (
            payment.mode !== "sandbox" ||
            payment.merchantReference !==
                charge.merchantReference ||
            (
                payment.providerPaymentId &&
                payment.providerPaymentId !== charge.id
            ) ||
            amountMillimes !== payment.amountMillimes ||
            (
                charge.refundStatus === "full" &&
                refundedMillimes < payment.amountMillimes
            ) ||
            refundedMillimes + refundableMillimes >
                payment.amountMillimes
        ) {
            const error = new Error(
                "DHMAD refund does not match the recorded payment."
            );
            error.status = 400;
            throw error;
        }

        const previousRefundedMillimes = Math.max(
            0,
            Math.round(
                Number(payment.amountRefunded || 0) * 1000
            )
        );

        const totalRefundedMillimes = Math.max(
            previousRefundedMillimes,
            refundedMillimes
        );

        const isFullyRefunded =
            totalRefundedMillimes >= payment.amountMillimes &&
            (
                charge.refundStatus === "full" ||
                payment.refundStatus === "full"
            );

        const previousRefund = refundSnapshot.exists
            ? refundSnapshot.data()
            : {};

        const previousEventAt =
            Date.parse(previousRefund.providerEventAt);

        const shouldUpdateRefund =
            !Number.isFinite(previousEventAt) ||
            providerEventAt >= previousEventAt;

        let reservationCancelled = false;

        if (
            isFullyRefunded &&
            refund.status !== "failed"
        ) {
            reservationCancelled =
                await reservationService.cancelRefundedReservation(
                    transaction,
                    reservationDocument,
                    reservationSnapshot
                );
        }

        if (shouldUpdateRefund) {
            transaction.set(
                refundDocument,
                {
                    refundId: refund.id,
                    chargeId: charge.id,
                    merchantReference:
                        charge.merchantReference,
                    merchantRefundReference:
                        refund.merchantRefundReference || null,
                    amount: Number(refund.amount),
                    amountMillimes: refundAmountMillimes,
                    currency: refund.currency,
                    status: refund.status,
                    reason: refund.reason || null,
                    isFull: Boolean(refund.isFull),
                    destinations:
                        Array.isArray(refund.destinations)
                            ? refund.destinations
                            : [],
                    providerEventAt: payload.timestamp,
                    createdAt:
                        previousRefund.createdAt ||
                        refund.createdAt ||
                        FieldValue.serverTimestamp(),
                    updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
            );
        }

        const aggregateRefundStatus = isFullyRefunded
            ? "full"
            : totalRefundedMillimes > 0
                ? "partial"
                : "none";

        transaction.update(paymentDocument, {
            amountRefunded:
                totalRefundedMillimes / 1000,
            amountRefundable: Math.max(
                0,
                payment.amountMillimes -
                    totalRefundedMillimes
            ) / 1000,
            refundStatus: aggregateRefundStatus,
            updatedAt: FieldValue.serverTimestamp()
        });

        transaction.set(eventDocument, {
            type: payload.type,
            paymentId,
            refundId: refund.id,
            processedAt: FieldValue.serverTimestamp()
        });

        return {
            status: "processed",
            paymentId,
            refundId: refund.id,
            refundStatus: aggregateRefundStatus,
            fullRefund: isFullyRefunded,
            reservationCancelled
        };
    });
};

// --------------------------------------------------
// CANCEL A PENDING PAYMENT
// --------------------------------------------------

const cancelPayment = async (studentId, paymentId) => {
    const paymentDocument =
        paymentsCollection.doc(paymentId);

    const paymentSnapshot =
        await paymentDocument.get();

    if (!paymentSnapshot.exists) {
        throw new Error("Payment not found.");
    }

    const payment = paymentSnapshot.data();

    if (payment.studentId !== studentId) {
        throw new Error(
            "You are not allowed to cancel this payment."
        );
    }

    if (payment.status === "paid") {
        throw new Error(
            "This payment has already been paid and cannot be cancelled."
        );
    }

    if (payment.status !== "pending") {
        throw new Error("This payment is not pending.");
    }

    if (payment.mode === "mock") {
        await closePendingPayment(
            paymentDocument,
            payment.reservationId,
            "cancelled",
            "unpaid",
            {
                cancelledAt: FieldValue.serverTimestamp()
            }
        );

        return {
            paymentId,
            status: "cancelled",
            message:
                "Mock payment cancelled. The reservation can be paid again or cancelled."
        };
    }

    const result = await syncDhmadPayment(paymentId);

    if (result.status === "paid") {
        throw new Error(
            "This payment has already been paid and cannot be cancelled."
        );
    }

    if (result.status === "expired") {
        await closePendingPayment(
            paymentDocument,
            payment.reservationId,
            "expired",
            "failed",
            {
                providerStatus: result.providerStatus
            }
        );

        return result;
    }

    throw new Error(
        "Payment is still in progress with DHMAD. Try again after the payment link expires."
    );
};

// --------------------------------------------------
// CONFIRM MOCK PAYMENT
// --------------------------------------------------

const confirmMockPayment = async (studentId, paymentId) => {
    if (dhmadConfig.mode !== "mock") {
        throw new Error(
            "Mock payment confirmation is disabled."
        );
    }

    const paymentDocument =
        paymentsCollection.doc(paymentId);

    const paymentSnapshot =
        await paymentDocument.get();

    if (!paymentSnapshot.exists) {
        throw new Error("Payment not found.");
    }

    const payment = {
        ...paymentSnapshot.data(),
        paymentId
    };

    if (payment.studentId !== studentId) {
        throw new Error(
            "You are not allowed to confirm this payment."
        );
    }

    if (payment.mode !== "mock") {
        throw new Error("This is not a Mock payment.");
    }

    const reservationDocument =
        reservationsCollection.doc(payment.reservationId);

    const justPaid = await db.runTransaction(
        async (transaction) => {
            const freshPaymentSnapshot =
                await transaction.get(paymentDocument);

            const reservationSnapshot =
                await transaction.get(reservationDocument);

            if (
                !freshPaymentSnapshot.exists ||
                !reservationSnapshot.exists
            ) {
                throw new Error(
                    "Payment or reservation not found."
                );
            }

            const freshPayment =
                freshPaymentSnapshot.data();

            const reservation =
                reservationSnapshot.data();

            if (freshPayment.status === "paid") {
                return false;
            }

            if (freshPayment.status !== "pending") {
                throw new Error(
                    "This mock payment is not eligible for confirmation."
                );
            }

            if (
                reservation.status !== "pending" ||
                reservation.paymentStatus !== "pending"
            ) {
                throw new Error(
                    "This reservation is not eligible for payment confirmation."
                );
            }

            transaction.update(paymentDocument, {
                status: "paid",
                paidAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });

            transaction.update(reservationDocument, {
                paymentStatus: "paid",
                status: "confirmed",
                confirmedAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            });

            return true;
        }
    );

    if (justPaid) {
        notifyPaymentConfirmed(payment);
    }

    return {
        paymentId,
        status: "paid",
        message: "Mock payment confirmed successfully."
    };
};

// --------------------------------------------------
// GET PAYMENT BY ID
// --------------------------------------------------

const getPaymentById = async (studentId, paymentId) => {
    const snapshot =
        await paymentsCollection.doc(paymentId).get();

    if (!snapshot.exists) {
        throw new Error("Payment not found.");
    }

    const payment = snapshot.data();

    if (payment.studentId !== studentId) {
        throw new Error(
            "You are not allowed to access this payment."
        );
    }

    return {
        ...payment,
        paymentId: snapshot.id
    };
};

// --------------------------------------------------
// GET ALL STUDENT PAYMENTS
// --------------------------------------------------

const getMyPayments = async (studentId) => {
    const snapshot = await paymentsCollection
        .where("studentId", "==", studentId)
        .get();

    return snapshot.docs.map((doc) => ({
        ...doc.data(),
        paymentId: doc.id
    }));
};

// --------------------------------------------------
// EXPORT FUNCTIONS
// --------------------------------------------------

module.exports = {
    createPayment,
    verifyDhmadPayment,
    handleDhmadWebhook,
    cancelPayment,
    confirmMockPayment,
    getPaymentById,
    getMyPayments
};


const { db } = require("../config/firebase");
const { FieldValue } = require("firebase-admin/firestore");
const crypto = require("crypto");
const { measureFirestore } = require("../utils/requestTiming");
const QRCode = require("qrcode");
const {
    getOfferDiscountPrice,
    getOfferType,
    isOfferAdminDisabled,
    isOfferExpired,
    LISTED_OFFER_STATUSES
} = require("../utils/offerFields");
const notificationService = require("./notificationService");

const reservationsCollection = db.collection("reservations");
const offersCollection = db.collection("offers");
const shopsCollection = db.collection("shops");
const usersCollection = db.collection("users");

// Bonus "EcoPoints": points given to the student for each item picked up
// (awarded once, when the merchant validates the QR code).
const ECO_POINTS_PER_ITEM = 10;

const restoreReservationStock = async (transaction, reservation) => {
    const offerRef = offersCollection.doc(reservation.offerId);
    const offerSnapshot = await transaction.get(offerRef);

    // A hard-deleted offer has no stock document to restore.
    if (!offerSnapshot.exists) return;

    const currentQuantity = Number(offerSnapshot.data().availableQuantity);
    const reservationQuantity = Number(reservation.quantity);

    if (
        !Number.isFinite(currentQuantity) ||
        !Number.isFinite(reservationQuantity) ||
        reservationQuantity <= 0
    ) {
        throw new Error("Invalid offer quantity.");
    }

    transaction.update(offerRef, {
        availableQuantity: currentQuantity + reservationQuantity,
        updatedAt: FieldValue.serverTimestamp()
    });
};

// Create a reservation
const createReservation = async (studentId, offerId, quantity) => {
    if (!studentId || !offerId) {
        throw new Error("Student ID and offer ID are required.");
    }

    const requestedQuantity = Number(quantity);

    if (!Number.isInteger(requestedQuantity) || requestedQuantity <= 0) {
        throw new Error("Quantity must be a positive integer.");
    }

    const offerRef = offersCollection.doc(offerId);
    const reservationRef = reservationsCollection.doc();

    return db.runTransaction(async (transaction) => {
        const offerSnapshot = await transaction.get(offerRef);

        if (!offerSnapshot.exists) {
            throw new Error("Offer not found.");
        }

        const offer = offerSnapshot.data();

        if (isOfferAdminDisabled(offer) || !LISTED_OFFER_STATUSES.includes(offer.status)) {
            throw new Error("This offer is not available.");
        }

        if (isOfferExpired(offer)) {
            throw new Error("This offer has expired: its pickup time is over.");
        }

        const availableQuantity = Number(offer.availableQuantity);

        if (
            !Number.isFinite(availableQuantity) ||
            availableQuantity < requestedQuantity
        ) {
            throw new Error("Not enough offer quantity available.");
        }

        // Discount price is "discountPrice" or "discountedPrice"
        // depending on who created the offer.
        const unitPrice = Number(
            getOfferDiscountPrice(offer) ?? offer.originalPrice
        );

        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
            throw new Error("Invalid offer price.");
        }

        if (!offer.shopId) {
            throw new Error("Offer is not linked to a shop.");
        }

        const shopRef = shopsCollection.doc(offer.shopId);
        const shopSnapshot = await transaction.get(shopRef);

        if (!shopSnapshot.exists) {
            throw new Error("Shop not found.");
        }

        const shop = shopSnapshot.data();

        // Offers of pending, rejected or suspended shops cannot be reserved.
        if (shop.status !== "approved") {
            throw new Error("This offer is not available.");
        }

        const totalPrice = Number(
            (unitPrice * requestedQuantity).toFixed(3)
        );

        const reservationData = {
            reservationId: reservationRef.id,
            studentId,
            offerId,
            shopId: offer.shopId,
            shopName: shop.name || offer.shopName || "",
            offerName: offer.name || offer.title || offer.offerName || "",
            // "standard" or "surprise_basket" (bonus Surprise Basket).
            offerType: getOfferType(offer),
            ...(Number(offer.originalPrice) >= unitPrice
                ? { originalUnitPrice: Number(offer.originalPrice) }
                : {}),
            // Pickup window copied for the student's reservation and QR screens.
            ...(offer.pickupStart ? { pickupStart: offer.pickupStart } : {}),
            ...(offer.pickupEnd ? { pickupEnd: offer.pickupEnd } : {}),
            quantity: requestedQuantity,
            unitPrice,
            totalPrice,
            status: "pending",
            paymentStatus: "unpaid",
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        };

        transaction.update(offerRef, {
            availableQuantity: availableQuantity - requestedQuantity,
            updatedAt: FieldValue.serverTimestamp()
        });

        transaction.set(reservationRef, reservationData);

        return {
            ...reservationData,
            reservationId: reservationRef.id
        };
    });
};


// Get reservations belonging to a student
const getMyReservations = async (studentId) => {
    const snapshot = await measureFirestore(() => reservationsCollection.where("studentId", "==", studentId).get());

    return snapshot.docs.map((doc) => ({
        ...doc.data(),
        reservationId: doc.id
    }));
};


// Get reservations belonging to shops managed by a merchant
const getMerchantReservationContext = async (merchantId) => {
    // Shops are created with "ownerId" (see shopService.createShop).
    // "merchantId" is also checked for older documents, matching the
    // ownership check used in updateReservationStatus / verifyReservationQR.
    const [ownerSnapshot, legacySnapshot] = await Promise.all([
        measureFirestore(() => shopsCollection.where("ownerId", "==", merchantId).get()),
        measureFirestore(() => shopsCollection.where("merchantId", "==", merchantId).get())
    ]);

    const shopIds = [
        ...new Set([
            ...ownerSnapshot.docs.map((doc) => doc.id),
            ...legacySnapshot.docs.map((doc) => doc.id)
        ])
    ];

    const firstOwnedShop = ownerSnapshot.docs[0];
    const shop = firstOwnedShop ? { id: firstOwnedShop.id, ...firstOwnedShop.data() } : null;
    const reservations = [];

    for (let i = 0; i < shopIds.length; i += 30) {
        const shopIdsBatch = shopIds.slice(i, i + 30);

        const snapshot = await measureFirestore(() => reservationsCollection.where("shopId", "in", shopIdsBatch).get());

        snapshot.docs.forEach((doc) => {
            reservations.push({
                ...doc.data(),
                reservationId: doc.id
            });
        });
    }

    return { shop, reservations };
};

const getMerchantReservations = async (merchantId) =>
    (await getMerchantReservationContext(merchantId)).reservations;

// Merchant confirms or rejects a reservation.
// Completion is only allowed through QR verification.
const updateReservationStatus = async (
    merchantId,
    reservationId,
    newStatus
) => {
    const allowedStatuses = ["confirmed", "rejected"];

    if (!allowedStatuses.includes(newStatus)) {
        throw new Error(
            "Invalid reservation status. Use QR verification to complete a reservation."
        );
    }

    const reservationRef = reservationsCollection.doc(reservationId);

    return db.runTransaction(async (transaction) => {
        const reservationSnapshot = await transaction.get(reservationRef);

        if (!reservationSnapshot.exists) {
            throw new Error("Reservation not found.");
        }

        const reservation = reservationSnapshot.data();

        const shopRef = shopsCollection.doc(reservation.shopId);
        const shopSnapshot = await transaction.get(shopRef);

        if (!shopSnapshot.exists) {
            throw new Error("Shop not found.");
        }

        const shop = shopSnapshot.data();
        const shopMerchantId =
            shop.merchantId || shop.ownerId || shop.userId;

        if (shopMerchantId !== merchantId) {
            throw new Error(
                "You are not allowed to update this reservation."
            );
        }

        if (newStatus === "confirmed") {
            if (reservation.status !== "pending") {
                throw new Error(
                    "Only pending reservations can be confirmed."
                );
            }

            if (reservation.paymentStatus !== "paid") {
                throw new Error(
                    "Reservation must be paid before confirmation."
                );
            }
        }

        if (newStatus === "rejected") {
            if (reservation.status !== "pending") {
                throw new Error(
                    "Only pending reservations can be rejected."
                );
            }

            if (
                ["processing", "pending", "paid"].includes(
                    reservation.paymentStatus
                )
            ) {
                throw new Error(
                    "Cannot reject a reservation while payment is in progress or paid."
                );
            }

            await restoreReservationStock(transaction, reservation);
        }

        transaction.update(reservationRef, {
            status: newStatus,
            updatedAt: FieldValue.serverTimestamp()
        });

        return {
            ...reservation,
            reservationId,
            status: newStatus
        };
    });
};


// --------------------------------------------------
// QR CODE TOKENS
// One stable QR code per reservation: the token is an HMAC of the
// reservation ID and a random nonce, keyed with QR_TOKEN_SECRET (backend
// only). Firestore stores the nonce and the SHA-256 hash of the token, never
// the token itself, so the same QR can be shown or downloaded again and
// still be valid. Without QR_TOKEN_SECRET a random token is issued on each
// request (previous behaviour: showing the QR again replaces the old one).
// --------------------------------------------------

const hashToken = (token) =>
    crypto.createHash("sha256").update(token).digest("hex");

const qrSecret = () => {
    const secret = process.env.QR_TOKEN_SECRET;
    return typeof secret === "string" && secret.length >= 32 ? secret : null;
};

const deriveQrToken = (secret, reservationId, nonce) =>
    crypto
        .createHmac("sha256", secret)
        .update(`campussave-qr:v1:${reservationId}:${nonce}`)
        .digest("hex");

const assertQrAllowed = (reservation, studentId) => {
    if (reservation.studentId !== studentId) {
        throw new Error(
            "You are not allowed to access this reservation."
        );
    }

    if (reservation.paymentStatus !== "paid") {
        throw new Error(
            "Reservation must be paid before generating QR Code."
        );
    }

    if (
        ["cancelled", "rejected", "completed"].includes(
            reservation.status
        )
    ) {
        throw new Error(
            "QR Code cannot be generated for this reservation."
        );
    }
};

// Get (or create once) the student's QR Code for a paid reservation.
// The raw token is returned to the student but only its hash is stored.
const generateReservationQR = async (studentId, reservationId) => {
    if (!studentId || !reservationId) {
        throw new Error("Student ID and reservation ID are required.");
    }

    const reservationRef = reservationsCollection.doc(reservationId);
    const secret = qrSecret();

    // Same QR as before when it is still valid: nothing is written.
    if (secret) {
        const snapshot = await reservationRef.get();

        if (!snapshot.exists) {
            throw new Error("Reservation not found.");
        }

        const reservation = snapshot.data();
        assertQrAllowed(reservation, studentId);

        const nonce = reservation.qr?.nonce;

        if (typeof nonce === "string" && !reservation.qr?.usedAt) {
            const existingToken = deriveQrToken(secret, reservationId, nonce);

            if (hashToken(existingToken) === reservation.qr.tokenHash) {
                return {
                    reservationId,
                    status: reservation.status,
                    paymentStatus: reservation.paymentStatus,
                    token: existingToken,
                    qrCode: await QRCode.toDataURL(existingToken, { margin: 2, width: 512 })
                };
            }
        }
    }

    const nonce = crypto.randomBytes(16).toString("hex");

    // Stable token with a secret, otherwise a new unpredictable one.
    const token = secret
        ? deriveQrToken(secret, reservationId, nonce)
        : crypto.randomBytes(32).toString("hex");

    const tokenHash = hashToken(token);

    // Convert token into a QR image (large enough for a phone camera).
    const qrCodeDataURL = await QRCode.toDataURL(token, { margin: 2, width: 512 });

    const result = await db.runTransaction(async (transaction) => {
        const reservationSnapshot = await transaction.get(reservationRef);

        if (!reservationSnapshot.exists) {
            throw new Error("Reservation not found.");
        }

        const reservation = reservationSnapshot.data();
        assertQrAllowed(reservation, studentId);

        // Another request created the stable QR meanwhile: keep it.
        if (secret && typeof reservation.qr?.nonce === "string" && !reservation.qr?.usedAt) {
            const existingToken = deriveQrToken(secret, reservationId, reservation.qr.nonce);

            if (hashToken(existingToken) === reservation.qr.tokenHash) {
                return {
                    reservationId,
                    status: reservation.status,
                    paymentStatus: reservation.paymentStatus,
                    token: existingToken
                };
            }
        }

        transaction.update(reservationRef, {
            qr: {
                tokenHash,
                ...(secret ? { nonce } : {}),
                generatedAt: FieldValue.serverTimestamp(),
                usedAt: null
            },
            updatedAt: FieldValue.serverTimestamp()
        });

        return {
            reservationId,
            status: reservation.status,
            paymentStatus: reservation.paymentStatus,
            token
        };
    });

    return {
        ...result,
        // Raw token = content of the QR image. Only the student receives it;
        // clients may render the QR themselves or show the image.
        qrCode: result.token === token
            ? qrCodeDataURL
            : await QRCode.toDataURL(result.token, { margin: 2, width: 512 })
    };
};


// Find the reservation of a scanned QR token (hash lookup).
const findQrReservationRef = async (token) => {
    if (
        typeof token !== "string" ||
        !/^[a-f0-9]{64}$/i.test(token)
    ) {
        throw new Error("Invalid QR Code.");
    }

    const tokenHash = hashToken(token.toLowerCase());

    const matchingReservations = await reservationsCollection
        .where("qr.tokenHash", "==", tokenHash)
        .limit(1)
        .get();

    if (matchingReservations.empty) {
        throw new Error("Invalid or expired QR Code.");
    }

    return { reservationRef: matchingReservations.docs[0].ref, tokenHash };
};

// Every rule a pickup must pass; used by the preview and by the completion.
// A paid reservation is confirmed by the payment itself; older paid
// reservations still marked "pending" are accepted too (the scan confirms).
const checkQrPickup = async (transaction, reservationSnapshot, tokenHash, merchantId) => {
    if (!reservationSnapshot.exists) {
        throw new Error("Reservation not found.");
    }

    const reservation = reservationSnapshot.data();

    // Verify token again inside the transaction.
    if (reservation.qr?.tokenHash !== tokenHash) {
        throw new Error("Invalid or expired QR Code.");
    }

    if (reservation.qr?.usedAt) {
        throw new Error("QR Code has already been used.");
    }

    if (reservation.status === "completed") {
        throw new Error("Reservation has already been picked up.");
    }

    if (reservation.paymentStatus !== "paid") {
        throw new Error("Reservation is not paid.");
    }

    if (!["confirmed", "pending"].includes(reservation.status)) {
        throw new Error(
            "Only confirmed reservations can be completed."
        );
    }

    const shopSnapshot = await transaction.get(shopsCollection.doc(reservation.shopId));

    if (!shopSnapshot.exists) {
        throw new Error("Shop not found.");
    }

    const shop = shopSnapshot.data();
    const shopMerchantId =
        shop.merchantId || shop.ownerId || shop.userId;

    if (shopMerchantId !== merchantId) {
        throw new Error(
            "You are not allowed to verify this reservation."
        );
    }

    const studentRef = usersCollection.doc(reservation.studentId);
    const student = await transaction.get(studentRef);

    return { reservation, shop, studentRef, student };
};

// Data a merchant may see about a pickup (no e-mail, no student ID).
const describePickup = (reservationId, { reservation, shop, student }) => ({
    reservationId,
    offerName: reservation.offerName || "",
    shopName: reservation.shopName || shop.name || "",
    quantity: reservation.quantity,
    totalPrice: reservation.totalPrice,
    studentName: student.exists ? student.data().fullName || "" : "",
    paymentStatus: reservation.paymentStatus,
    status: reservation.status,
    pickupStatus: reservation.status === "completed" ? "completed" : "awaiting_pickup"
});

// Merchant scans a QR Code: checks it and shows the reservation, changes nothing.
const previewReservationQR = async (merchantId, token) => {
    const { reservationRef, tokenHash } = await findQrReservationRef(token);

    return db.runTransaction(async (transaction) => {
        const reservationSnapshot = await transaction.get(reservationRef);
        const context = await checkQrPickup(transaction, reservationSnapshot, tokenHash, merchantId);

        return {
            ...describePickup(reservationRef.id, context),
            message: "QR Code valid. Reservation ready for pickup."
        };
    });
};

// Merchant verifies the QR Code and completes the reservation.
const verifyReservationQR = async (merchantId, token) => {
    const { reservationRef, tokenHash } = await findQrReservationRef(token);

    return db.runTransaction(async (transaction) => {
        const reservationSnapshot = await transaction.get(reservationRef);
        const context = await checkQrPickup(transaction, reservationSnapshot, tokenHash, merchantId);
        const { reservation, studentRef, student } = context;

        const quantity = Number(reservation.quantity);
        const ecoPointsEarned =
            student.exists && student.data().role === "student" &&
            Number.isSafeInteger(quantity * ECO_POINTS_PER_ITEM) && Number.isInteger(quantity) && quantity > 0
                ? quantity * ECO_POINTS_PER_ITEM
                : 0;

        // One-time QR validation and reservation completion.
        transaction.update(reservationRef, {
            status: "completed",
            ecoPointsEarned,
            "qr.usedAt": FieldValue.serverTimestamp(),
            completedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        });

        // EcoPoints are added in the same transaction: a QR code can only be
        // used once, so points cannot be earned twice for one pickup.
        if (ecoPointsEarned > 0) {
            transaction.update(studentRef, {
                ecoPoints: FieldValue.increment(ecoPointsEarned),
                updatedAt: FieldValue.serverTimestamp()
            });
        }

        return {
            ...describePickup(reservationRef.id, context),
            status: "completed",
            paymentStatus: "paid",
            pickupStatus: "completed",
            ecoPointsEarned,
            message: "QR Code verified. Reservation completed successfully."
        };
    });
};


const cancelRefundedReservation = async (
    transaction,
    reservationRef,
    reservationSnapshot
) => {
    if (!reservationSnapshot.exists) {
        throw new Error("Reservation not found.");
    }

    const reservation = reservationSnapshot.data();

    if (reservation.status === "completed") return false;
    if (["cancelled", "rejected"].includes(reservation.status)) return false;

    if (!["pending", "confirmed"].includes(reservation.status)) {
        throw new Error("Reservation cannot be cancelled after refund.");
    }

    await restoreReservationStock(transaction, reservation);

    transaction.update(reservationRef, {
        status: "cancelled",
        paymentStatus: "refunded",
        updatedAt: FieldValue.serverTimestamp()
    });

    return true;
};

// Student cancels a pending reservation
const cancelReservation = async (studentId, reservationId) => {
    const reservationRef = reservationsCollection.doc(reservationId);

    return db.runTransaction(async (transaction) => {
        const reservationSnapshot = await transaction.get(reservationRef);

        if (!reservationSnapshot.exists) {
            throw new Error("Reservation not found.");
        }

        const reservation = reservationSnapshot.data();

        if (reservation.studentId !== studentId) {
            throw new Error(
                "You are not allowed to cancel this reservation."
            );
        }

        if (reservation.status !== "pending") {
            throw new Error(
                "Only pending reservations can be cancelled."
            );
        }

        if (
            ["processing", "pending", "paid"].includes(
                reservation.paymentStatus
            )
        ) {
            throw new Error(
                "Cannot cancel a reservation while payment is in progress or paid."
            );
        }

        await restoreReservationStock(transaction, reservation);

        transaction.update(reservationRef, {
            status: "cancelled",
            updatedAt: FieldValue.serverTimestamp()
        });

        return {
            ...reservation,
            reservationId,
            status: "cancelled"
        };
    });
};


// --------------------------------------------------
// NOTIFICATIONS
// Sent once, after the operation succeeded (never inside a transaction,
// which Firestore may retry). Failures are logged and never break the
// reservation flow. Not awaited, so responses are not delayed.
// --------------------------------------------------

const describe = (reservation) =>
    `${reservation.quantity} × ${reservation.offerName || "offre"}`;

const withCreatedNotification = async (...args) => {
    const reservation = await createReservation(...args);

    void notificationService.notifyShopOwner(reservation.shopId, {
        type: "reservation_created",
        title: "Nouvelle réservation",
        body: `${describe(reservation)} — ${reservation.totalPrice} TND`,
        data: { reservationId: reservation.reservationId }
    });

    return reservation;
};

const withStatusNotification = async (...args) => {
    const reservation = await updateReservationStatus(...args);

    const confirmed = reservation.status === "confirmed";

    void notificationService.notifyUser(reservation.studentId, {
        type: confirmed ? "reservation_confirmed" : "reservation_rejected",
        title: confirmed ? "Réservation confirmée" : "Réservation refusée",
        body: confirmed
            ? `${describe(reservation)} chez ${reservation.shopName} est confirmée. Présentez votre QR code au retrait.`
            : `${describe(reservation)} chez ${reservation.shopName} a été refusée.`,
        data: { reservationId: reservation.reservationId }
    });

    return reservation;
};

const withCancelNotification = async (...args) => {
    const reservation = await cancelReservation(...args);

    void notificationService.notifyShopOwner(reservation.shopId, {
        type: "reservation_cancelled",
        title: "Réservation annulée",
        body: `${describe(reservation)} a été annulée par l'étudiant.`,
        data: { reservationId: reservation.reservationId }
    });

    return reservation;
};

const withPickupNotification = async (...args) => {
    const result = await verifyReservationQR(...args);

    void (async () => {
        const snapshot = await reservationsCollection.doc(result.reservationId).get();

        if (!snapshot.exists) return;

        const reservation = snapshot.data();

        // Fixed id: one notification per pickup, whatever happens.
        await notificationService.notifyUser(reservation.studentId, {
            id: `reservation_completed_${result.reservationId}`,
            type: "reservation_completed",
            title: "Récupération confirmée",
            body: "Votre commande a été récupérée avec succès. Merci de participer à la réduction du gaspillage alimentaire !" +
                (result.ecoPointsEarned ? ` +${result.ecoPointsEarned} EcoPoints.` : ""),
            data: { reservationId: result.reservationId }
        });
    })().catch((error) => console.error("Pickup notification error:", error.message));

    return result;
};

module.exports = {
    ECO_POINTS_PER_ITEM,
    cancelRefundedReservation,
    createReservation: withCreatedNotification,
    getMyReservations,
    getMerchantReservations,
    getMerchantReservationContext,
    updateReservationStatus: withStatusNotification,
    generateReservationQR,
    previewReservationQR,
    verifyReservationQR: withPickupNotification,
    cancelReservation: withCancelNotification
};

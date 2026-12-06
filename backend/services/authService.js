
const axios = require("axios");
const { auth, db } = require("../config/firebase");
const { FieldValue } = require("firebase-admin/firestore");
const { removeToken, notifyAdminsOfNewUser } = require("./notificationService");

// Register
const registerUser = async ({
    fullName,
    email,
    password,
    role,
    shop
}) => {
    const userRecord = await auth.createUser({
        email,
        password,
        displayName: fullName,
        emailVerified: false
    });

    let createdUser;

    try {
        const userProfile = {
            uid: userRecord.uid,
            fullName,
            email,
            role,
            status: role === "merchant" ? "pending" : "active",
            // Bonus EcoPoints, earned when a pickup QR code is validated.
            ...(role === "student" ? { ecoPoints: 0 } : {}),
            createdAt: FieldValue.serverTimestamp()
        };

        const batch = db.batch();

        const userRef = db.collection("users").doc(userRecord.uid);

        batch.set(userRef, userProfile);

        let createdShopId = null;

        // Create the merchant's shop automatically.
        if (role === "merchant" && shop) {
            const shopRef = db.collection("shops").doc(userRecord.uid);

            createdShopId = shopRef.id;

            const shopData = {
                shopId: shopRef.id,
                ownerId: userRecord.uid,
                ownerName: fullName,
                ownerEmail: email,
                name: shop.name,
                address: shop.address,
                phone: shop.phone,
                email,
                description: shop.description || "",
                status: "pending",
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp()
            };

            batch.create(shopRef, shopData);
        }

        await batch.commit();

        createdUser = {
            uid: userRecord.uid,
            fullName,
            email,
            role,
            status: userProfile.status,
            ...(createdShopId && { shopId: createdShopId })
        };

    } catch (error) {
        await auth.deleteUser(userRecord.uid);
        throw error;
    }

    // The account now exists in Firebase Auth and Firestore: inform the
    // administrators. Not awaited and never throws, so it cannot delay or
    // undo the registration.
    if (typeof notifyAdminsOfNewUser === "function") {
        void notifyAdminsOfNewUser(createdUser);
    }

    return createdUser;
};

// Login
const loginUser = async ({ email, password }) => {
    const apiKey = process.env.FIREBASE_WEB_API_KEY;

    if (!apiKey) {
        throw new Error("FIREBASE_WEB_API_KEY is missing.");
    }

    const response = await axios.post(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`,
        {
            email,
            password,
            returnSecureToken: true
        }
    );

    const { localId, idToken, refreshToken, expiresIn } = response.data;

    const userProfile = await getUserProfile(localId);

    if (!userProfile) {
        throw new Error("USER_PROFILE_NOT_FOUND");
    }

    return {
        uid: localId,
        email: userProfile.email,
        fullName: userProfile.fullName,
        role: userProfile.role,
        status: userProfile.status,
        idToken,
        refreshToken,
        expiresIn
    };
};

// Get Profile
const getUserProfile = async (uid) => {
    const userDoc = await db.collection("users").doc(uid).get();

    if (!userDoc.exists) {
        return null;
    }

    // Never expose FCM device tokens through the API.
    const { fcmTokens, ...profile } = userDoc.data();

    return profile;
};

// Logout
// Revokes refresh tokens for all devices belonging to this user.
const logoutUser = async (uid, fcmToken) => {
    // Remove this device's notification token when provided.
    if (fcmToken) {
        try {
            await removeToken(uid, fcmToken);
        } catch (error) {
            console.error(
                "Logout FCM token removal error:",
                error.message
            );
        }
    }

    await auth.revokeRefreshTokens(uid);

    return {
        uid,
        revokedAt: new Date().toISOString()
    };
};

// --------------------------------------------------
// PASSWORD (Firebase Identity Toolkit REST API: the same official endpoints
// the Firebase client SDK calls for reauthenticateWithCredential,
// updatePassword and sendPasswordResetEmail). The web app has no Firebase
// client SDK and no web API key, so these calls stay on the server.
// Passwords are only forwarded to Firebase: never stored, never logged.
// --------------------------------------------------

const identityToolkit = (method, body) => {
    const apiKey = process.env.FIREBASE_WEB_API_KEY;

    if (!apiKey) {
        throw new Error("FIREBASE_WEB_API_KEY is missing.");
    }

    return axios.post(
        `https://identitytoolkit.googleapis.com/v1/accounts:${method}?key=${apiKey}`,
        body,
        { timeout: 15000 }
    );
};

// Firebase error code (e.g. "INVALID_PASSWORD", "WEAK_PASSWORD : ...").
const firebaseCode = (error) =>
    String(error?.response?.data?.error?.message || "").split(" ")[0].trim();

// Change the signed-in user's password.
// 1. Reauthentication with the current password (signInWithPassword):
//    proves the person at the keyboard knows it, even with a stolen token.
// 2. accounts:update with that fresh idToken (official updatePassword).
//    Firebase then invalidates the older sessions of this account and
//    returns new tokens, so the current browser stays signed in.
const changePassword = async ({ uid, email, currentPassword, newPassword }) => {
    let session;

    try {
        session = await identityToolkit("signInWithPassword", {
            email,
            password: currentPassword,
            returnSecureToken: true
        });
    } catch (error) {
        const code = firebaseCode(error);

        if (["INVALID_PASSWORD", "INVALID_LOGIN_CREDENTIALS", "EMAIL_NOT_FOUND"].includes(code)) {
            throw Object.assign(new Error("CURRENT_PASSWORD_INVALID"), { code: "CURRENT_PASSWORD_INVALID" });
        }

        throw error;
    }

    if (session.data.localId !== uid) {
        throw Object.assign(new Error("CURRENT_PASSWORD_INVALID"), { code: "CURRENT_PASSWORD_INVALID" });
    }

    const response = await identityToolkit("update", {
        idToken: session.data.idToken,
        password: newPassword,
        returnSecureToken: true
    });

    return {
        idToken: response.data.idToken,
        refreshToken: response.data.refreshToken,
        expiresIn: response.data.expiresIn
    };
};

// Send Firebase's official password reset e-mail (sendOobCode).
// An unknown address is not an error for the caller: the answer never tells
// whether an account exists.
const sendPasswordReset = async (email) => {
    try {
        await identityToolkit("sendOobCode", {
            requestType: "PASSWORD_RESET",
            email
        });
    } catch (error) {
        // Firebase answered with a per-address refusal (unknown e-mail, quota
        // for this address...): hidden from the caller on purpose.
        if (error.response && error.response.status < 500) {
            console.error("Password reset refused by Firebase:", firebaseCode(error) || error.response.status);
            return;
        }

        throw error;
    }
};

module.exports = {
    registerUser,
    loginUser,
    getUserProfile,
    logoutUser,
    changePassword,
    sendPasswordReset,
    firebaseCode
};

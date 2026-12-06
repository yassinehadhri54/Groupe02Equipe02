const { validateShopFields } = require("../utils/validation");

const {
    registerUser,
    loginUser,
    getUserProfile,
    logoutUser,
    changePassword: changeUserPassword,
    sendPasswordReset,
    firebaseCode
} = require("../services/authService");

const MIN_PASSWORD = 8;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Register
const register = async (req, res) => {
    try {
        const {
            fullName,
            email,
            password,
            role,
            shopName,
            shopAddress,
            shopPhone,
            shopDescription
        } = req.body || {};

        if (!fullName || !email || !password || !role) {
            return res.status(400).json({
                success: false,
                message: "All fields are required."
            });
        }

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailRegex.test(email)) {
            return res.status(400).json({
                success: false,
                message: "Invalid email format."
            });
        }

        if (typeof password !== "string" || password.length < 8) {
            return res.status(400).json({
                success: false,
                message: "Password must contain at least 8 characters."
            });
        }

        if (!["student", "merchant"].includes(role)) {
            return res.status(400).json({
                success: false,
                message: "Invalid role."
            });
        }

        let shop;
        if (role === "merchant" && [shopName, shopAddress, shopPhone, shopDescription].some(value => value !== undefined)) {
            try {
                shop = validateShopFields({ name: shopName, address: shopAddress, phone: shopPhone, description: shopDescription });
            } catch (error) {
                return res.status(400).json({ success: false, message: error.message });
            }
        }

        const user = await registerUser({
            fullName,
            email,
            password,
            role,
            shop
        });

        return res.status(201).json({
            success: true,
            message: "Account created successfully.",
            user
        });

    } catch (error) {
        console.error("Register error:", error.message);

        if (error.code === "auth/email-already-exists") {
            return res.status(409).json({
                success: false,
                message: "Email already exists."
            });
        }

        if (
            error.code === "auth/invalid-email" ||
            error.code === "auth/invalid-password"
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        return res.status(500).json({
            success: false,
            message: "Registration failed."
        });
    }
};

// Login
const login = async (req, res) => {
    try {
        const { email, password } = req.body || {};

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required."
            });
        }

        const result = await loginUser({ email, password });

        return res.status(200).json({
            success: true,
            message: "Login successful.",
            user: {
                uid: result.uid,
                email: result.email,
                fullName: result.fullName,
                role: result.role,
                status: result.status
            },
            tokens: {
                idToken: result.idToken,
                refreshToken: result.refreshToken,
                expiresIn: result.expiresIn
            }
        });

    } catch (error) {
        console.error("Login error:", error.response?.data || error.message);

        const firebaseError = error.response?.data?.error?.message;

        if (firebaseError === "USER_DISABLED") {
            return res.status(403).json({
                success: false,
                message: "This account has been suspended."
            });
        }

        if (
            [
                "EMAIL_NOT_FOUND",
                "INVALID_PASSWORD",
                "INVALID_LOGIN_CREDENTIALS"
            ].includes(firebaseError)
        ) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        if (error.message === "USER_PROFILE_NOT_FOUND") {
            return res.status(404).json({
                success: false,
                message: "User profile not found."
            });
        }

        return res.status(500).json({
            success: false,
            message: "Login failed. Please try again."
        });
    }
};

// Get current user
const getMe = async (req, res) => {
    try {
        const user = await getUserProfile(req.user.uid);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User profile not found."
            });
        }

        return res.status(200).json({
            success: true,
            user
        });

    } catch (error) {
        console.error("Get profile error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Could not retrieve user profile."
        });
    }
};

// Logout
const logout = async (req, res) => {
    try {
        const result = await logoutUser(
            req.user.uid,
            req.body?.fcmToken
        );

        return res.status(200).json({
            success: true,
            message: "Logged out successfully. Sessions on all devices have been revoked.",
            data: result
        });

    } catch (error) {
        console.error("Logout error:", error.message);

        return res.status(500).json({
            success: false,
            message: "Logout failed."
        });
    }
};

// Change password (signed-in user).
// Answers never use 401 for a wrong current password: 401 means "session
// expired" to the web app, which would sign the user out.
const changePassword = async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};

    if (typeof currentPassword !== "string" || !currentPassword ||
        typeof newPassword !== "string" || !newPassword) {
        return res.status(400).json({
            success: false,
            message: "Current and new passwords are required."
        });
    }

    if (newPassword.length < MIN_PASSWORD) {
        return res.status(400).json({
            success: false,
            message: "Password must contain at least 8 characters."
        });
    }

    if (newPassword === currentPassword) {
        return res.status(400).json({
            success: false,
            message: "New password must be different from the current password."
        });
    }

    try {
        const tokens = await changeUserPassword({
            uid: req.user.uid,
            email: req.user.email,
            currentPassword,
            newPassword
        });

        return res.status(200).json({
            success: true,
            message: "Password updated successfully.",
            tokens
        });
    } catch (error) {
        const code = error.code === "CURRENT_PASSWORD_INVALID" ? error.code : firebaseCode(error);
        // Only the error code is logged, never a password.
        console.error("Change password error:", code || error.message);

        if (code === "CURRENT_PASSWORD_INVALID") {
            return res.status(400).json({
                success: false,
                message: "Current password is incorrect."
            });
        }

        if (code === "WEAK_PASSWORD") {
            return res.status(400).json({
                success: false,
                message: "Password is too weak."
            });
        }

        if (code === "TOO_MANY_ATTEMPTS_TRY_LATER") {
            return res.status(429).json({
                success: false,
                message: "Trop de tentatives. Réessayez dans quelques minutes."
            });
        }

        if (["USER_DISABLED", "TOKEN_EXPIRED", "CREDENTIAL_TOO_OLD_LOGIN_AGAIN", "USER_NOT_FOUND"].includes(code)) {
            return res.status(401).json({
                success: false,
                message: "Session expired. Please log in again."
            });
        }

        if (!error.response) {
            return res.status(503).json({
                success: false,
                message: "Le service d’authentification est momentanément indisponible. Réessayez dans un instant."
            });
        }

        return res.status(500).json({
            success: false,
            message: "Password update failed."
        });
    }
};

// Forgot password: always the same answer, whether the account exists or not.
const PASSWORD_RESET_ANSWER = "If an account exists for this address, a reset link has been sent.";

const forgotPassword = async (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";

    if (!email || !EMAIL_REGEX.test(email) || email.length > 254) {
        return res.status(400).json({
            success: false,
            message: "Invalid email format."
        });
    }

    try {
        await sendPasswordReset(email);

        return res.status(200).json({
            success: true,
            message: PASSWORD_RESET_ANSWER
        });
    } catch (error) {
        console.error("Forgot password error:", firebaseCode(error) || error.message);

        return res.status(503).json({
            success: false,
            message: "Le service d’e-mail est momentanément indisponible. Réessayez dans un instant."
        });
    }
};

module.exports = {
    register,
    login,
    getMe,
    logout,
    changePassword,
    forgotPassword
};


const express = require("express");
const router = express.Router();

const {
    register,
    login,
    getMe,
    logout,
    changePassword,
    forgotPassword
} = require("../controllers/authController");

const { verifyToken } = require("../middlewares/authMiddleware");
const { verifyRole } = require("../middlewares/roleMiddleware");

const { rateLimit } = require("../middlewares/rateLimitMiddleware");

// Public routes are limited per visitor (password guessing, account spam).
const loginLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: "Trop de tentatives de connexion. Réessayez dans quelques minutes."
});

const registerLimit = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: "Trop de créations de compte depuis cet appareil. Réessayez plus tard."
});

// Each request may send an e-mail: kept low per visitor.
const passwordResetLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: "Trop de demandes de réinitialisation. Réessayez dans quelques minutes."
});

// Guessing the current password with a stolen session is limited too.
const changePasswordLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: "Trop de tentatives de modification du mot de passe. Réessayez dans quelques minutes."
});

// Public routes
router.post("/register", registerLimit, register);
router.post("/login", loginLimit, login);
router.post("/forgot-password", passwordResetLimit, forgotPassword);

// Protected routes
router.get("/me", verifyToken, getMe);
router.post("/logout", verifyToken, logout);
router.post("/change-password", changePasswordLimit, verifyToken, changePassword);

// Temporary role testing routes
router.get("/student-area", verifyToken, verifyRole("student"), (req, res) => {
    res.status(200).json({
        success: true,
        message: "Welcome to Student Area!",
        user: req.user
    });
});

router.get("/merchant-area", verifyToken, verifyRole("merchant"), (req, res) => {
    res.status(200).json({
        success: true,
        message: "Welcome to Merchant Area!",
        user: req.user
    });
});

router.get("/admin-area", verifyToken, verifyRole("admin"), (req, res) => {
    res.status(200).json({
        success: true,
        message: "Welcome to Admin Area!",
        user: req.user
    });
});

module.exports = router;

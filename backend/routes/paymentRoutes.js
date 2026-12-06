
const express = require("express");
const router = express.Router();

const { verifyToken } = require("../middlewares/authMiddleware");
const paymentController = require("../controllers/paymentController");

// Public DHMAD notification. Signature verification protects this route.
// Keep it above router.use(verifyToken): DHMAD sends no Firebase token.
router.post("/webhook", paymentController.dhmadWebhook);

// Protect every other payment endpoint
router.use(verifyToken);

// Read-only payment mode for the authenticated student frontend
router.get("/config", paymentController.getPaymentConfig);

// Student initiates a payment
router.post("/initiate", paymentController.initiatePayment);

// Student verifies a Sandbox payment
router.post("/:id/verify", paymentController.verifyPayment);

// Student cancels a pending payment (mock: immediately;
// sandbox: only after the DHMAD checkout expired unpaid)
router.post("/:id/cancel", paymentController.cancelPayment);

// Test-only Mock confirmation
router.post("/:id/confirm-mock", paymentController.confirmMockPayment);

// Get all payments belonging to the logged-in student
router.get("/my-payments", paymentController.getMyPayments);

// Get one payment
router.get("/:id", paymentController.getPayment);

module.exports = router;

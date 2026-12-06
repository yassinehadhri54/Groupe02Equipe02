const nodemailer = require("nodemailer");

const getTransport = () => {
    const host = process.env.SMTP_HOST;
    const port = Number(process.env.SMTP_PORT);
    const user = process.env.SMTP_USER;
    const password = process.env.SMTP_PASSWORD;
    const from = process.env.SMTP_FROM;

    if (
        !host ||
        !Number.isInteger(port) ||
        port <= 0 ||
        !user ||
        !password ||
        !from
    ) {
        throw new Error("SMTP is not configured for payment receipts.");
    }

    return {
        transporter: nodemailer.createTransport({
            host,
            port,
            secure: process.env.SMTP_SECURE === "true",
            auth: { user, pass: password }
        }),
        from
    };
};

const sendPaymentReceipt = async ({ to, payment, reservation }) => {
    if (typeof to !== "string" || !to.trim()) {
        throw new Error("Student email is not available for the receipt.");
    }

    const { transporter, from } = getTransport();

    const description =
        `${reservation.quantity} x ${reservation.offerName || "offre"}`;

    await transporter.sendMail({
        from,
        to: to.trim(),
        subject: "Reçu de paiement CampusSave",
        text: [
            "Votre paiement CampusSave a été confirmé.",
            "",
            `Réservation : ${description}`,
            `Montant : ${payment.amount} TND`,
            `Référence : ${payment.paymentId}`
        ].join("\n")
    });
};

module.exports = { sendPaymentReceipt };
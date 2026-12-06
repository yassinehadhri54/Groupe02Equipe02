const mode = (process.env.PAYMENT_MODE || "mock").toLowerCase();

if (!["mock", "sandbox"].includes(mode)) {
    throw new Error("Invalid PAYMENT_MODE.");
}

const dhmadConfig = {
    mode,
    baseURL: "https://sandbox.dhmad.tn/api/v1",
    apiKey: process.env.DHMAD_API_KEY || null,
    webhookSecret: process.env.DHMAD_WEBHOOK_SECRET || null,
    redirectUrl: process.env.DHMAD_REDIRECT_URL || null
};

if (mode === "sandbox") {
    if (
        !dhmadConfig.apiKey ||
        !/^sk_sandbox_[a-f0-9]{64}$/i.test(dhmadConfig.apiKey)
    ) {
        throw new Error("A valid DHMAD Sandbox API key is required.");
    }

    if (!dhmadConfig.webhookSecret) {
        throw new Error("DHMAD webhook secret is required.");
    }

    if (!dhmadConfig.redirectUrl) {
        throw new Error("DHMAD redirect URL is required.");
    }

    let redirectUrl;
    try {
        redirectUrl = new URL(dhmadConfig.redirectUrl);
    } catch (error) {
        throw new Error("DHMAD redirect URL must be a valid URL.");
    }

    if (
        (redirectUrl.protocol !== "https:" &&
            !["localhost", "127.0.0.1"].includes(redirectUrl.hostname)) ||
        redirectUrl.username ||
        redirectUrl.password
    ) {
        throw new Error(
            "DHMAD redirect URL must use HTTPS, except for localhost."
        );
    }
}

module.exports = dhmadConfig;

require("dotenv").config();

const config = {
  botName: process.env.BOT_NAME || "MENYA",
  prefix: process.env.BOT_PREFIX || ".",
  port: Number(process.env.PORT || 3000),
  jwtSecret: process.env.JWT_SECRET,
  databaseType: process.env.DATABASE_TYPE || "sqlite",
  workerPollMs: Math.max(1000, Number(process.env.WORKER_POLL_MS || 3000)),
  maxConnectedAccounts: Math.max(1, Number(process.env.MAX_CONNECTED_ACCOUNTS || 5)),
  autoViewStatus: process.env.AUTO_VIEW_STATUS === "true",
  subscriptionPrice: Number(process.env.SUBSCRIPTION_PRICE_KES || 50),
  subscriptionDays: Number(process.env.SUBSCRIPTION_DAYS || 7),
  sessionEncryptionKey: process.env.SESSION_ENCRYPTION_KEY || "",
  mpesa: {
    env: process.env.MPESA_ENV || "sandbox",
    consumerKey: process.env.MPESA_CONSUMER_KEY,
    consumerSecret: process.env.MPESA_CONSUMER_SECRET,
    shortcode: process.env.MPESA_SHORTCODE,
    passkey: process.env.MPESA_PASSKEY,
    transactionType: process.env.MPESA_TRANSACTION_TYPE || "CustomerPayBillOnline",
    callbackUrl: process.env.MPESA_CALLBACK_URL,
    accountReference: process.env.MPESA_ACCOUNT_REFERENCE || "MENYA",
    transactionDesc: process.env.MPESA_TRANSACTION_DESC || "MENYA weekly subscription"
  }
};

function validateEncryptionKey(required = true) {
  if (!config.sessionEncryptionKey) {
    if (required) throw new Error("SESSION_ENCRYPTION_KEY must be set before MENYA starts.");
    return;
  }
  const key = config.sessionEncryptionKey;
  const decoded = /^[a-f0-9]{64}$/i.test(key) ? Buffer.from(key, "hex") : Buffer.from(key, "base64");
  if (decoded.length !== 32) throw new Error("SESSION_ENCRYPTION_KEY must encode exactly 32 bytes (64 hex characters or base64). ");
}

if (config.jwtSecret && config.jwtSecret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
if (!config.jwtSecret && process.env.NODE_ENV === "production") throw new Error("JWT_SECRET must be set in production.");
if (!["postgres", "sqlite"].includes(config.databaseType)) throw new Error("DATABASE_TYPE must be postgres or sqlite.");
if (config.databaseType === "postgres" && !process.env.DATABASE_URL) throw new Error("DATABASE_URL is required when DATABASE_TYPE=postgres.");
if (!["sandbox", "production"].includes(config.mpesa.env)) throw new Error("MPESA_ENV must be sandbox or production.");
if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error("PORT must be a valid TCP port.");
if (!Number.isInteger(config.workerPollMs) || config.workerPollMs < 1000) throw new Error("WORKER_POLL_MS must be at least 1000 milliseconds.");
if (!Number.isInteger(config.maxConnectedAccounts) || config.maxConnectedAccounts < 1) throw new Error("MAX_CONNECTED_ACCOUNTS must be a positive integer.");
if (!Number.isInteger(config.subscriptionPrice) || config.subscriptionPrice !== 50) throw new Error("SUBSCRIPTION_PRICE_KES must remain 50 for the MENYA weekly plan.");
if (!Number.isInteger(config.subscriptionDays) || config.subscriptionDays !== 7) throw new Error("SUBSCRIPTION_DAYS must remain 7 for the MENYA weekly plan.");
validateEncryptionKey(false);
config.validateEncryptionKey = validateEncryptionKey;
config.validateRuntime = () => {
  if (!config.jwtSecret || config.jwtSecret.length < 32) throw new Error("JWT_SECRET must contain at least 32 characters.");
  validateEncryptionKey(true);
};
module.exports = config;

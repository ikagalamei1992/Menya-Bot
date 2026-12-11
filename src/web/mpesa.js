
const config = require("../config");

const base = config.mpesa.env === "production"
  ? "https://api.safaricom.co.ke"
  : "https://sandbox.safaricom.co.ke";

async function darajaFetch(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(20_000)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.errorMessage ||
      data.error_description ||
      `Daraja request failed (${response.status}).`
    );
  }

  return data;
}

async function accessToken() {
  const { consumerKey, consumerSecret } = config.mpesa;

  if (!consumerKey || !consumerSecret) {
    throw new Error("M-Pesa Daraja credentials are not configured.");
  }

  const basic = Buffer.from(
    `${consumerKey}:${consumerSecret}`
  ).toString("base64");

  const data = await darajaFetch(
    `${base}/oauth/v1/generate?grant_type=client_credentials`,
    {
      headers: { Authorization: `Basic ${basic}` }
    }
  );

  if (!data.access_token) {
    throw new Error(
      data.errorMessage || "Unable to authenticate with Daraja."
    );
  }

  return data.access_token;
}

function timestamp() {
  // Daraja STK timestamps are expressed in East Africa Time,
  // regardless of the host timezone.
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map(part => [part.type, part.value])
  );

  return `${values.year}${values.month}${values.day}${values.hour}${values.minute}${values.second}`;
}

function normalizePhone(value) {
  const input = String(value || "").trim();

  if (!/^\+?[\d\s()-]+$/.test(input)) {
    throw new Error(
      "Enter a valid Kenyan M-Pesa number, e.g. 0712345678."
    );
  }

  let p = input.replace(/\D/g, "");

  if (p.startsWith("0")) {
    p = "254" + p.slice(1);
  }

  if (p.startsWith("7") || p.startsWith("1")) {
    p = "254" + p;
  }

  if (!/^254[17]\d{8}$/.test(p)) {
    throw new Error(
      "Enter a valid Kenyan M-Pesa number, e.g. 0712345678."
    );
  }

  return p;
}

function credentials() {
  const { shortcode, passkey } = config.mpesa;

  if (!shortcode || !passkey) {
    throw new Error(
      "M-Pesa shortcode and passkey must be configured."
    );
  }

  return { shortcode, passkey };
}

async function initiate(phoneInput, amount) {
  const phone = normalizePhone(phoneInput);
  const { shortcode, passkey } = credentials();

  const {
    transactionType,
    callbackUrl,
    accountReference,
    transactionDesc
  } = config.mpesa;

  if (!callbackUrl || !/^https:\/\//i.test(callbackUrl)) {
    throw new Error(
      "Set a public HTTPS M-Pesa callback URL in Render."
    );
  }

  const token = await accessToken();
  const time = timestamp();

  const password = Buffer.from(
    `${shortcode}${passkey}${time}`
  ).toString("base64");

  const data = await darajaFetch(
    `${base}/mpesa/stkpush/v1/processrequest`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: time,
        TransactionType: transactionType,
        Amount: Math.max(1, Math.round(amount)),
        PartyA: phone,
        PartyB: shortcode,
        PhoneNumber: phone,
        CallBackURL: callbackUrl,
        AccountReference: accountReference,
        TransactionDesc: transactionDesc
      })
    }
  );

  if (data.ResponseCode !== "0" || !data.CheckoutRequestID) {
    throw new Error(
      data.errorMessage ||
      data.ResponseDescription ||
      "STK Push request failed."
    );
  }

  return { ...data, phone };
}

async function query(checkoutRequestId) {
  const { shortcode, passkey } = credentials();

  const token = await accessToken();
  const time = timestamp();

  const password = Buffer.from(
    `${shortcode}${passkey}${time}`
  ).toString("base64");

  const data = await darajaFetch(
    `${base}/mpesa/stkpushquery/v1/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: time,
        CheckoutRequestID: checkoutRequestId
      })
    }
  );

  return data;
}

module.exports = {
  initiate,
  query,
  normalizePhone
};

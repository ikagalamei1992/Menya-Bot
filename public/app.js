let token = localStorage.getItem("menya_token");
let paymentTimer = null;
let connectionTimer = null;

const notice = document.getElementById("notice");
const connectionNotice = document.getElementById("connectionNotice");
const paymentStatus = document.getElementById("paymentStatus");
const disconnectButton = document.getElementById("disconnect");
const paymentForm = document.getElementById("pay");
const paymentSection = document.getElementById("paymentSection");

function msg(value) {
  const target = token && connectionNotice ? connectionNotice : notice;
  target.textContent = value;
}

function stopPaymentPolling() {
  if (paymentTimer) clearInterval(paymentTimer);
  paymentTimer = null;
}

function stopConnectionPolling() {
  if (connectionTimer) clearInterval(connectionTimer);
  connectionTimer = null;
}

function clearSession() {
  stopPaymentPolling();
  stopConnectionPolling();

  token = null;
  localStorage.removeItem("menya_token");

  document.getElementById("admin").classList.add("hidden");
  document.getElementById("adminStats").textContent = "";
  document.getElementById("adminUsers").replaceChildren();
  document.getElementById("adminPayments").textContent = "";
  document.getElementById("account").classList.add("hidden");
  document.getElementById("connection").replaceChildren();
  document.getElementById("statuses").textContent =
    "Sign in to view status activity.";
  document.getElementById("accountInfo").textContent = "";

  if (connectionNotice) connectionNotice.textContent = "";
  if (disconnectButton) disconnectButton.classList.add("hidden");
  if (paymentSection) paymentSection.classList.remove("hidden");
  if (paymentStatus) paymentStatus.textContent = "";

  showAccount();
}

async function api(url, body) {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 401 && token) {
    clearSession();
    msg("Your session has expired. Please sign in again.");
    throw new Error("Your session has expired. Please sign in again.");
  }

  if (!response.ok) {
    throw new Error(data.error || "Request failed.");
  }

  return data;
}

function showAccount() {
  const account = document.getElementById("account");
  const admin = document.getElementById("admin");
  const loginCard = document.getElementById("register").closest(".card");

  loginCard.classList.toggle("hidden", !!token);

  if (!token) {
    account.classList.add("hidden");
    admin.classList.add("hidden");

    if (disconnectButton) {
      disconnectButton.classList.add("hidden");
    }

    if (paymentSection) {
      paymentSection.classList.remove("hidden");
    }

    return;
  }

  // Wait for /api/me to identify the role before displaying a dashboard.
  account.classList.add("hidden");
  admin.classList.add("hidden");
  refresh();
}

async function refresh() {
  if (!token) return;

  try {
    const data = await api("/api/me");
    const isAdmin = data.role === "admin";

    if (paymentSection) {
      paymentSection.classList.toggle("hidden", isAdmin);
    }

    if (isAdmin) {
      document.getElementById("accountInfo").textContent =
        `Administrator access: FREE | WhatsApp: ${data.whatsapp?.status || "not connected"}`;

      if (paymentStatus) {
        paymentStatus.textContent =
          "Administrator account — no subscription payment required.";
      }

      stopPaymentPolling();
    } else {
      document.getElementById("accountInfo").textContent =
        `Subscription: ${data.subscription?.status || "inactive"} | Expires: ${data.subscription?.expiresAt || "—"} | WhatsApp: ${data.whatsapp?.status || "not connected"}`;
    }

    // Admins see their user/account controls and the admin panel.
    document.getElementById("account").classList.remove("hidden");
    document.getElementById("admin").classList.toggle("hidden", !isAdmin);

    const statuses = await api("/api/statuses");

    document.getElementById("statuses").textContent =
      statuses.statuses.map(item =>
        `${item.contact || "Unknown contact"} | ${item.type} | ${item.viewed ? "Viewed" : "Detected"} | ${item.timestamp || ""}`
      ).join("\n") || "No status activity yet.";

    document.getElementById("statuses").style.whiteSpace = "pre-wrap";

    if (isAdmin) {
      await loadAdmin();
    }

    const request = await recoverConnection();

    if (disconnectButton) {
      const connected = [
        "connected",
        "connecting",
        "reconnecting",
        "disconnect_requested"
      ].includes(data.whatsapp?.status);

      const requestInProgress = [
        "queued",
        "connecting",
        "awaiting_scan",
        "awaiting_pairing",
        "disconnect_requested"
      ].includes(request?.status);

      disconnectButton.classList.toggle(
        "hidden",
        !connected && !requestInProgress
      );
    }

    if (!isAdmin) {
      await refreshPayment();
    }
  } catch (error) {
    if (token) msg(error.message);
  }
}

async function loadAdmin() {
  try {
    const [overview, users, payments] = await Promise.all([
      api("/api/admin/overview"),
      api("/api/admin/users"),
      api("/api/admin/payments")
    ]);

    let workerStatus = "Unavailable";

    try {
      const response = await fetch("/health", { cache: "no-store" });
      const health = await response.json().catch(() => ({}));

      workerStatus =
        response.ok &&
        health.ok &&
        health.worker?.running &&
        health.worker?.healthy
          ? "Running and healthy"
          : "Not healthy";
    } catch {
      workerStatus = "Unavailable";
    }

    document.getElementById("adminStats").textContent =
      `Bot worker: ${workerStatus} | Users: ${overview.users} | Active subscriptions: ${overview.activeSubscriptions} | Paid: KSh ${overview.paidKes} | Pending payments: ${overview.pendingPayments} | Connected WhatsApp: ${overview.connectedAccounts}`;

    const userHost = document.getElementById("adminUsers");
    userHost.replaceChildren();

    if (!users.users.length) {
      userHost.textContent = "No customers yet.";
    }

    for (const user of users.users) {
      const row = document.createElement("div");

      row.style.cssText =
        "display:flex;gap:10px;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid #28533d";

      const label = document.createElement("span");

      label.textContent =
        `${user.id}. ${user.email} | ${user.subscription_status || "no subscription"} | WhatsApp: ${user.whatsapp_status || "none"}`;

      row.append(label);

      if (["connected", "connecting", "reconnecting"].includes(user.whatsapp_status)) {
        const button = document.createElement("button");

        button.textContent = "Disconnect";
        button.style.width = "auto";
        button.style.marginTop = "0";

        button.onclick = async () => {
          button.disabled = true;

          try {
            await api(
              `/api/admin/users/${encodeURIComponent(user.id)}/disconnect`,
              {}
            );

            msg("Disconnect request queued.");
            await loadAdmin();
          } catch (error) {
            msg(error.message);
            button.disabled = false;
          }
        };

        row.append(button);
      }

      userHost.append(row);
    }

    const paymentHost = document.getElementById("adminPayments");

    paymentHost.textContent =
      payments.payments.map(item =>
        `${item.email || "Unknown"} | KSh ${item.amount} | ${item.status} | ${item.mpesa_receipt || "no receipt"}`
      ).join("\n") || "No payments yet.";

    paymentHost.style.whiteSpace = "pre-wrap";
  } catch (error) {
    document.getElementById("adminStats").textContent =
      `Administrator data could not be loaded: ${error.message}`;
  }
}

for (const id of ["register", "login"]) {
  document.getElementById(id).onsubmit = async event => {
    event.preventDefault();

    const button = event.submitter;
    if (button) button.disabled = true;

    try {
      const form = Object.fromEntries(new FormData(event.target));

      const data = await api(
        `/api/${id === "register" ? "register" : "login"}`,
        form
      );

      token = data.token;
      localStorage.setItem("menya_token", token);

      msg(data.message || "Signed in.");
      showAccount();
    } catch (error) {
      msg(error.message);
    } finally {
      if (button) button.disabled = false;
    }
  };
}

if (paymentForm) {
  paymentForm.onsubmit = async event => {
    event.preventDefault();

    const button = event.submitter;
    if (button) button.disabled = true;

    try {
      paymentStatus.textContent = "Sending STK Push…";

      const data = await api("/api/payments/mpesa/stk", {
        phone: new FormData(event.target).get("phone")
      });

      paymentStatus.textContent =
        data.message || "Payment request sent. Waiting for confirmation.";

      startPaymentPolling();
    } catch (error) {
      paymentStatus.textContent =
        `Payment could not be started: ${error.message}`;
    } finally {
      if (button) button.disabled = false;
    }
  };
}

async function refreshPayment() {
  if (!token) return;

  const button = document.getElementById("paymentRefresh");
  if (button) button.disabled = true;

  try {
    const data = await api("/api/payments/latest");

    if (!data.payment) {
      paymentStatus.textContent = "No payment record yet.";
      stopPaymentPolling();
      return;
    }

    const payment = data.payment;

    const labels = {
      pending: "Payment pending — waiting for Safaricom verification.",
      paid: `Payment successful — KSh ${payment.amount}${payment.receipt ? ` | Receipt: ${payment.receipt}` : ""}.`,
      failed: "Payment failed. You can try again.",
      review: "Payment requires administrator review. Your subscription has not been activated."
    };

    paymentStatus.textContent =
      labels[payment.status] || `Payment status: ${payment.status}`;

    if (payment.status !== "pending") {
      stopPaymentPolling();
    } else if (!paymentTimer) {
      startPaymentPolling();
    }
  } catch (error) {
    paymentStatus.textContent = error.message;
  } finally {
    if (button) button.disabled = false;
  }
}

function startPaymentPolling() {
  stopPaymentPolling();

  let attempts = 0;

  paymentTimer = setInterval(async () => {
    attempts++;

    await refreshPayment();

    if (attempts >= 40) {
      stopPaymentPolling();

      if (paymentStatus.textContent.includes("pending")) {
        paymentStatus.textContent +=
          " Still pending. Use Refresh payment status to check again.";
      }
    }
  }, 5000);
}

document.getElementById("paymentRefresh").onclick = refreshPayment;

document.getElementById("connect").onsubmit = async event => {
  event.preventDefault();

  const button = event.submitter;
  const originalLabel = button?.textContent;

  if (button) {
    button.disabled = true;
    button.textContent = "Starting…";
  }

  msg("Requesting WhatsApp pairing code…");

  try {
    const data = await api("/api/connect", {
      phone: new FormData(event.target).get("phone")
    });

    msg(data.message || "Request queued. Waiting for pairing details.");
    watchConnection(data.requestId);
  } catch (error) {
    msg(error.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalLabel || "Start connection";
    }
  }
};

function renderConnection(data) {
  const host = document.getElementById("connection");
  host.replaceChildren();

  if (data.qr) {
    const image = document.createElement("img");
    image.className = "qr";
    image.alt = "WhatsApp QR code";
    image.src = data.qr;
    host.append(image);
  }

  if (data.pairingCode) {
    const text = document.createElement("p");
    text.textContent = `Pairing code: ${data.pairingCode}`;
    host.append(text);
  }

  if (data.error) {
    const error = document.createElement("p");
    error.textContent = data.error;
    host.append(error);
  }

  if (["connected", "failed", "disconnect_requested"].includes(data.status)) {
    msg(`Connection: ${data.status}${data.error ? ` — ${data.error}` : ""}`);
  }
}

async function watchConnection(id) {
  stopConnectionPolling();

  let attempts = 0;
  let checking = false;

  const check = async () => {
    if (checking || !token) return;

    checking = true;
    attempts++;

    try {
      const data = await api(`/api/connect/${encodeURIComponent(id)}`);

      renderConnection(data);

      if (
        ["connected", "failed", "disconnect_requested"].includes(data.status) ||
        attempts >= 60
      ) {
        stopConnectionPolling();
        await refresh();
      }
    } catch (error) {
      msg(error.message);
      stopConnectionPolling();
    } finally {
      checking = false;
    }
  };

  await check();

  if (attempts < 60 && token) {
    connectionTimer = setInterval(check, 3000);
  }
}

async function recoverConnection() {
  try {
    const data = await api("/api/connect/latest");

    if (!data.request) return null;

    if (
      ["queued", "connecting", "awaiting_scan", "awaiting_pairing"].includes(
        data.request.status
      )
    ) {
      renderConnection(data.request);
      watchConnection(data.request.id);
    } else {
      renderConnection(data.request);
    }

    return data.request;
  } catch (error) {
    if (token) msg(error.message);
    return null;
  }
}

if (disconnectButton) {
  disconnectButton.onclick = async () => {
    disconnectButton.disabled = true;

    try {
      const data = await api("/api/disconnect", {});

      stopConnectionPolling();
      msg(data.message || "Disconnect request submitted.");
      await refresh();
    } catch (error) {
      msg(error.message);
    } finally {
      disconnectButton.disabled = false;
    }
  };
}

document.getElementById("refresh").onclick = refresh;

document.getElementById("logout").onclick = () => {
  clearSession();
  msg("Signed out.");
};

showAccount();

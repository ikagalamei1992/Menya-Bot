let token = localStorage.getItem("menya_token");
let paymentTimer = null;
let connectionTimer = null;
const notice = document.getElementById("notice");
const paymentStatus = document.getElementById("paymentStatus");
function msg(value) { notice.textContent = value; }
async function api(url, body) {
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function showAccount() {
  document.getElementById("account").classList.toggle("hidden", !token);
  document.getElementById("register").closest(".card").classList.toggle("hidden", !!token);
  if (token) refresh();
}
async function refresh() {
  try {
    const data = await api("/api/me");
    document.getElementById("accountInfo").textContent = `Subscription: ${data.subscription?.status || "inactive"} | Expires: ${data.subscription?.expiresAt || "—"} | WhatsApp: ${data.whatsapp?.status || "not connected"}`;
    document.getElementById("admin").classList.toggle("hidden", data.role !== "admin");
    const statuses = await api("/api/statuses");
    document.getElementById("statuses").textContent = statuses.statuses.map(item => `${item.contact || "Unknown contact"} | ${item.type} | ${item.viewed ? "Viewed" : "Detected"} | ${item.timestamp || ""}`).join("\n") || "No status activity yet.";
    document.getElementById("statuses").style.whiteSpace = "pre-wrap";
    if (data.role === "admin") await loadAdmin();
    await recoverConnection();
    await refreshPayment();
  } catch (error) { msg(error.message); }
}
async function loadAdmin() {
  try {
    const [overview, users, payments] = await Promise.all([api("/api/admin/overview"), api("/api/admin/users"), api("/api/admin/payments")]);
    document.getElementById("adminStats").textContent = `Users: ${overview.users} | Active subscriptions: ${overview.activeSubscriptions} | Paid: KSh ${overview.paidKes} | Pending payments: ${overview.pendingPayments} | Connected WhatsApp: ${overview.connectedAccounts}`;
    const userHost = document.getElementById("adminUsers"); userHost.replaceChildren();
    if (!users.users.length) userHost.textContent = "No customers yet.";
    for (const user of users.users) {
      const row = document.createElement("div"); row.style.cssText = "display:flex;gap:10px;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid #28533d";
      const label = document.createElement("span"); label.textContent = `${user.id}. ${user.email} | ${user.subscription_status || "no subscription"} | WhatsApp: ${user.whatsapp_status || "none"}`; row.append(label);
      if (["connected", "reconnecting"].includes(user.whatsapp_status)) {
        const button = document.createElement("button"); button.textContent = "Disconnect"; button.style.width = "auto"; button.style.marginTop = "0";
        button.onclick = async () => { try { await api(`/api/admin/users/${encodeURIComponent(user.id)}/disconnect`, {}); msg("Disconnect request queued."); } catch (error) { msg(error.message); } };
        row.append(button);
      }
      userHost.append(row);
    }
    const paymentHost = document.getElementById("adminPayments");
    paymentHost.textContent = payments.payments.map(item => `${item.email || "Unknown"} | KSh ${item.amount} | ${item.status} | ${item.mpesa_receipt || "no receipt"}`).join("\n") || "No payments yet.";
    paymentHost.style.whiteSpace = "pre-wrap";
  } catch (error) { document.getElementById("adminStats").textContent = error.message; }
}
for (const id of ["register", "login"]) {
  document.getElementById(id).onsubmit = async event => {
    event.preventDefault();
    const button = event.submitter; if (button) button.disabled = true;
    try {
      const form = Object.fromEntries(new FormData(event.target));
      const data = await api(`/api/${id === "register" ? "register" : "login"}`, form);
      token = data.token; localStorage.setItem("menya_token", token); msg(data.message || "Signed in."); showAccount();
    } catch (error) { msg(error.message); }
    finally { if (button) button.disabled = false; }
  };
}
document.getElementById("pay").onsubmit = async event => {
  event.preventDefault();
  const button = event.submitter; if (button) button.disabled = true;
  try {
    paymentStatus.textContent = "Sending STK Push…";
    const data = await api("/api/payments/mpesa/stk", { phone: new FormData(event.target).get("phone") });
    paymentStatus.textContent = data.message || "Payment request sent. Waiting for confirmation.";
    startPaymentPolling();
  } catch (error) { paymentStatus.textContent = `Payment could not be started: ${error.message}`; }
  finally { if (button) button.disabled = false; }
};
async function refreshPayment() {
  if (!token) return;
  try {
    const data = await api("/api/payments/latest");
    if (!data.payment) { paymentStatus.textContent = "No payment record yet."; return; }
    const payment = data.payment;
    const labels = { pending: "Payment pending — waiting for Safaricom verification.", paid: `Payment successful — KSh ${payment.amount}${payment.receipt ? ` | Receipt: ${payment.receipt}` : ""}.`, failed: "Payment failed. You can try again.", review: "Payment requires administrator review. Your subscription has not been activated." };
    paymentStatus.textContent = labels[payment.status] || `Payment status: ${payment.status}`;
    if (payment.status !== "pending") stopPaymentPolling();
    else if (!paymentTimer) startPaymentPolling();
  } catch (error) { paymentStatus.textContent = error.message; }
}
function startPaymentPolling() {
  stopPaymentPolling(); let attempts = 0;
  paymentTimer = setInterval(async () => {
    attempts++; await refreshPayment();
    if (attempts >= 40) { stopPaymentPolling(); if (paymentStatus.textContent.includes("pending")) paymentStatus.textContent += " Still pending. Use Refresh payment status to check again."; }
  }, 5000);
}
function stopPaymentPolling() { if (paymentTimer) clearInterval(paymentTimer); paymentTimer = null; }
document.getElementById("paymentRefresh").onclick = refreshPayment;

document.getElementById("connect").onsubmit = async event => {
  event.preventDefault(); const button = event.submitter; if (button) button.disabled = true;
  try {
    const data = await api("/api/connect", { phone: new FormData(event.target).get("phone") });
    msg(data.message); watchConnection(data.requestId);
  } catch (error) { msg(error.message); }
  finally { if (button) button.disabled = false; }
};
function renderConnection(data) {
  const host = document.getElementById("connection"); host.replaceChildren();
  if (data.qr) { const image = document.createElement("img"); image.className = "qr"; image.alt = "WhatsApp QR code"; image.src = data.qr; host.append(image); }
  if (data.pairingCode) { const text = document.createElement("p"); text.textContent = `Pairing code: ${data.pairingCode}`; host.append(text); }
  if (data.error) { const error = document.createElement("p"); error.textContent = data.error; host.append(error); }
  if (["connected", "failed"].includes(data.status)) msg(`Connection: ${data.status}${data.error ? ` — ${data.error}` : ""}`);
}
async function watchConnection(id) {
  if (connectionTimer) clearInterval(connectionTimer);
  let attempts = 0;
  const check = async () => {
    attempts++;
    try { const data = await api(`/api/connect/${encodeURIComponent(id)}`); renderConnection(data); if (["connected", "failed"].includes(data.status) || attempts >= 60) { clearInterval(connectionTimer); connectionTimer = null; await refresh(); } }
    catch (error) { msg(error.message); clearInterval(connectionTimer); connectionTimer = null; }
  };
  await check();
  if (attempts < 60) connectionTimer = setInterval(check, 3000);
}
async function recoverConnection() {
  try {
    const data = await api("/api/connect/latest");
    if (data.request && ["queued", "connecting", "awaiting_scan", "awaiting_pairing"].includes(data.request.status)) {
      renderConnection(data.request); watchConnection(data.request.id);
    } else if (data.request && ["connected", "failed"].includes(data.request.status)) renderConnection(data.request);
  } catch (_) { /* Account refresh remains usable if no connection request exists. */ }
}
document.getElementById("refresh").onclick = refresh;
document.getElementById("logout").onclick = () => { stopPaymentPolling(); if (connectionTimer) clearInterval(connectionTimer); token = null; localStorage.removeItem("menya_token"); showAccount(); msg("Signed out."); };
showAccount();

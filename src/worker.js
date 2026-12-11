
require("dotenv").config();

const db = require("./database");
const config = require("./config");
const {
  startSession,
  stopSession,
  stopAllSessions
} = require("./whatsapp/manager");
const mpesa = require("./web/mpesa");
const crypto = require("crypto");

const workerToken = crypto.randomUUID();

let leaseTimer = null;
let timer = null;
let polling = false;
let stopping = false;
let pollPromise = null;
let lastPaymentReconcile = 0;
let startPromise = null;
let stopPromise = null;
let leaseOwned = false;

const health = {
  running: false,
  lastPollAt: null,
  lastError: null
};

// Administrators have permanent free access.
async function isAdministrator(userId) {
  const user = await db("users")
    .where({ id: userId })
    .select("role")
    .first();

  return user?.role === "admin";
}

async function acquireWorkerLease() {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + 45_000);

  await db.transaction(async trx => {
    const row = await trx("worker_leases")
      .where({ id: 1 })
      .forUpdate()
      .first();

    if (!row) {
      throw new Error(
        "Worker lease row is missing. Run database migrations first."
      );
    }

    if (
      row.owner_token &&
      row.owner_token !== workerToken &&
      row.lease_until &&
      new Date(row.lease_until) > now
    ) {
      throw new Error(
        "Another MENYA worker is already active for this database."
      );
    }

    await trx("worker_leases")
      .where({ id: 1 })
      .update({
        owner_token: workerToken,
        lease_until: leaseUntil,
        updated_at: now
      });
  });

  leaseOwned = true;
}

async function acquireWorkerLeaseWithRetry() {
  while (!stopping) {
    try {
      await acquireWorkerLease();

      console.log("MENYA worker lease acquired.");
      return;
    } catch (err) {
      if (
        err.message !==
        "Another MENYA worker is already active for this database."
      ) {
        throw err;
      }

      console.log(
        "MENYA worker lease is occupied. Retrying in 5 seconds."
      );
    }

    if (!stopping) {
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }

  throw new Error(
    "MENYA worker stopped while waiting for its lease."
  );
}

async function renewWorkerLease() {
  const now = new Date();

  const changed = await db("worker_leases")
    .where({
      id: 1,
      owner_token: workerToken
    })
    .update({
      lease_until: new Date(now.getTime() + 45_000),
      updated_at: now
    });

  if (Number(changed) !== 1) {
    throw new Error(
      "MENYA worker lease was lost; this worker must stop."
    );
  }
}

async function releaseWorkerLease() {
  if (!leaseOwned) return;

  await db("worker_leases")
    .where({
      id: 1,
      owner_token: workerToken
    })
    .update({
      owner_token: null,
      lease_until: null,
      updated_at: new Date()
    });

  leaseOwned = false;
}

async function restoreSessions() {
  const active = await db("whatsapp_accounts")
    .whereIn("status", [
      "connected",
      "connecting",
      "reconnecting"
    ]);

  for (const account of active) {
    const admin = await isAdministrator(account.user_id);

    if (!admin) {
      const subscription = await db("subscriptions")
        .where({ user_id: account.user_id })
        .first();

      if (
        subscription?.status !== "active" ||
        !subscription.expires_at ||
        new Date(subscription.expires_at) <= new Date()
      ) {
        await db("whatsapp_accounts")
          .where({ id: account.id })
          .update({
            status: "disconnect_requested",
            updated_at: new Date()
          });

        continue;
      }
    }

    try {
      const pendingRequest = account.status === "connecting"
        ? await db("connection_requests")
            .where({ user_id: account.user_id })
            .whereIn("status", [
              "connecting",
              "awaiting_scan",
              "awaiting_pairing"
            ])
            .orderBy("id", "desc")
            .first()
        : null;

      await startSession({
        userId: account.user_id,
        requestId: pendingRequest?.id || null,
        phone: pendingRequest?.phone || null
      });
    } catch (err) {
      console.error(
        `MENYA session restore failed for customer ${account.user_id}:`,
        err.message
      );
    }
  }

  const cutoff = new Date(
    Date.now() - 15 * 60 * 1000
  );

  const interrupted = await db("connection_requests")
    .whereIn("status", [
      "connecting",
      "awaiting_scan",
      "awaiting_pairing"
    ])
    .where("created_at", ">", cutoff);

  for (const request of interrupted) {
    const account = await db("whatsapp_accounts")
      .where({ user_id: request.user_id })
      .first();

    if (
      account &&
      ["connected", "connecting", "reconnecting"].includes(account.status)
    ) {
      continue;
    }

    const admin = await isAdministrator(request.user_id);

    if (!admin) {
      const subscription = await db("subscriptions")
        .where({ user_id: request.user_id })
        .first();

      if (
        subscription?.status !== "active" ||
        !subscription.expires_at ||
        new Date(subscription.expires_at) <= new Date()
      ) {
        continue;
      }
    }

    try {
      await startSession({
        userId: request.user_id,
        requestId: request.id,
        phone: request.phone
      });
    } catch (err) {
      await db("connection_requests")
        .where({ id: request.id })
        .update({
          status: "failed",
          error: "Connection could not be restored. Start a new request.",
          updated_at: new Date()
        });
    }
  }
}

async function reconcilePendingPayments() {
  const nowMs = Date.now();

  if (nowMs - lastPaymentReconcile < 30_000) {
    return;
  }

  lastPaymentReconcile = nowMs;

  const pending = await db("payments")
    .where({ status: "pending" })
    .whereNotNull("callback_json")
    .orderBy("id")
    .limit(10);

  for (const payment of pending) {
    try {
      const callback = JSON.parse(payment.callback_json);
      const stk = callback?.Body?.stkCallback;
      const items = stk?.CallbackMetadata?.Item || [];

      const meta = Object.fromEntries(
        items.map(item => [item.Name, item.Value])
      );

      const receipt = String(meta.MpesaReceiptNumber || "");
      const callbackPhone = String(meta.PhoneNumber || "");

      if (
        Number(meta.Amount) !== Number(payment.amount) ||
        !receipt ||
        callbackPhone !== String(payment.phone)
      ) {
        await db("payments")
          .where({
            id: payment.id,
            status: "pending"
          })
          .update({
            status: "review",
            query_result_code: "callback_mismatch"
          });

        continue;
      }

      const result = await mpesa.query(
        payment.checkout_request_id
      );

      if (String(result.ResultCode) !== "0") {
        await db("payments")
          .where({
            id: payment.id,
            status: "pending"
          })
          .update({
            query_result_code: String(
              result.ResultCode ?? "unknown"
            )
          });

        continue;
      }

      await db.transaction(async trx => {
        const current = await trx("payments")
          .where({ id: payment.id })
          .forUpdate()
          .first();

        if (!current || current.status !== "pending") {
          return;
        }

        const now = new Date();

        const changed = await trx("payments")
          .where({
            id: payment.id,
            status: "pending"
          })
          .update({
            status: "paid",
            mpesa_receipt: receipt,
            query_result_code: "0",
            verified_at: now,
            paid_at: now
          });

        if (Number(changed) > 0) {
          const sub = await trx("subscriptions")
            .where({ user_id: payment.user_id })
            .forUpdate()
            .first();

          const expiry =
            sub?.expires_at &&
            new Date(sub.expires_at) > now
              ? new Date(sub.expires_at)
              : now;

          expiry.setDate(
            expiry.getDate() + config.subscriptionDays
          );

          if (sub) {
            await trx("subscriptions")
              .where({ user_id: payment.user_id })
              .update({
                status: "active",
                expires_at: expiry,
                updated_at: now
              });
          } else {
            await trx("subscriptions").insert({
              user_id: payment.user_id,
              status: "active",
              expires_at: expiry,
              updated_at: now
            });
          }
        }
      });
    } catch (err) {
      console.error(
        `MENYA payment reconciliation failed for payment ${payment.id}:`,
        err.message
      );
    }
  }
}

async function poll() {
  if (polling || stopping) {
    return;
  }

  polling = true;

  pollPromise = (async () => {
    await renewWorkerLease();
    await reconcilePendingPayments();

    const expired = await db("subscriptions")
      .where("status", "active")
      .where("expires_at", "<=", new Date())
      .select("user_id");

    for (const row of expired) {
      // Never expire or disconnect an administrator.
      if (await isAdministrator(row.user_id)) {
        continue;
      }

      await db("subscriptions")
        .where({
          user_id: row.user_id,
          status: "active"
        })
        .update({
          status: "expired",
          updated_at: new Date()
        });

      await db("whatsapp_accounts")
        .where({ user_id: row.user_id })
        .update({
          status: "disconnect_requested",
          updated_at: new Date()
        });
    }

    const cancelledRequests = await db("connection_requests")
      .where({ status: "disconnect_requested" });

    for (const request of cancelledRequests) {
      await stopSession(
        `user-${request.user_id}`,
        { logout: true }
      );

      await db("connection_requests")
        .where({
          id: request.id,
          status: "disconnect_requested"
        })
        .update({
          status: "failed",
          qr_data: null,
          pairing_code: null,
          error: "Connection cancelled.",
          updated_at: new Date()
        });
    }

    const disconnects = await db("whatsapp_accounts")
      .where({ status: "disconnect_requested" });

    for (const account of disconnects) {
      await stopSession(
        account.session_key || `user-${account.user_id}`,
        { logout: true }
      );

      await db("whatsapp_accounts")
        .where({ id: account.id })
        .update({
          status: "disconnected",
          updated_at: new Date()
        });
    }

    const staleCutoff = new Date(
      Date.now() - 15 * 60 * 1000
    );

    const staleRequests = await db("connection_requests")
      .whereIn("status", [
        "connecting",
        "awaiting_scan",
        "awaiting_pairing"
      ])
      .where("created_at", "<=", staleCutoff);

    for (const request of staleRequests) {
      const account = await db("whatsapp_accounts")
        .where({
          user_id: request.user_id,
          status: "connected"
        })
        .first();

      if (!account) {
        await stopSession(
          `user-${request.user_id}`,
          { logout: true }
        );
      }

      await db("connection_requests")
        .where({ id: request.id })
        .update({
          status: "failed",
          error: "Connection request expired. Please start again.",
          qr_data: null,
          pairing_code: null,
          updated_at: new Date()
        });
    }

    const queued = await db("connection_requests")
      .where({ status: "queued" })
      .orderBy("id")
      .limit(10);

    for (const request of queued) {
      const admin = await isAdministrator(request.user_id);

      if (!admin) {
        const subscription = await db("subscriptions")
          .where({ user_id: request.user_id })
          .first();

        if (
          subscription?.status !== "active" ||
          !subscription.expires_at ||
          new Date(subscription.expires_at) <= new Date()
        ) {
          await db("connection_requests")
            .where({ id: request.id })
            .update({
              status: "failed",
              error: "An active subscription is required.",
              updated_at: new Date()
            });

          continue;
        }
      }

      const existing = await db("whatsapp_accounts")
        .where({ user_id: request.user_id })
        .whereIn("status", [
          "connected",
          "connecting",
          "reconnecting",
          "disconnect_requested"
        ])
        .first();

      if (existing) {
        await db("connection_requests")
          .where({ id: request.id })
          .update({
            status: "failed",
            error: "This customer already has a WhatsApp account connected.",
            updated_at: new Date()
          });

        continue;
      }

      const accountCount = await db("whatsapp_accounts")
        .whereIn("status", [
          "connected",
          "connecting",
          "reconnecting"
        ])
        .count({ total: "*" })
        .first();

      const requestCount = await db("connection_requests")
        .whereIn("status", [
          "connecting",
          "awaiting_scan",
          "awaiting_pairing"
        ])
        .count({ total: "*" })
        .first();

      if (
        Number(accountCount.total) +
        Number(requestCount.total) >=
        config.maxConnectedAccounts
      ) {
        await db("connection_requests")
          .where({ id: request.id })
          .update({
            status: "failed",
            error: "Service is at account capacity. Please try later.",
            updated_at: new Date()
          });

        continue;
      }

      const claimed = await db("connection_requests")
        .where({
          id: request.id,
          status: "queued"
        })
        .update({
          status: "connecting",
          updated_at: new Date()
        });

      if (!claimed) {
        continue;
      }

      try {
        await startSession({
          userId: request.user_id,
          requestId: request.id,
          phone: request.phone
        });
      } catch (err) {
        await db("connection_requests")
          .where({ id: request.id })
          .update({
            status: "failed",
            error: "Unable to start WhatsApp. Please try again.",
            updated_at: new Date()
          });
      }
    }

    health.lastPollAt = new Date().toISOString();
    health.lastError = null;
  })();

  try {
    await pollPromise;
  } catch (err) {
    health.lastError = err.message;
    throw err;
  } finally {
    polling = false;
    pollPromise = null;
  }
}

async function startWorker({ migrate = true } = {}) {
  if (health.running) {
    return health;
  }

  if (startPromise) {
    return startPromise;
  }

  if (stopping) {
    throw new Error("MENYA worker is stopping.");
  }

  startPromise = (async () => {
    try {
      config.validateRuntime();

      if (migrate) {
        await db.migrate.latest();
      }

      await acquireWorkerLeaseWithRetry();

      if (stopping) {
        throw new Error("MENYA worker stopped during startup.");
      }

      leaseTimer = setInterval(() => {
        renewWorkerLease().catch(err => {
          health.lastError = err.message;

          console.error(
            "MENYA worker lease failed:",
            err.message
          );

          stopWorker().catch(stopError =>
            console.error(
              "MENYA worker stop after lease loss failed:",
              stopError.message
            )
          );
        });
      }, 10_000);

      await restoreSessions();

      if (stopping) {
        throw new Error("MENYA worker stopped during startup.");
      }

      await poll();

      if (stopping) {
        throw new Error("MENYA worker stopped during startup.");
      }

      timer = setInterval(() => {
        poll().catch(err => {
          health.lastError = err.message;

          console.error(
            "MENYA worker poll failed:",
            err.message
          );
        });
      }, config.workerPollMs);

      health.running = true;
      health.lastError = null;

      console.log("MENYA worker started.");

      return health;
    } catch (err) {
      if (timer) clearInterval(timer);
      if (leaseTimer) clearInterval(leaseTimer);

      timer = null;
      leaseTimer = null;

      await stopAllSessions().catch(cleanupError =>
        console.error(
          "MENYA startup session cleanup failed:",
          cleanupError.message
        )
      );

      if (leaseOwned) {
        await releaseWorkerLease().catch(releaseError =>
          console.error(
            "MENYA startup lease cleanup failed:",
            releaseError.message
          )
        );
      }

      health.running = false;
      throw err;
    }
  })();

  try {
    return await startPromise;
  } finally {
    startPromise = null;
  }
}

async function stopWorker() {
  if (stopPromise) {
    return stopPromise;
  }

  stopping = true;

  if (timer) clearInterval(timer);
  if (leaseTimer) clearInterval(leaseTimer);

  timer = null;
  leaseTimer = null;

  stopPromise = (async () => {
    if (startPromise) {
      await startPromise.catch(() => {});
    }

    if (pollPromise) {
      await pollPromise.catch(() => {});
    }

    await stopAllSessions();

    if (leaseOwned) {
      await releaseWorkerLease().catch(err =>
        console.error(
          "MENYA worker lease release failed:",
          err.message
        )
      );
    }

    health.running = false;

    console.log("MENYA worker stopped.");
  })();

  return stopPromise;
}

if (require.main === module) {
  startWorker()
    .then(() => {
      const shutdown = async signal => {
        console.log(`MENYA worker received ${signal}.`);

        await stopWorker();
        await db.destroy();

        process.exit(0);
      };

      process.once("SIGTERM", () => shutdown("SIGTERM"));
      process.once("SIGINT", () => shutdown("SIGINT"));
    })
    .catch(err => {
      console.error("MENYA worker startup failed:", err);
      process.exit(1);
    });
}

module.exports = {
  startWorker,
  stopWorker,
  poll,
  health
};

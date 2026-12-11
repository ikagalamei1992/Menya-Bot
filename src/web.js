
require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const Joi = require("joi");
const path = require("path");
const db = require("./database");
const config = require("./config");
const { sign, requireAuth } = require("./web/auth");
const mpesa = require("./web/mpesa");

const app = express();

app.set("trust proxy", 1);

app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));

app.use(express.json({ limit: "32kb" }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many attempts. Please wait 15 minutes and try again."
  }
});

const paymentLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many payment requests. Please wait and try again."
  }
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many requests. Please wait and try again."
  }
});

app.use("/api", apiLimiter);

app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const asyncRoute = handler => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

// Health endpoint must be registered before static files
// and the catch-all website route.
app.get("/health", (_req, res) => {
  const worker = app.locals.workerHealth;

  const workerOk =
    !app.locals.requireWorkerHealth ||
    Boolean(worker?.running && !worker?.lastError);

  res.setHeader("Cache-Control", "no-store");

  res.status(workerOk ? 200 : 503).json({
    ok: workerOk,
    service: "MENYA",
    worker: worker ? {
      running: worker.running,
      lastPollAt: worker.lastPollAt,
      healthy: !worker.lastError
    } : null,
    time: new Date().toISOString()
  });
});

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    db("users")
      .where({ id: req.user.sub })
      .first()
      .then(user => {
        if (!user || user.role !== "admin") {
          return res.status(403).json({
            error: "Administrator access required."
          });
        }

        req.user.role = user.role;
        next();
      })
      .catch(next);
  });
}

// Static website files come after the health endpoint.
app.use(express.static(path.join(__dirname, "..", "public")));

app.post("/api/register", authLimiter, asyncRoute(async (req, res) => {
  try {
    const schema = Joi.object({
      email: Joi.string().email().max(190).required(),
      password: Joi.string().min(10).max(100).required(),
      phone: Joi.string().pattern(/^[0-9+ ]{9,16}$/).required()
    });

    const { error, value } = schema.validate(req.body);

    if (error) {
      return res.status(400).json({ error: error.message });
    }

    const email = value.email.toLowerCase().trim();

    const existing = await db("users")
      .where({ email })
      .first();

    if (existing) {
      return res.status(409).json({
        error: "An account with that email already exists."
      });
    }

    const user = await db.transaction(async trx => {
      const [created] = await trx("users")
        .insert({
          email,
          password_hash: await bcrypt.hash(value.password, 12),
          phone: value.phone
        })
        .returning(["id", "email", "role"]);

      await trx("subscriptions").insert({
        user_id: created.id,
        status: "inactive"
      });

      return created;
    });

    res.status(201).json({
      token: sign(user),
      user: {
        id: user.id,
        email: user.email
      },
      message: "Account created. Subscribe to unlock WhatsApp connection."
    });
  } catch (e) {
    console.error("MENYA registration failed:", e.message);

    res.status(500).json({
      error: "Registration failed."
    });
  }
}));

app.post("/api/login", authLimiter, asyncRoute(async (req, res) => {
  try {
    const schema = Joi.object({
      email: Joi.string().email().max(190).required(),
      password: Joi.string().max(100).required()
    });

    const validated = schema.validate(req.body);

    if (validated.error) {
      return res.status(400).json({
        error: "Enter a valid email and password."
      });
    }

    const email = validated.value.email.toLowerCase().trim();

    const user = await db("users")
      .where({ email })
      .first();

    if (
      !user ||
      !(await bcrypt.compare(
        validated.value.password,
        user.password_hash
      ))
    ) {
      return res.status(401).json({
        error: "Invalid email or password."
      });
    }

    res.json({
      token: sign(user),
      user: {
        id: user.id,
        email: user.email
      }
    });
  } catch (err) {
    console.error("MENYA login failed:", err.message);

    res.status(500).json({
      error: "Login failed."
    });
  }
}));

app.post(
  "/api/payments/mpesa/stk",
  requireAuth,
  paymentLimiter,
  asyncRoute(async (req, res) => {
    try {
      const user = await db("users")
        .where({ id: req.user.sub })
        .first();

      if (!user) {
        return res.status(401).json({
          error: "Please sign in again."
        });
      }

      if (user.role === "admin") {
        return res.status(200).json({
          message: "Administrator access is free. No payment is required."
        });
      }

      const amount = config.subscriptionPrice;
      const phone = mpesa.normalizePhone(req.body?.phone);
      const result = await mpesa.initiate(phone, amount);

      const [payment] = await db("payments")
        .insert({
          user_id: req.user.sub,
          checkout_request_id: result.CheckoutRequestID,
          merchant_request_id: result.MerchantRequestID,
          phone: result.phone,
          amount,
          status: "pending"
        })
        .returning([
          "id",
          "checkout_request_id",
          "status",
          "amount"
        ]);

      res.status(202).json({
        message: "STK Push sent. Complete the prompt on your phone.",
        payment
      });
    } catch (e) {
      console.error("MENYA STK initiation failed:", e.message);

      res.status(400).json({
        error: "Unable to start the M-Pesa payment. Check the number and try again."
      });
    }
  })
);

app.post(
  "/api/payments/mpesa/callback",
  asyncRoute(async (req, res) => {
    // Acknowledge Safaricom quickly. The worker performs STK Query
    // verification asynchronously before activating subscriptions.
    const callback = req.body?.Body?.stkCallback;

    if (!callback?.CheckoutRequestID) {
      return res.json({
        ResultCode: 0,
        ResultDesc: "Accepted"
      });
    }

    try {
      const payment = await db("payments")
        .where({
          checkout_request_id: callback.CheckoutRequestID
        })
        .first();

      if (!payment || payment.status !== "pending") {
        return res.json({
          ResultCode: 0,
          ResultDesc: "Accepted"
        });
      }

      if (Number(callback.ResultCode) !== 0) {
        await db("payments")
          .where({
            id: payment.id,
            status: "pending"
          })
          .update({
            status: "failed",
            callback_json: JSON.stringify(req.body)
          });

        return res.json({
          ResultCode: 0,
          ResultDesc: "Accepted"
        });
      }

      const items = callback.CallbackMetadata?.Item || [];

      const meta = Object.fromEntries(
        items.map(item => [item.Name, item.Value])
      );

      const paidAmount = Number(meta.Amount);
      const receipt = String(meta.MpesaReceiptNumber || "");

      const callbackPhone = meta.PhoneNumber
        ? String(meta.PhoneNumber)
        : "";

      if (
        paidAmount !== Number(payment.amount) ||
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
            callback_json: JSON.stringify(req.body)
          });

        return res.json({
          ResultCode: 0,
          ResultDesc: "Accepted"
        });
      }

      await db("payments")
        .where({
          id: payment.id,
          status: "pending"
        })
        .update({
          callback_json: JSON.stringify(req.body)
        });
    } catch (err) {
      console.error(
        "M-Pesa callback storage failed:",
        err.message
      );
    }

    return res.json({
      ResultCode: 0,
      ResultDesc: "Accepted"
    });
  })
);

app.get(
  "/api/payments/latest",
  requireAuth,
  asyncRoute(async (req, res) => {
    const payment = await db("payments")
      .where({ user_id: req.user.sub })
      .orderBy("id", "desc")
      .first();

    if (!payment) {
      return res.json({ payment: null });
    }

    res.json({
      payment: {
        id: payment.id,
        amount: payment.amount,
        status: payment.status,
        receipt: payment.mpesa_receipt,
        createdAt: payment.created_at
      }
    });
  })
);

app.get(
  "/api/statuses",
  requireAuth,
  asyncRoute(async (req, res) => {
    const rows = await db("status_events")
      .where({ user_id: req.user.sub })
      .orderBy("id", "desc")
      .limit(50);

    res.json({
      statuses: rows.map(row => ({
        contact: row.participant_jid,
        type: row.message_type,
        timestamp: row.status_timestamp,
        viewed: Boolean(row.viewed_at)
      }))
    });
  })
);

app.get(
  "/api/me",
  requireAuth,
  asyncRoute(async (req, res) => {
    const [user, subscription, account] = await Promise.all([
      db("users")
        .where({ id: req.user.sub })
        .select("email", "role")
        .first(),

      db("subscriptions")
        .where({ user_id: req.user.sub })
        .first(),

      db("whatsapp_accounts")
        .where({ user_id: req.user.sub })
        .first()
    ]);

    if (!user) {
      return res.status(401).json({
        error: "Please sign in again."
      });
    }

    res.json({
      email: user.email,
      role: user.role,

      subscription: user.role === "admin"
        ? {
            status: "active",
            expiresAt: null,
            free: true
          }
        : subscription
          ? {
              status: subscription.status,
              expiresAt: subscription.expires_at,
              free: false
            }
          : null,

      whatsapp: account ? {
        status: account.status,
        jid: account.jid
      } : null
    });
  })
);

app.post(
  "/api/connect",
  requireAuth,
  asyncRoute(async (req, res) => {
    let phone = null;

    if (req.body?.phone) {
      try {
        phone = mpesa.normalizePhone(req.body.phone);
      } catch (err) {
        return res.status(400).json({
          error: err.message
        });
      }
    }

    try {
      const request = await db.transaction(async trx => {
        // Lock the customer row so simultaneous requests serialize.
        const customer = await trx("users")
          .where({ id: req.user.sub })
          .forUpdate()
          .first();

        if (!customer) {
          throw Object.assign(
            new Error("Customer account not found."),
            { status: 404 }
          );
        }

        const sub = await trx("subscriptions")
          .where({ user_id: req.user.sub })
          .first();

        // Administrators have permanent free access.
        // Customers need an active, unexpired subscription.
        if (
          customer.role !== "admin" &&
          (
            !sub ||
            sub.status !== "active" ||
            !sub.expires_at ||
            new Date(sub.expires_at) <= new Date()
          )
        ) {
          throw Object.assign(
            new Error("An active KSh 50 weekly subscription is required."),
            { status: 402 }
          );
        }

        const active = await trx("whatsapp_accounts")
          .where({ user_id: req.user.sub })
          .whereIn("status", [
            "connected",
            "connecting",
            "reconnecting",
            "disconnect_requested"
          ])
          .first();

        if (active) {
          throw Object.assign(
            new Error("A WhatsApp account is already connected or connecting."),
            { status: 409 }
          );
        }

        const pending = await trx("connection_requests")
          .where({ user_id: req.user.sub })
          .whereIn("status", [
            "queued",
            "connecting",
            "awaiting_scan",
            "awaiting_pairing"
          ])
          .first();

        if (pending) {
          throw Object.assign(
            new Error("A connection request is already in progress. Refresh your dashboard."),
            { status: 409 }
          );
        }

        const [created] = await trx("connection_requests")
          .insert({
            user_id: req.user.sub,
            phone,
            status: "queued"
          })
          .returning(["id", "status"]);

        return created;
      });

      res.status(202).json({
        requestId: request.id,
        status: request.status,
        message: "Connection request queued. Pairing details will appear in your dashboard."
      });
    } catch (err) {
      res.status(err.status || 500).json({
        error: err.status
          ? err.message
          : "Unable to create a WhatsApp connection request."
      });
    }
  })
);

app.get(
  "/api/connect/latest",
  requireAuth,
  asyncRoute(async (req, res) => {
    const item = await db("connection_requests")
      .where({ user_id: req.user.sub })
      .orderBy("id", "desc")
      .first();

    if (!item) {
      return res.json({ request: null });
    }

    res.json({
      request: {
        id: item.id,
        status: item.status,
        qr: item.qr_data,
        pairingCode: item.pairing_code,
        error: item.error
      }
    });
  })
);

app.get(
  "/api/connect/:id",
  requireAuth,
  asyncRoute(async (req, res) => {
    const item = await db("connection_requests")
      .where({
        id: req.params.id,
        user_id: req.user.sub
      })
      .first();

    if (!item) {
      return res.status(404).json({
        error: "Connection request not found."
      });
    }

    res.json({
      status: item.status,
      qr: item.qr_data,
      pairingCode: item.pairing_code,
      error: item.error
    });
  })
);

app.post(
  "/api/disconnect",
  requireAuth,
  asyncRoute(async (req, res) => {
    await db.transaction(async trx => {
      await trx("whatsapp_accounts")
        .where({ user_id: req.user.sub })
        .update({
          status: "disconnect_requested",
          updated_at: new Date()
        });

      await trx("connection_requests")
        .where({ user_id: req.user.sub })
        .whereIn("status", [
          "queued",
          "connecting",
          "awaiting_scan",
          "awaiting_pairing"
        ])
        .update({
          status: "disconnect_requested",
          qr_data: null,
          pairing_code: null,
          error: "Connection cancelled by customer.",
          updated_at: new Date()
        });
    });

    res.json({
      message: "Disconnect request submitted."
    });
  })
);

app.get(
  "/api/admin/overview",
  requireAdmin,
  asyncRoute(async (_req, res) => {
    const [
      users,
      activeSubs,
      paidPayments,
      pendingPayments,
      accounts
    ] = await Promise.all([
      db("users")
        .count({ total: "*" })
        .first(),

      db("subscriptions")
        .where("status", "active")
        .where("expires_at", ">", new Date())
        .count({ total: "*" })
        .first(),

      db("payments")
        .where({ status: "paid" })
        .sum({ total: "amount" })
        .first(),

      db("payments")
        .where({ status: "pending" })
        .count({ total: "*" })
        .first(),

      db("whatsapp_accounts")
        .where({ status: "connected" })
        .count({ total: "*" })
        .first()
    ]);

    res.json({
      users: Number(users.total),
      activeSubscriptions: Number(activeSubs.total),
      paidKes: Number(paidPayments.total || 0),
      pendingPayments: Number(pendingPayments.total),
      connectedAccounts: Number(accounts.total)
    });
  })
);

app.get(
  "/api/admin/users",
  requireAdmin,
  asyncRoute(async (_req, res) => {
    const rows = await db("users as u")
      .leftJoin("subscriptions as s", "s.user_id", "u.id")
      .leftJoin("whatsapp_accounts as w", "w.user_id", "u.id")
      .select(
        "u.id",
        "u.email",
        "u.phone",
        "u.role",
        "u.created_at",
        "s.status as subscription_status",
        "s.expires_at",
        "w.status as whatsapp_status",
        "w.jid"
      )
      .orderBy("u.id", "desc")
      .limit(200);

    res.json({ users: rows });
  })
);

app.get(
  "/api/admin/payments",
  requireAdmin,
  asyncRoute(async (_req, res) => {
    const rows = await db("payments as p")
      .leftJoin("users as u", "u.id", "p.user_id")
      .select(
        "p.id",
        "u.email",
        "p.phone",
        "p.amount",
        "p.status",
        "p.mpesa_receipt",
        "p.created_at",
        "p.paid_at"
      )
      .orderBy("p.id", "desc")
      .limit(200);

    res.json({ payments: rows });
  })
);

app.post(
  "/api/admin/users/:id/disconnect",
  requireAdmin,
  asyncRoute(async (req, res) => {
    const account = await db("whatsapp_accounts")
      .where({ user_id: req.params.id })
      .first();

    if (!account) {
      return res.status(404).json({
        error: "WhatsApp account not found."
      });
    }

    await db.transaction(async trx => {
      await trx("whatsapp_accounts")
        .where({ id: account.id })
        .update({
          status: "disconnect_requested",
          updated_at: new Date()
        });

      await trx("connection_requests")
        .where({ user_id: account.user_id })
        .whereIn("status", [
          "queued",
          "connecting",
          "awaiting_scan",
          "awaiting_pairing"
        ])
        .update({
          status: "disconnect_requested",
          qr_data: null,
          pairing_code: null,
          error: "Connection cancelled by administrator.",
          updated_at: new Date()
        });
    });

    res.json({
      message: "Disconnect request queued."
    });
  })
);

// Website fallback must always be last.
app.get("*", (_req, res) => {
  res.sendFile(
    path.join(__dirname, "..", "public", "index.html")
  );
});

// Central error handler.
app.use((err, _req, res, _next) => {
  console.error("MENYA request failed:", err.message);

  if (res.headersSent) return;

  res.status(500).json({
    error: "An unexpected server error occurred. Please try again."
  });
});

let httpServer = null;

async function startWeb({ migrate = true } = {}) {
  if (httpServer) return httpServer;

  config.validateRuntime();

  if (migrate) {
    await db.migrate.latest();
  }

  if (
    Boolean(process.env.ADMIN_EMAIL) !==
    Boolean(process.env.ADMIN_PASSWORD)
  ) {
    throw new Error(
      "Set both ADMIN_EMAIL and ADMIN_PASSWORD to provision the administrator."
    );
  }

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const email = process.env.ADMIN_EMAIL.toLowerCase().trim();

    if (
      Joi.string().email().max(190).validate(email).error ||
      !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{14,100}$/.test(
        process.env.ADMIN_PASSWORD
      )
    ) {
      throw new Error(
        "ADMIN_EMAIL must be valid and ADMIN_PASSWORD must be 14+ characters with upper/lowercase letters, a number, and a symbol."
      );
    }

    await db.transaction(async trx => {
      const existingAdmin = await trx("users")
        .where({ email })
        .first();

      const passwordHash = existingAdmin &&
        await bcrypt.compare(
          process.env.ADMIN_PASSWORD,
          existingAdmin.password_hash
        )
          ? existingAdmin.password_hash
          : await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);

      if (existingAdmin) {
        await trx("users")
          .where({ id: existingAdmin.id })
          .update({
            role: "admin",
            password_hash: passwordHash
          });

        // Ensure the administrator has a subscription record.
        const adminSubscription = await trx("subscriptions")
          .where({ user_id: existingAdmin.id })
          .first();

        if (!adminSubscription) {
          await trx("subscriptions").insert({
            user_id: existingAdmin.id,
            status: "inactive"
          });
        }
      } else {
        const [admin] = await trx("users")
          .insert({
            email,
            password_hash: await bcrypt.hash(
              process.env.ADMIN_PASSWORD,
              12
            ),
            phone: process.env.ADMIN_PHONE || null,
            role: "admin"
          })
          .returning(["id"]);

        await trx("subscriptions").insert({
          user_id: admin.id,
          status: "inactive"
        });
      }
    });

    console.log("MENYA administrator account is ready.");
  }

  httpServer = await new Promise((resolve, reject) => {
    const server = app.listen(
      config.port,
      "0.0.0.0",
      () => resolve(server)
    );

    server.once("error", reject);
  });

  console.log(`MENYA web server listening on ${config.port}`);

  return httpServer;
}

async function stopWeb() {
  if (!httpServer) return;

  const server = httpServer;
  httpServer = null;

  await new Promise((resolve, reject) => {
    server.close(err => {
      if (err) return reject(err);
      resolve();
    });
  });
}

if (require.main === module) {
  startWeb()
    .then(() => {
      const shutdown = async signal => {
        console.log(`MENYA web received ${signal}.`);

        await stopWeb();
        await db.destroy();

        process.exit(0);
      };

      process.once("SIGTERM", () => shutdown("SIGTERM"));
      process.once("SIGINT", () => shutdown("SIGINT"));
    })
    .catch(err => {
      console.error("MENYA web startup failed:", err);
      process.exit(1);
    });
}

module.exports = {
  app,
  startWeb,
  stopWeb
};


# MENYA

MENYA is a multi-customer WhatsApp automation platform with a customer dashboard, Baileys WhatsApp sessions, and a KSh 50 / 7-day Safaricom Daraja subscription.

## Current deployment layout

The included Render Blueprint defines **one Free Web Service**. `npm start` runs the Express dashboard/API and the WhatsApp worker in the same Node.js process. WhatsApp authentication credentials and Signal keys are stored per customer in PostgreSQL and encrypted with AES-256-GCM. No persistent Render disk or Render-managed database is required; configure a separate Neon PostgreSQL database.

Render Free services are for testing and can spin down after 15 minutes without inbound traffic. Their local filesystem is ephemeral, and Render can restart them. A sleeping or restarted service interrupts WhatsApp sockets; callbacks and customer connection workflows can be delayed. Do not use keep-alive traffic to work around this. Continuous WhatsApp operation requires a suitable always-on paid host when you are ready to move beyond testing.

## Local setup

1. Use Node.js 20.
2. Copy `.env.example` to `.env`.
3. Generate two independent secrets and place them only in `.env`:
   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
   Run it once for `JWT_SECRET` and again for `SESSION_ENCRYPTION_KEY`. The encryption key must decode to exactly 32 bytes. Do not reuse the JWT secret.
4. For SQLite development, set `DATABASE_TYPE=sqlite`. For PostgreSQL, set `DATABASE_TYPE=postgres` and `DATABASE_URL`.
5. Install and validate:
   ```sh
   npm install
   npm test
   npm run check
   npm run db:migrate
   npm start
   ```
6. To run the services separately for development or future paid hosting, use `npm run start:web` and `npm run start:worker` in separate processes. Do not run two workers against the same WhatsApp accounts.

## Neon PostgreSQL setup

1. Sign in at [Neon](https://neon.com/) and create a new project named `menya` (do not reuse another application's database).
2. Create or select the primary database and its owner role.
3. In the Neon Console, select **Connect** and copy the PostgreSQL connection string. Use the connection string for the MENYA project only; keep its password private.
4. In Render, set `DATABASE_TYPE=postgres`, `DATABASE_SSL=true`, and paste the connection string into the secret `DATABASE_URL` field.
5. The application runs Knex migrations automatically before starting the worker. You can also run `npm run db:migrate` locally against the configured database when needed.
6. Monitor Neon compute, storage and network-transfer quotas. Neon Free has monthly compute and transfer limits, and its compute scales to zero after inactivity; the first connection may therefore take longer. Keep backups/export procedures before accepting real customer data.

## Render setup

1. Push the complete MENYA project to a private GitHub repository. Confirm `.env` is not tracked.
2. In Render, choose **New → Blueprint** and connect the repository containing `render.yaml`.
3. Confirm the service compute plan is **Free**. The Blueprint creates one web service only; it does not create a paid worker, persistent disk, or Render database.
4. Provide the environment variables listed below. `DATABASE_URL`, `SESSION_ENCRYPTION_KEY`, M-Pesa credentials, admin credentials, and owner number are private values.
5. Set `MPESA_CALLBACK_URL` to `https://YOUR-RENDER-SERVICE.onrender.com/api/payments/mpesa/callback` after the service name is known.
6. Keep `MPESA_ENV=sandbox` until the complete Daraja sandbox flow is tested.
7. Deploy. Confirm `/health` returns HTTP 200 and reports `worker.running: true`.

## Environment variables

| Variable | Required / default | Purpose |
|---|---|---|
| `NODE_ENV` | `production` on Render | Runtime mode |
| `BOT_NAME` | `MENYA` | WhatsApp browser label |
| `BOT_PREFIX` | `.` | Command prefix |
| `PORT` | Render-provided / `3000` locally | HTTP port |
| `JWT_SECRET` | Required, 32+ characters | Signs dashboard JWTs |
| `SESSION_ENCRYPTION_KEY` | Required, exactly 32 decoded bytes | AES-256-GCM encryption key for WhatsApp auth data |
| `DATABASE_TYPE` | `postgres` on Render | `postgres` or local `sqlite` |
| `DATABASE_URL` | Required for PostgreSQL | Neon connection string |
| `DATABASE_SSL` | `true` | PostgreSQL TLS |
| `SQLITE_FILENAME` | `./data/menya.sqlite` | Local SQLite file only |
| `ADMIN_EMAIL` | Optional | First administrator email |
| `ADMIN_PASSWORD` | Optional, 14+ characters with uppercase, lowercase, number and symbol when set | First administrator password |
| `ADMIN_PHONE` | Optional | Administrator phone |
| `OWNER_NUMBER` | Optional | `.owner` contact number |
| `WORKER_POLL_MS` | `3000` | Worker polling interval |
| `MAX_CONNECTED_ACCOUNTS` | `5` | Connected-account capacity |
| `AUTO_VIEW_STATUS` | `false` | Optional ordinary status-view behavior; disabled by default |
| `MPESA_ENV` | `sandbox` | `sandbox` or `production` |
| `MPESA_CONSUMER_KEY` | Required for STK | Daraja consumer key |
| `MPESA_CONSUMER_SECRET` | Required for STK | Daraja consumer secret |
| `MPESA_SHORTCODE` | Required for STK | Daraja shortcode |
| `MPESA_PASSKEY` | Required for STK | Daraja passkey |
| `MPESA_TRANSACTION_TYPE` | `CustomerPayBillOnline` | Approved Daraja transaction type |
| `MPESA_CALLBACK_URL` | Required for STK | Public HTTPS callback endpoint |
| `MPESA_ACCOUNT_REFERENCE` | `MENYA` | STK account reference |
| `MPESA_TRANSACTION_DESC` | `MENYA weekly subscription` | STK description |
| `SUBSCRIPTION_PRICE_KES` | Fixed `50` | Weekly price; server rejects a different value |
| `SUBSCRIPTION_DAYS` | Fixed `7` | Weekly duration; server rejects a different value |

### Generating SESSION_ENCRYPTION_KEY securely

Run this command in a trusted local terminal:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Copy the output directly into Render's `SESSION_ENCRYPTION_KEY` secret field. Do not put the generated value in GitHub, screenshots, chat messages, or `.env.example`. Keep a secure offline backup: losing or changing this key makes existing encrypted WhatsApp sessions unreadable. Rotating the key requires a deliberate decrypt-and-re-encrypt migration; simply replacing the variable will disconnect all stored sessions.

## WhatsApp authentication storage

The `whatsapp_auth` table stores one encrypted record per customer/session identifier, record type, and record ID. Credentials and Signal keys are serialized with Baileys `BufferJSON` compatibility and encrypted using AES-256-GCM with tenant-specific authenticated additional data. A per-customer write queue and database transactions serialize updates. The `005_whatsapp_auth` migration is tracked by Knex and runs with the other migrations.

Only one MENYA worker should run for a database at a time. The combined Render service starts one worker. Migration `006_worker_lease` creates a short renewable database lease so a second worker process cannot concurrently take over a live worker's customer sessions. Separate `start:web` and `start:worker` commands are retained for future deployment arrangements.

## M-Pesa behavior

The server always initiates the configured KSh 50 amount; it does not accept a client-supplied amount. Kenyan phone numbers are validated and normalized before being submitted to Daraja. Callback data is correlated to the pending checkout request, and the amount, phone number, and receipt are checked. A successful callback is not sufficient to activate a subscription: the worker also performs Daraja STK Query. Payment state changes and subscription extension are guarded transactionally so duplicate callbacks cannot extend a subscription twice. Mismatches are retained as `review` records for administrator review.

Daraja's standard STK callback does not provide a cryptographic signature. MENYA uses server-to-server STK Query as an independent verification step. Complete live-payment testing and Safaricom approval are required before production payments.

## Dashboard and commands

The dashboard retains registration, login, account status, subscription payment, QR/pairing connection, WhatsApp disconnect, status activity, and administrator overview/customer/payment records.

Authentication uses signed dashboard tokens. Invalid or expired sessions require the customer to sign in again. The dashboard also provides a logout action and handles expired authentication responses by clearing the local session.

General commands: `.menu`, `.ping`, `.alive`, `.help`, `.owner`.

Group commands: `.groupinfo`, `.admins`, `.tagall`, `.hidetag`, `.kick`, `.promote`, `.demote`, `.welcome on/off`, `.goodbye on/off`, `.antilink on/off`, `.antispam on/off`.

Group administration commands require the sender to be a group administrator. Member-management actions also require MENYA to be a group administrator. `hidetag` uses WhatsApp mentions metadata without printing member numbers; `tagall` prints visible mentions. Anti-link and anti-spam protections do not target group administrators. Status metadata only is recorded; automatic viewing remains off by default. MENYA does not bypass View Once or download/archive private status media.

## Validation and automated tests

Run the automated tests:

```sh
npm test
```

The test suite uses Node.js's built-in test runner and covers authentication, Bearer token extraction, and Kenyan M-Pesa phone-number validation.

Run the project syntax checks:

```sh
npm run check
```

This checks JavaScript files, including migrations and scripts. Run both commands before deployment. A passing test suite does not replace integration testing with the actual database, WhatsApp service, Safaricom Daraja credentials, and Render environment.

Run `npm install` to install the pinned Baileys version and dependencies, then test database migrations on both PostgreSQL and SQLite.

Live WhatsApp QR/pairing, multiple independent customer devices, Daraja STK Push/callback/STK Query, and Render/Neon deployment require external credentials and cannot be certified by a source-only local check. Baileys is an unofficial WhatsApp Web library and may be affected by WhatsApp protocol changes or account restrictions. This project is prepared for controlled initial testing, not certified production readiness.

### Free-tier capacity notes (checked December 2026)

Render Free web instances use 512 MB RAM, spin down after 15 minutes without inbound traffic, have ephemeral filesystems, and can be restarted by Render. They cannot use persistent disks. Neon Free currently includes 100 compute-hours per project per month, 1 GB PostgreSQL storage per project, and 5 GB public network transfer; its compute scales to zero after five minutes of inactivity. These limits are suitable for initial testing, not uninterrupted WhatsApp service.

require("dotenv").config();
const db = require("./database");
const config = require("./config");
const { app, startWeb, stopWeb } = require("./web");
const worker = require("./worker");

let started = false;
let shuttingDown = false;

async function startServer() {
  if (started) return;
  config.validateRuntime();
  await db.migrate.latest();
  await startWeb({ migrate: false });
  app.locals.requireWorkerHealth = true;
  try {
    await worker.startWorker({ migrate: false });
    app.locals.workerHealth = worker.health;
    started = true;
  } catch (err) {
    await worker.stopWorker().catch(() => {});
    await stopWeb();
    throw err;
  }
}

async function stopServer(signal = "shutdown") {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`MENYA combined service stopping (${signal}).`);
  const errors = [];
  // server.close() immediately stops accepting new connections; finish worker shutdown before awaiting it.
  const httpClose = stopWeb();
  try { await worker.stopWorker(); } catch (err) { errors.push(err); }
  try { await httpClose; } catch (err) { errors.push(err); }
  try { await db.destroy(); } catch (err) { errors.push(err); }
  if (errors.length) throw new AggregateError(errors, "MENYA shutdown encountered errors.");
}

if (require.main === module) {
  startServer().then(() => {
    process.once("SIGTERM", () => stopServer("SIGTERM").then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); }));
    process.once("SIGINT", () => stopServer("SIGINT").then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); }));
  }).catch(err => { console.error("MENYA startup failed:", err); process.exit(1); });
}

module.exports = { startServer, stopServer };

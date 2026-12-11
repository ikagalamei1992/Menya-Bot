
require("dotenv").config();

const db = require("./database");
const config = require("./config");
const { app, startWeb, stopWeb } = require("./web");
const worker = require("./worker");

let started = false;
let shuttingDown = false;
let shutdownPromise = null;

async function startServer() {
  if (started) return;

  config.validateRuntime();

  // Apply database migrations before starting the web server.
  await db.migrate.latest();

  // Start the web application first.
  await startWeb({ migrate: false });

  // Render may check /health while an older deployment
  // is still releasing its worker lease.
  app.locals.requireWorkerHealth = false;
  app.locals.workerHealth = worker.health;

  started = true;

  console.log("MENYA web service initialized.");

  // Start the worker in the background. It will retry
  // acquiring its database lease instead of crashing
  // the web service during overlapping deployments.
  worker.startWorker({ migrate: false }).catch(err => {
    worker.health.lastError = err.message;

    console.error(
      "MENYA worker startup failed:",
      err
    );
  });
}

async function stopServer(signal = "shutdown") {
  if (shutdownPromise) {
    return shutdownPromise;
  }

  shuttingDown = true;

  shutdownPromise = (async () => {
    console.log(
      `MENYA combined service stopping (${signal}).`
    );

    const errors = [];

    // Stop accepting new HTTP requests.
    const httpClose = stopWeb();

    // Stop the worker, including any lease-acquisition retry.
    try {
      await worker.stopWorker();
    } catch (err) {
      errors.push(err);
    }

    // Wait for the HTTP server to close.
    try {
      await httpClose;
    } catch (err) {
      errors.push(err);
    }

    // Close the database connection last.
    try {
      await db.destroy();
    } catch (err) {
      errors.push(err);
    }

    if (errors.length) {
      throw new AggregateError(
        errors,
        "MENYA shutdown encountered errors."
      );
    }

    console.log("MENYA combined service stopped.");
  })();

  return shutdownPromise;
}

if (require.main === module) {
  startServer()
    .then(() => {
      process.once("SIGTERM", () => {
        stopServer("SIGTERM")
          .then(() => process.exit(0))
          .catch(err => {
            console.error("MENYA shutdown failed:", err);
            process.exit(1);
          });
      });

      process.once("SIGINT", () => {
        stopServer("SIGINT")
          .then(() => process.exit(0))
          .catch(err => {
            console.error("MENYA shutdown failed:", err);
            process.exit(1);
          });
      });
    })
    .catch(async err => {
      console.error("MENYA startup failed:", err);

      try {
        await stopServer("startup failure");
      } catch (shutdownError) {
        console.error(
          "MENYA cleanup after startup failure failed:",
          shutdownError
        );
      }

      process.exit(1);
    });
}

module.exports = {
  startServer,
  stopServer
};

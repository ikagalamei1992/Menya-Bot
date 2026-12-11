const fs = require("fs");
const path = require("path");
const knex = require("knex");
const configs = require("../../knexfile");
const env = process.env.NODE_ENV === "production" ? "production" : "development";
if (configs[env].client === "better-sqlite3") {
  fs.mkdirSync(path.dirname(path.resolve(configs[env].connection.filename)), { recursive: true });
}
const db = knex(configs[env]);
module.exports = db;

require("dotenv").config();
const postgres = process.env.DATABASE_TYPE === "postgres";
function sqliteConfig(defaultFilename) {
  return {
    client: "better-sqlite3",
    connection: { filename: process.env.SQLITE_FILENAME || defaultFilename },
    useNullAsDefault: true,
    migrations: { directory: "./src/database/migrations" },
    pool: { afterCreate: (connection, done) => { connection.pragma("foreign_keys = ON"); done(); } }
  };
}
const pg = {
  client: "pg",
  connection: {
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false }
  },
  pool: { min: 0, max: 5 },
  acquireConnectionTimeout: 30_000,
  migrations: { directory: "./src/database/migrations", tableName: "knex_migrations" }
};
module.exports = {
  development: postgres ? pg : sqliteConfig("./data/menya.sqlite"),
  production: postgres ? pg : sqliteConfig("/var/data/menya.sqlite")
};

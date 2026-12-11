exports.up = async function (knex) {
  await knex.schema.createTable("users", (t) => {
    t.increments("id").primary();
    t.string("email", 190).notNullable().unique();
    t.string("password_hash", 255).notNullable();
    t.string("phone", 30);
    t.string("role", 20).notNullable().defaultTo("customer");
    t.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable("payments", (t) => {
    t.increments("id").primary();
    t.integer("user_id").unsigned().notNullable().references("id").inTable("users");
    t.string("checkout_request_id", 120).unique();
    t.string("merchant_request_id", 120);
    t.string("phone", 30).notNullable();
    t.integer("amount").notNullable();
    t.string("status", 20).notNullable().defaultTo("pending");
    t.string("mpesa_receipt", 40);
    t.text("callback_json");
    t.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    t.timestamp("paid_at");
  });
  await knex.schema.createTable("subscriptions", (t) => {
    t.increments("id").primary();
    t.integer("user_id").unsigned().notNullable().references("id").inTable("users").unique();
    t.timestamp("expires_at");
    t.string("status", 20).notNullable().defaultTo("inactive");
    t.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable("connection_requests", (t) => {
    t.increments("id").primary();
    t.integer("user_id").unsigned().notNullable().references("id").inTable("users");
    t.string("phone", 30);
    t.string("status", 20).notNullable().defaultTo("queued");
    t.text("qr_data");
    t.string("pairing_code", 20);
    t.text("error");
    t.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    t.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable("whatsapp_accounts", (t) => {
    t.increments("id").primary();
    t.integer("user_id").unsigned().notNullable().references("id").inTable("users");
    t.string("jid", 120);
    t.string("status", 20).notNullable().defaultTo("disconnected");
    t.string("session_key", 80).notNullable().unique();
    t.timestamp("connected_at");
    t.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable("app_settings", (t) => {
    t.string("key", 100).primary();
    t.text("value");
    t.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
  });
};

exports.down = async function (knex) {
  for (const table of ["app_settings", "whatsapp_accounts", "connection_requests", "subscriptions", "payments", "users"]) {
    await knex.schema.dropTableIfExists(table);
  }
};

exports.up = async function (knex) {
  await knex.schema.createTable("whatsapp_auth", table => {
    table.increments("id").primary();
    table.integer("user_id").unsigned().notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.string("session_id", 80).notNullable();
    table.string("record_type", 80).notNullable();
    table.string("record_id", 190).notNullable();
    table.text("encrypted_data").notNullable();
    table.string("iv", 32).notNullable();
    table.string("auth_tag", 32).notNullable();
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
    table.unique(["user_id", "session_id", "record_type", "record_id"], { indexName: "whatsapp_auth_user_session_record_unique" });
    table.index(["user_id", "session_id"], "whatsapp_auth_user_session_idx");
  });
};

exports.down = async function (knex) {
  await knex.schema.dropTableIfExists("whatsapp_auth");
};

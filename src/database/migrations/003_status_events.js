exports.up = async function (knex) {
  await knex.schema.createTable("status_events", table => {
    table.increments("id").primary();
    table.integer("user_id").unsigned().notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.string("status_id", 120).notNullable();
    table.string("participant_jid", 160);
    table.string("message_type", 40);
    table.timestamp("status_timestamp");
    table.timestamp("viewed_at");
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    table.unique(["user_id", "status_id"]);
    table.index(["user_id", "created_at"]);
  });
};
exports.down = async function (knex) {
  await knex.schema.dropTableIfExists("status_events");
};

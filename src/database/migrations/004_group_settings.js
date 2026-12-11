exports.up = async function (knex) {
  await knex.schema.createTable("group_settings", table => {
    table.increments("id").primary();
    table.integer("user_id").unsigned().notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.string("group_jid", 160).notNullable();
    table.boolean("welcome_enabled").notNullable().defaultTo(false);
    table.boolean("goodbye_enabled").notNullable().defaultTo(false);
    table.boolean("antilink_enabled").notNullable().defaultTo(false);
    table.boolean("antispam_enabled").notNullable().defaultTo(false);
    table.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
    table.unique(["user_id", "group_jid"]);
  });
};
exports.down = async function (knex) {
  await knex.schema.dropTableIfExists("group_settings");
};

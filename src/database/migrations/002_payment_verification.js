exports.up = async function (knex) {
  await knex.schema.alterTable("payments", table => {
    table.string("query_result_code", 20);
    table.timestamp("verified_at");
  });
  await knex.schema.alterTable("connection_requests", table => {
    table.index(["user_id", "status"]);
  });
  await knex.schema.alterTable("whatsapp_accounts", table => {
    table.unique(["user_id"]);
  });
};

exports.down = async function (knex) {
  await knex.schema.alterTable("whatsapp_accounts", table => table.dropUnique(["user_id"]));
  await knex.schema.alterTable("connection_requests", table => table.dropIndex(["user_id", "status"]));
  await knex.schema.alterTable("payments", table => {
    table.dropColumn("query_result_code");
    table.dropColumn("verified_at");
  });
};

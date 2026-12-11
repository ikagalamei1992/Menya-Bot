exports.up = async function (knex) {
  await knex.schema.createTable("worker_leases", table => {
    table.integer("id").primary();
    table.string("owner_token", 80);
    table.timestamp("lease_until");
    table.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
  });
  await knex("worker_leases").insert({ id: 1, owner_token: null, lease_until: null, updated_at: knex.fn.now() }).onConflict("id").ignore();
};

exports.down = async function (knex) {
  await knex.schema.dropTableIfExists("worker_leases");
};

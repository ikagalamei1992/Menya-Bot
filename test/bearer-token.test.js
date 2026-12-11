
const test = require("node:test");
const assert = require("node:assert/strict");

const bearerToken = require("../src/web/bearer-token");

test("extracts a valid Bearer token", () => {
  assert.equal(bearerToken("Bearer abc123"), "abc123");
});

test("accepts lowercase bearer prefix", () => {
  assert.equal(bearerToken("bearer abc123"), "abc123");
});

test("accepts mixed-case Bearer prefix", () => {
  assert.equal(bearerToken("bEaReR abc123"), "abc123");
});

test("rejects missing authorization header", () => {
  assert.equal(bearerToken(undefined), null);
});

test("rejects non-string authorization header", () => {
  assert.equal(bearerToken(123), null);
});

test("rejects an empty token", () => {
  assert.equal(bearerToken("Bearer "), null);
});

test("rejects authorization schemes other than Bearer", () => {
  assert.equal(bearerToken("Basic abc123"), null);
});

test("rejects extra values after the token", () => {
  assert.equal(bearerToken("Bearer abc123 extra"), null);
});

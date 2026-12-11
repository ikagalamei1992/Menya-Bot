
const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizePhone } = require("../src/web/mpesa");

test("normalizes a Kenyan number starting with 07", () => {
  assert.equal(normalizePhone("0712345678"), "254712345678");
});

test("normalizes a Kenyan number starting with 01", () => {
  assert.equal(normalizePhone("0112345678"), "254112345678");
});

test("accepts an international Kenyan number", () => {
  assert.equal(normalizePhone("254712345678"), "254712345678");
});

test("accepts a Kenyan number with a plus prefix", () => {
  assert.equal(normalizePhone("+254712345678"), "254712345678");
});

test("accepts spaces and formatting characters", () => {
  assert.equal(normalizePhone("+254 712 345 678"), "254712345678");
});

test("rejects numbers with an invalid country code", () => {
  assert.throws(() => normalizePhone("255712345678"));
});

test("rejects numbers with an invalid length", () => {
  assert.throws(() => normalizePhone("071234567"));
});

test("rejects numbers with letters", () => {
  assert.throws(() => normalizePhone("07123ABC78"));
});

test("rejects empty input", () => {
  assert.throws(() => normalizePhone(""));
});

test("rejects null input", () => {
  assert.throws(() => normalizePhone(null));
});

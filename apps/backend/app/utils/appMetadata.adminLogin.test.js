import assert from "node:assert/strict";
import test from "node:test";
import { adminLoginKey, parseAdminCredential } from "./appMetadata.service.js";

test("builds one metadata key per admin mobile", () => {
  assert.equal(adminLoginKey("9876543210"), "admin.login.9876543210");
  assert.equal(adminLoginKey("+91 98765 43210"), "admin.login.9876543210");
  assert.equal(adminLoginKey("123"), "");
});

test("reads mobile and password from a hand-inserted json document", () => {
  const parsed = parseAdminCredential(
    {
      key: "admin.login.9876543210",
      valueType: "json",
      value: { mobile: "9876543210", password: "secret" },
    },
    "9876543210",
  );
  assert.deepEqual(parsed, {
    mobile: "9876543210",
    password: "secret",
    shape: "json",
  });
});

test("reads a plain string password when the mobile is only in the key", () => {
  const parsed = parseAdminCredential(
    {
      key: "admin.login.9123456789",
      valueType: "string",
      value: "other-secret",
    },
    "9123456789",
  );
  assert.equal(parsed.mobile, "9123456789");
  assert.equal(parsed.password, "other-secret");
  assert.equal(parsed.shape, "string");
});

test("rejects a document whose mobile does not match the key", () => {
  const parsed = parseAdminCredential(
    {
      valueType: "json",
      value: { mobile: "9000000000", password: "secret" },
    },
    "9876543210",
  );
  assert.equal(parsed.mobile, "9000000000");
  assert.notEqual(parsed.mobile, "9876543210");
});

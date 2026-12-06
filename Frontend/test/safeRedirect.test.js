import { test } from "node:test";
import assert from "node:assert/strict";
import { safeRedirect } from "../src/utils/safeRedirect.js";

test("keeps paths inside the app", () => {
  assert.equal(safeRedirect("/room/abc123"), "/room/abc123");
  assert.equal(safeRedirect(encodeURIComponent("/room/abc123")), "/room/abc123");
});

test("sends other sites and junk to the home page", () => {
  for (const bad of ["https://evil.com", "//evil.com", "/\\evil.com", "%2F%2Fevil.com", "javascript:alert(1)", "%E0%A4%A", null, undefined]) {
    assert.equal(safeRedirect(bad), "/", String(bad));
  }
});

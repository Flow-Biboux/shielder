import { test } from "node:test";
import assert from "node:assert/strict";
import { assertWithinCap, fromUnits, isAllowed, toUnits, unlockMessage, presetMessage, customText } from "../src/lib.ts";
// @ts-ignore plain JS module
import { refusal } from "../lib/proxy-policy.js";

test("amounts", () => {
  assert.equal(toUnits("0.05", 9), 50_000_000n);
  assert.equal(fromUnits(50_000_000n, 9), "0.05");
  for (const bad of ["", "-1", "1e3", "0", "1,5", "0.0000000001"]) assert.throws(() => toUnits(bad, 9), bad);
});
test("cap", () => {
  for (const k of ["shield", "transfer", "unshield"] as const) assert.throws(() => assertWithinCap(k, 11n, 10n, false));
  assertWithinCap("unshield", 999n, 10n, true);
});
test("allowlist fails closed on mainnet", () => {
  assert.equal(isAllowed("", "A", "mainnet"), false);
  assert.equal(isAllowed("", "A", "devnet"), true);
  assert.equal(isAllowed("A, B", "B", "mainnet"), true);
  assert.equal(isAllowed("A", "C", "devnet"), false);
});
test("unlock message is pinned: changing it would orphan every private balance", () => {
  assert.equal(unlockMessage("devnet"), "Shielder private balance v1 (devnet)\n\nWARNING: whoever gets this signature can spend your Shielder private balance.\nOnly sign this on the Shielder site. This is not a transaction.");
});
test("proxy allowlist", () => {
  const call = (method: string, params: unknown[] = []) => refusal("", "POST", JSON.stringify({ method, params }), ["POOL"]);
  assert.equal(call("getBalance"), null);
  assert.equal(call("getProgramAccounts", ["POOL"]), null);
  assert.ok(call("getProgramAccounts", ["Tokenkeg"]));
  assert.ok(call("getAsset"));
  assert.ok(refusal("", "POST", JSON.stringify(Array(11).fill({ method: "getSlot" })), []));
  assert.ok(refusal("", "POST", "nope", []));
  assert.ok(refusal("v0/addresses", "GET", "", []));
  assert.ok(refusal("v1/spr/../..", "GET", "", []));
  assert.equal(refusal("v1/spr/prove/x", "POST", "", []), null);
});

test("old simulator preset is pinned and devnet only", () => {
  assert.equal(presetMessage("ptxsim", "devnet"), "Private Tx Simulator (devnet)\n\nSign to unlock your private balance in this tab.\nThis is not a transaction and costs nothing.");
  assert.throws(() => presetMessage("ptxsim", "mainnet"));
  assert.equal(presetMessage("shielder", "devnet"), unlockMessage("devnet"));
});

test("extra sign texts: devnet only, standard derivation refused", () => {
  assert.equal(customText("app.example\\n\\nunlock", "devnet"), "app.example\n\nunlock");
  assert.equal(customText(" keep spaces ", "devnet"), " keep spaces ");
  for (const bad of ["", "  ", "TSPP/derive/v1", "x tspp / derive/v1", "Shielder private balance v1 (mainnet)"]) assert.throws(() => customText(bad, "devnet"));
  assert.throws(() => customText("app", "mainnet"));
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { roomCharge } = require("../src/services/charges");

const at = (day, hour = 0) => new Date(Date.UTC(2026, 10, day, hour));
const bed = (bedNumber, dailyRate, from, to = null) => ({ bedNumber, roomNumber: "201", wardName: "Medical Ward", category: "private", dailyRate, from, to });
const admission = (over = {}) => ({
  admissionNumber: "ADM-1", patient: { patientId: "PAT-003", name: "Test Patient" }, status: "admitted",
  admittedAt: at(16), bedHistory: [bed("MED-201-A", 4500, at(16))], ...over
});

test("an ongoing stay charges every started day", () => {
  assert.equal(roomCharge(admission(), new Set(), at(16, 1)).amountCents, 450000);
  assert.equal(roomCharge(admission(), new Set(), at(18)).days, 2);
  assert.equal(roomCharge(admission(), new Set(), at(18, 1)).amountCents, 3 * 450000);
});

test("days already billed are never charged again", () => {
  const first = roomCharge(admission(), new Set(), at(18));
  assert.equal(roomCharge(admission(), new Set(first.keys), at(18)), null);
  const later = roomCharge(admission(), new Set(first.keys), at(19, 1));
  assert.deepEqual(later.keys, ["ipd:ADM-1:3", "ipd:ADM-1:4"]);
  assert.equal(later.billedDays, 2);
});

test("a bed transfer uses each bed's rate without charging the transfer day twice", () => {
  const charge = roomCharge(admission({ bedHistory: [bed("A", 4500, at(16), at(17, 12)), bed("B", 9000, at(17, 12))] }), new Set(), at(19));
  assert.deepEqual(charge.items.map((item) => [item.quantity, item.unitPriceCents]), [[2, 450000], [1, 900000]]);
  assert.equal(charge.amountCents, 1800000);
});

test("a discharged stay stops at discharge, falling back to the last bed's end", () => {
  assert.equal(roomCharge(admission({ status: "discharged", dischargedAt: at(18) }), new Set(), at(30)).days, 2);
  assert.equal(roomCharge(admission({ status: "discharged", bedHistory: [bed("A", 4500, at(16), at(17))] }), new Set(), at(30)).days, 1);
});

test("stays that cannot be priced are reported instead of billed", () => {
  for (const over of [{ bedHistory: [] }, { bedHistory: [bed("A", 0, at(16))] }, { bedHistory: [bed("A", undefined, at(16))] }, { status: "discharged" }]) {
    const charge = roomCharge(admission(over), new Set(), at(18));
    assert.ok(charge.error);
    assert.equal(charge.amountCents, null);
  }
  assert.equal(roomCharge(admission({ admittedAt: at(25) }), new Set(), at(18)), null);
});

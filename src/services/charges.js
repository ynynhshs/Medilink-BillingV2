// Room charges computed from Bed Allocation's admissions (ipd_admissions). Pure functions, no database access.
// Policy: every started 24 hours from admission is one room day, charged at the rate of the bed
// the patient occupied when that day started. A day is identified by its number within the
// admission, so a stay can be billed in parts without billing any day twice.
const DAY_MS = 24 * 60 * 60 * 1000;
const ROOM_DEPARTMENT_ID = 8;

const time = (value) => (value ? new Date(value).getTime() : NaN);
const dayKey = (admissionNumber, day) => `ipd:${admissionNumber}:${day}`;

// Returns the unbilled room charge of one admission, or null when nothing is left to bill.
// `error` is set (and amountCents is null) when the ward's data is not enough to price the stay.
function roomCharge(admission, billedKeys = new Set(), now = new Date()) {
  const reference = admission?.admissionNumber;
  const patientId = admission?.patient?.patientId;
  if (!reference || !patientId) return null;
  const charge = {
    reference, patientId, patientName: admission.patient.name || "Unnamed patient", status: admission.status || "",
    departmentId: ROOM_DEPARTMENT_ID, items: [], keys: [], days: 0, billedDays: 0, amountCents: null, error: ""
  };
  const stays = (admission.bedHistory || []).filter((stay) => Number.isFinite(time(stay.from))).sort((a, b) => time(a.from) - time(b.from));
  if (!stays.length) return { ...charge, error: "The ward has no bed history for this admission." };

  const start = Number.isFinite(time(admission.admittedAt)) ? time(admission.admittedAt) : time(stays[0].from);
  let end = now.getTime();
  if (admission.status !== "admitted") {
    const lastTo = time(stays[stays.length - 1].to);
    end = Number.isFinite(time(admission.dischargedAt)) ? time(admission.dischargedAt) : lastTo;
    if (!Number.isFinite(end)) return { ...charge, error: "The ward has no discharge date for this admission." };
  }
  if (start > end) return null;

  const totalDays = Math.max(1, Math.ceil((end - start) / DAY_MS));
  const groups = new Map();
  for (let day = 1; day <= totalDays; day += 1) {
    const key = dayKey(reference, day);
    if (billedKeys.has(key)) { charge.billedDays += 1; continue; }
    const dayStart = start + (day - 1) * DAY_MS;
    const stay = stays.filter((row) => time(row.from) <= dayStart).pop() || stays[0];
    const unitPriceCents = typeof stay.dailyRate === "number" ? Math.round(stay.dailyRate * 100) : NaN;
    if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) {
      return { ...charge, error: `The ward has no daily rate for bed ${stay.bedNumber || "(unknown)"}.` };
    }
    const index = stays.indexOf(stay);
    if (!groups.has(index)) groups.set(index, { stay, unitPriceCents, quantity: 0 });
    groups.get(index).quantity += 1;
    charge.keys.push(key);
  }
  if (!charge.keys.length) return null;

  charge.days = charge.keys.length;
  charge.items = [...groups.values()].map(({ stay, unitPriceCents, quantity }) => ({
    serviceId: null, serviceCode: `SUB-${ROOM_DEPARTMENT_ID}`,
    description: [`Room ${stay.roomNumber || "—"}, bed ${stay.bedNumber || "—"}`, stay.wardName, stay.category].filter(Boolean).join(" · "),
    category: "Room", quantity, unitPriceCents, lineTotalCents: unitPriceCents * quantity
  }));
  charge.amountCents = charge.items.reduce((sum, item) => sum + item.lineTotalCents, 0);
  return charge;
}

module.exports = { ROOM_DEPARTMENT_ID, roomCharge };

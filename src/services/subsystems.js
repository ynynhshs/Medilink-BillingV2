// Read-only access to the collections owned by the other MediLink subsystems.
// Billing never writes to these collections; it only fetches from them.
const mongoose = require("mongoose");
const { toDepartments } = require("../config/departments");
const { ROOM_DEPARTMENT_ID, roomCharge } = require("./charges");

const shared = (name) => mongoose.connection.collection(name);
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function patientName(patient) {
  return [patient.firstName, patient.middleName, patient.lastName].map((part) => String(part || "").trim()).filter(Boolean).join(" ") || "Unnamed patient";
}

function toPatient(patient) {
  return { patientId: patient.patientId, patientName: patientName(patient), status: patient.status || "" };
}

async function listDepartments() {
  const subsystems = await shared("portal_subsystems").find({}, { projection: { id: 1, name: 1 } }).toArray();
  return toDepartments(subsystems);
}

async function findDepartment(id) {
  return (await listDepartments()).find((department) => department.id === id) || null;
}

async function listPatients(search = "") {
  const text = String(search).trim().slice(0, 100);
  const filter = { patientId: { $type: "string", $ne: "" } };
  if (text) {
    const pattern = { $regex: escapeRegex(text), $options: "i" };
    filter.$or = [{ patientId: pattern }, { firstName: pattern }, { lastName: pattern }];
  }
  const patients = await shared("patients").find(filter, { projection: { patientId: 1, firstName: 1, middleName: 1, lastName: 1, status: 1 } })
    .sort({ lastName: 1, firstName: 1 }).limit(300).toArray();
  return [...patients.map(toPatient), ...await listWardOnlyPatients(patients, text)];
}

// Inpatients admitted by Bed Allocation under an ID that is not in the registry. They are never
// matched to a registry patient by name: two people can share one.
async function listWardOnlyPatients(registered, text) {
  const filter = { "patient.patientId": { $type: "string", $ne: "" } };
  if (text) {
    const pattern = { $regex: escapeRegex(text), $options: "i" };
    filter.$or = [{ "patient.patientId": pattern }, { "patient.name": pattern }];
  }
  const admissions = await shared("ipd_admissions").find(filter, { projection: { patient: 1 } }).sort({ admittedAt: -1 }).limit(300).toArray();
  const wardIds = admissions.map((row) => row.patient.patientId);
  const seen = new Set([...registered.map((row) => row.patientId), ...await shared("patients").distinct("patientId", { patientId: { $in: wardIds } })]);
  return admissions.filter(({ patient }) => !seen.has(patient.patientId) && seen.add(patient.patientId))
    .map(({ patient }) => toWardPatient(patient));
}

const toWardPatient = (patient) => ({ patientId: patient.patientId, patientName: patient.name || "Unnamed patient", status: "Inpatient", registered: false });

// Returns { _id, patientId, patientName } or null. _id is null for a patient known only to the ward.
async function resolvePatient(patientId) {
  const patient = await findPatient(patientId);
  if (patient) return { _id: patient._id, ...toPatient(patient) };
  if (typeof patientId !== "string" || !patientId) return null;
  const admission = await shared("ipd_admissions").findOne({ "patient.patientId": patientId }, { sort: { admittedAt: -1 } });
  return admission ? { _id: null, ...toWardPatient(admission.patient) } : null;
}

// Admissions of any status except cancelled; `filter` narrows them to one patient or admission.
async function listAdmissions(filter = {}) {
  return shared("ipd_admissions").find({ status: { $nin: ["cancelled", "canceled"] }, ...filter }).sort({ admittedAt: -1 }).toArray();
}

// Room charges not billed yet. `findBilledKeys` receives admission numbers and returns the charge keys already on a bill.
async function listRoomCharges(filter, findBilledKeys, now = new Date()) {
  const admissions = await listAdmissions(filter);
  const billed = new Set(await findBilledKeys(admissions.map((row) => row.admissionNumber)));
  return admissions.map((row) => roomCharge(row, billed, now)).filter(Boolean);
}

// Returns the raw patient document (needed for its _id), or null.
async function findPatient(patientId) {
  if (typeof patientId !== "string" || !patientId) return null;
  return shared("patients").findOne({ patientId });
}

// Records the chosen department holds for a patient, offered as the source of a bill.
// The other subsystems do not store prices (except room rates), so the amount is still typed in.
async function listSourceRecords(departmentId, patient) {
  if (departmentId === 3) {
    const rows = await shared("medicationOrders").find({ patientId: patient.patientId }).sort({ createdAt: -1 }).limit(50).toArray();
    return rows.map((row) => ({ reference: row.orderNumber || "", label: [row.orderNumber, [row.medicationName, `${row.prescribedDose || ""}${row.doseUnit || ""}`].filter(Boolean).join(" ")].filter(Boolean).join(" · "), status: row.orderStatus || "" }));
  }
  if (departmentId === 4 && patient._id) {
    const rows = await shared("laboratory_requests").find({ patient: patient._id, status: { $nin: ["draft", "cancelled"] } }).sort({ createdAt: -1 }).limit(50).toArray();
    return rows.map((row) => ({ reference: row.requestNumber || "", label: [row.requestNumber, (row.tests || []).map((item) => item?.testSnapshot?.testName).filter(Boolean).join(", ")].filter(Boolean).join(" · "), status: row.status || "" }));
  }
  if (departmentId === ROOM_DEPARTMENT_ID) {
    // An inpatient's room charge is fetched from the stay itself; offering a typed-in rate too would invite double billing.
    if ((await listAdmissions({ "patient.patientId": patient.patientId })).length) return [];
    const rows = await shared("ipd_room_rates").find({ dailyRate: { $type: "number", $gt: 0 } }).sort({ dailyRate: 1 }).limit(50).toArray();
    return rows.map((row) => ({ reference: "", label: `${row.category || "Room"} room rate, per day`, status: "", amountCents: Math.round(row.dailyRate * 100) }))
      .filter((row) => Number.isSafeInteger(row.amountCents));
  }
  return [];
}

module.exports = { listDepartments, findDepartment, listPatients, resolvePatient, listSourceRecords, listRoomCharges };

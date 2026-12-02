const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");
const argon2 = require("argon2");
const { connectDatabase } = require("../src/config/database");
const { BillingUser, AuditLog } = require("../src/models");
const { BILLING_ROLES, auditEntry } = require("../src/utils/access");

// Resets one Billing account's password. Accounts of other subsystems are refused.
// CHECK_ONLY=1 reports whether the account can be reset without changing anything.
async function main() {
  const username = String(process.env.RESET_USERNAME || "").trim().toLowerCase();
  const password = process.env.RESET_PASSWORD || "";
  const checkOnly = process.env.CHECK_ONLY === "1";
  if (!username) throw new Error("A username is required.");
  if (!checkOnly && (password.length < 12 || password.length > 256)) throw new Error("The password must contain 12 to 256 characters.");
  await connectDatabase(process.env.MONGODB_URI);
  const matches = await BillingUser.find({ username }).lean();
  if (matches.length !== 1) throw new Error(matches.length ? "More than one account has that username." : `No account has the username '${username}'.`);
  const [user] = matches;
  if (!BILLING_ROLES.includes(user.role)) throw new Error("That is not a Billing account, so it cannot be reset here.");
  console.log(`Account '${username}' found (role: ${user.role}, status: ${user.status || "not set"}).`);
  if (checkOnly) return;
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const result = await BillingUser.updateOne({ _id: user._id, role: user.role }, { $set: { passwordHash } });
  if (result.matchedCount !== 1) throw new Error("The account changed while resetting. Try again.");
  console.log(`Password reset for '${username}'.`);
  await AuditLog.create(auditEntry({ username: "reset-password script", role: "system" }, "password.reset", { recordType: "User", recordId: username }))
    .catch(() => console.error("Note: the password was reset, but the audit entry could not be saved."));
}

main().catch((error) => {
  console.error("Unable to reset password:", error.message);
  process.exitCode = 1;
}).finally(async () => {
  if (mongoose.connection.readyState) await mongoose.disconnect();
});

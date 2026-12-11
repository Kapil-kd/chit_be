const mongoose = require('mongoose');
const rupees = require('./rupees');

const fixedMonthSchema = new mongoose.Schema(
  {
    installment: rupees({ required: true, min: 1 }),
    payout: {
      type: Number,
      default: null,
      validate: { validator: (v) => v === null || Number.isSafeInteger(v), message: 'payout must be whole rupees' },
    },
  },
  { _id: false },
);

const chitGroupSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  // Optional short reference such as DW-01. Left unset (not empty) when there is none.
  groupCode: { type: String, trim: true, uppercase: true, maxlength: 20 },
  // company: the company holds one share, so there is one customer fewer than there are months.
  chitType: { type: String, enum: ['company', 'regular'], default: 'regular' },
  chitValue: rupees({ required: true, min: 1 }),
  // Number of months, which is also the number of shares each due is divided into.
  members: { type: Number, required: true, min: 2, max: 200 },
  // Fixed method only: the number of members when it was typed in. Null follows chitType.
  seats: { type: Number, default: null, min: 1, max: 200 },
  method: { type: String, enum: ['auction', 'discount', 'fixed'], default: 'auction' },
  // Used by both auction methods.
  commissionPercent: { type: Number, default: 0, min: 0, max: 99.99 },
  // Set when the commission was entered as an amount instead of a percentage.
  commissionAmount: { type: Number, default: null, min: 0 },
  // Discount method only: suggests each month's opening amount. Null means it is typed in.
  interestPercent: { type: Number, default: null, min: 0, max: 100 },
  // Whether month 1 is auctioned (both auction methods); each month's planned start (discount only).
  monthOneAuction: { type: Boolean, default: false },
  startDiscounts: { type: [Number], default: undefined },
  // Used by the fixed method only: one entry per month.
  schedule: { type: [fixedMonthSchema], default: undefined },
  startDate: { type: Date, required: true },
  status: { type: String, enum: ['active', 'completed'], default: 'active' },
  // Seats taken. Incremented atomically so the group can never be over-filled.
  memberCount: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
});

// Each method has its own codes: an auction chit and a fixed chit can both be A.
chitGroupSchema.index({ method: 1, groupCode: 1 }, { unique: true, partialFilterExpression: { groupCode: { $exists: true } } });

const ChitGroup = mongoose.model('ChitGroup', chitGroupSchema);

/** Drops the older index, which allowed each code only once across all methods. */
ChitGroup.updateCodeIndex = async function updateCodeIndex() {
  await ChitGroup.init();
  const indexes = await ChitGroup.collection.indexes();
  const old = indexes.find((i) => i.unique && Object.keys(i.key).join() === 'groupCode');
  if (!old) return false;
  await ChitGroup.collection.dropIndex(old.name);
  return true;
};

module.exports = ChitGroup;

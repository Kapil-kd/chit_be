/**
 * Each part payment is a receipt in Payment.entries. amountPaid, status, paidDate and mode
 * are summaries of those receipts and are only ever set here.
 */
const Payment = require('../models/Payment');
const { conflict } = require('../utils/errors');

/** Oldest first; receipts on the same date keep the order they were entered. */
const inDateOrder = (entries = []) => [...entries].sort((a, b) => a.paidDate - b.paidDate);

function summariseEntries(payment) {
  const total = payment.entries.reduce((sum, entry) => sum + entry.amount, 0);
  if (total > payment.amountDue) {
    throw conflict(`Receipts cannot add up to more than the ${payment.amountDue} due for this month`);
  }
  const latest = inDateOrder(payment.entries).at(-1);
  payment.amountPaid = total;
  payment.status = total === 0 ? 'pending' : total === payment.amountDue ? 'paid' : 'partial';
  payment.paidDate = latest?.paidDate ?? null;
  payment.mode = latest?.mode ?? 'cash';
}

/**
 * Applies a change to a payment's receipts and saves it. If someone else saved first,
 * the change is re-applied to the fresh record, so totals can never overshoot.
 * @param load   returns the current Payment document
 * @param change edits payment.entries
 */
async function changeReceipts(load, change) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const payment = await load();
    change(payment);
    summariseEntries(payment);
    try {
      return await payment.save();
    } catch (error) {
      if (error.name !== 'VersionError' && error.name !== 'DocumentNotFoundError') throw error;
    }
  }
  throw conflict('This payment is being changed elsewhere. Try again');
}

/** Payments saved before receipts were kept become a single receipt. Safe to run on every start. */
async function addMissingReceipts() {
  const old = await Payment.find({ amountPaid: { $gt: 0 }, 'entries.0': { $exists: false } }).lean();
  for (const payment of old) {
    const receipt = {
      amount: payment.amountPaid,
      mode: payment.mode,
      paidDate: payment.paidDate ?? new Date(),
    };
    await Payment.updateOne({ _id: payment._id, 'entries.0': { $exists: false } }, { $set: { entries: [receipt] } });
  }
  return old.length;
}

module.exports = { inDateOrder, changeReceipts, addMissingReceipts };

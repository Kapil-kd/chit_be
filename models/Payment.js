const mongoose = require('mongoose');
const rupees = require('./rupees');

const MODES = ['cash', 'upi', 'bank'];

/** One amount received. */
const receiptSchema = new mongoose.Schema({
  amount: rupees({ required: true, min: 1 }),
  mode: { type: String, enum: MODES, default: 'cash' },
  paidDate: { type: Date, required: true },
});

const paymentSchema = new mongoose.Schema(
  {
    chitGroupId: { type: mongoose.Schema.Types.ObjectId, ref: 'ChitGroup', required: true },
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true },
    installmentNo: { type: Number, required: true, min: 1 },
    amountDue: rupees({ required: true }),
    entries: [receiptSchema],
    // Summaries of the receipts, kept by services/paymentHistory.js.
    amountPaid: rupees({ default: 0 }),
    paidDate: { type: Date, default: null },
    mode: { type: String, enum: MODES, default: 'cash' },
    status: { type: String, enum: ['paid', 'partial', 'pending'], default: 'pending' },
  },
  // A save fails if the record changed since it was read.
  { optimisticConcurrency: true },
);

// One record per member per installment, holding all its receipts.
paymentSchema.index({ chitGroupId: 1, memberId: 1, installmentNo: 1 }, { unique: true });

module.exports = mongoose.model('Payment', paymentSchema);
module.exports.MODES = MODES;

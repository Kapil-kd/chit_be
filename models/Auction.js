const mongoose = require('mongoose');
const rupees = require('./rupees');

const auctionSchema = new mongoose.Schema({
  chitGroupId: { type: mongoose.Schema.Types.ObjectId, ref: 'ChitGroup', required: true },
  installmentNo: { type: Number, required: true, min: 1 },
  auctionDate: { type: Date, default: Date.now },
  auctionStart: rupees({ required: true }),
  auctionEnd: rupees({ required: true, min: 1 }),
  // Factor method only: set when the standard factor was changed for this month.
  factor: { type: Number, default: null },
  // Factor method only: set when the auction start came from a typed amount or percentage.
  customStart: { type: Number, default: null },
  // True when nobody took the chit: there is no winner and every member pays in full.
  noBid: { type: Boolean, default: false },
  // True when it was recorded by bid amount, so the schedule shows the bids as they were typed.
  byBid: { type: Boolean, default: false },
  winnerMemberId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Member',
    required() {
      return !this.noBid;
    },
  },
  kasarFinal: rupees({ required: true }),
  perMemberAmount: rupees({ required: true }),
  // A percentage, not money. Null for the last installment.
  interestPerMonth: { type: Number, default: null },
  status: { type: String, enum: ['pending', 'completed'], default: 'completed' },
});

auctionSchema.index({ chitGroupId: 1, installmentNo: 1 }, { unique: true });
// A member can win only once per group.
// Months with no bid have no winner, so they are left out of this index.
const winnerKey = { chitGroupId: 1, winnerMemberId: 1 };
auctionSchema.index(winnerKey, { unique: true, partialFilterExpression: { winnerMemberId: { $type: 'objectId' } } });

const Auction = mongoose.model('Auction', auctionSchema);

/** Replaces the older winner index, which would allow only one month without a winner. */
Auction.updateWinnerIndex = async function updateWinnerIndex() {
  await Auction.init().catch(() => {});
  await Auction.createCollection();
  const indexes = await Auction.collection.indexes();
  const old = indexes.find((i) => i.key.winnerMemberId && !i.partialFilterExpression);
  if (!old) return false;
  await Auction.collection.dropIndex(old.name);
  await Auction.createIndexes();
  return true;
};

module.exports = Auction;

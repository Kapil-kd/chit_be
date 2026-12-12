const express = require('express');
const ChitGroup = require('../models/ChitGroup');
const Auction = require('../models/Auction');
const Payment = require('../models/Payment');
const service = require('../services/chitService');
const { calculateInstallment, calculateDiscountInstallment, calculateSchedule, firstAuctionNo, amountFromPercent, bidStartFromPercent, baseValues } = require('../services/chitCalculator');
const input = require('../utils/input');
const { badRequest, conflict } = require('../utils/errors');

const router = express.Router({ mergeParams: true });

function readInstallmentNo(group, raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > group.members) {
    throw badRequest(`installmentNo must be from 1 to ${group.members}`);
  }
  return n;
}

// In a fixed chit this records who takes each month's published payout.

/** Why an auction cannot be recorded for installment n right now, or null if it can. */
function blockedReason(group, n, auctions) {
  const fixed = group.method === 'fixed';
  const first = firstAuctionNo(group);
  if (n < first) return badRequest(fixed ? 'Month 1 is the company month' : 'Installment 1 cannot have an auction');
  const done = new Set(auctions.filter((a) => a.status === 'completed').map((a) => a.installmentNo));
  if (done.has(n)) return conflict(`${fixed ? 'The payout' : 'Auction'} for installment ${n} is already recorded`);
  // Fixed payouts do not depend on earlier months, so they can be assigned in any order.
  if (!fixed && n > first && !done.has(n - 1)) return conflict(`Record the auction for installment ${n - 1} first`);
  return null;
}

/**
 * The calculated month. The bid is { auctionEnd, percent? or factor? } for the factor method and
 * { discountStart, discount } for the discount method; a fixed chit has none.
 */
function monthRow(group, n, given = {}) {
  // Nobody bid: the whole amount after commission stands (no kasar) unless another amount is given.
  if (given.noBid) {
    const { amountAfterCommission } = baseValues(group);
    return calculateInstallment(group, n, given.auctionEnd ?? amountAfterCommission, null, amountAfterCommission);
  }
  // A final bid given as a percentage is turned into rupees first.
  const bid = given.bidPercent === undefined ? given : { ...given, auctionEnd: amountFromPercent(group, n, given.bidPercent) };
  if (group.method === 'fixed') return calculateSchedule(group).installments[n - 1];
  if (group.method === 'discount') return calculateDiscountInstallment(group, n, bid);
  // A start typed as an amount wins over a percentage, which wins over a factor.
  const start = bid.auctionStart ?? (bid.percent !== undefined ? amountFromPercent(group, n, bid.percent) : null);
  return calculateInstallment(group, n, bid.auctionEnd ?? null, start === null ? (bid.factor ?? null) : null, start);
}

/** Reads the bid fields that this group's method uses, converting each with `read`. */
function readBid(group, source, read) {
  const names = { auction: ['auctionEnd', 'bidPercent', 'auctionStart', 'percent', 'factor'], discount: ['discountStart', 'discount'], fixed: [] }[group.method ?? 'auction'];
  const bid = {};
  for (const name of names) {
    // The percentage and factor are decimals; the calculator checks them. Everything else is money.
    const convert = ['factor', 'percent', 'bidPercent'].includes(name) ? Number : read;
    if (source[name] !== undefined && source[name] !== null && source[name] !== '') bid[name] = convert(source[name], name);
  }
  return bid;
}

/** Only the factor method can close a month with no bid. */
function requireNoBidAllowed(group) {
  if ((group.method ?? 'auction') !== 'auction') throw badRequest('Only an auction chit can be marked as not bid');
  return true;
}

/**
 * Everything the auction screen needs, and a dry run of a bid:
 * GET /:instNo/preview?auctionEnd=409000&percent=0.6  (factor method)
 * GET /:instNo/preview?discountStart=20000&discount=30000  (discount method)
 */
router.get('/:instNo/preview', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const n = readInstallmentNo(group, req.params.instNo);
  const { members, auctions } = await service.loadGroupData(group);
  const winners = new Set(auctions.map((a) => String(a.winnerMemberId)));
  const bid = readBid(group, req.query, Number);
  // An opening bid given as a percentage is turned into the start it stands for.
  const { bidStartPercent } = req.query;
  if (bidStartPercent !== undefined && bidStartPercent !== '' && (group.method ?? 'auction') === 'auction') {
    bid.auctionStart = group.chitValue - bidStartFromPercent(group, n, Number(bidStartPercent));
  }
  if (req.query.noBid === 'true') bid.noBid = requireNoBidAllowed(group);
  const hasBid = bid.noBid || [bid.auctionEnd, bid.bidPercent, bid.discount].some((value) => value !== undefined);
  const blocked = blockedReason(group, n, auctions);
  const done = auctions.find((x) => x.installmentNo === n);

  res.json({
    // What is already saved for a month with no bid, which can still be changed.
    recorded: done?.noBid ? { noBid: true, auctionEnd: done.auctionEnd, hasPayments: Boolean(await paidFor(group, n)) } : null,
    // The month before any bid, with the changed start, percentage or factor if one was sent.
    installment: monthRow(group, n, { ...bid, auctionEnd: undefined, bidPercent: undefined, discount: undefined, noBid: false }),
    result: hasBid ? monthRow(group, n, bid) : null,
    blockedReason: blocked?.message ?? null,
    eligibleMembers: members.filter((m) => !winners.has(String(m._id))).map(({ _id, name }) => ({ _id, name })),
  });
});

router.post('/:instNo', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const n = readInstallmentNo(group, req.params.instNo);
  const body = req.body ?? {};
  const { members, auctions } = await service.loadGroupData(group);

  const blocked = blockedReason(group, n, auctions);
  if (blocked) throw blocked;

  const fixed = group.method === 'fixed';
  const noBid = body.noBid === true && requireNoBidAllowed(group);
  const bid = noBid ? { noBid } : readBid(group, body, input.integer);
  if (noBid && body.auctionEnd != null) bid.auctionEnd = input.integer(body.auctionEnd, 'auctionEnd');
  if (group.method === 'discount' && bid.discount === undefined) throw badRequest('discount is required');
  if (!noBid && !fixed && group.method !== 'discount' && bid.auctionEnd === undefined && bid.bidPercent === undefined) {
    throw badRequest('auctionEnd or bidPercent is required');
  }
  const row = monthRow(group, n, bid);
  const auctionEnd = fixed ? row.payout : row.auctionEnd;
  const auctionStart = fixed ? row.payout : row.auctionStart;

  const winnerId = typeof body.winnerMemberId === 'string' ? body.winnerMemberId : '';
  if (!noBid && !members.some((m) => String(m._id) === winnerId)) {
    throw badRequest('winnerMemberId must be a member of this chit group');
  }
  if (!noBid && auctions.some((a) => String(a.winnerMemberId) === winnerId)) {
    throw conflict('This member has already won an auction in this group');
  }

  // The unique indexes on Auction also stop two simultaneous saves.
  const auction = await Auction.create({
    chitGroupId: group._id,
    installmentNo: n,
    auctionDate: input.date(body.auctionDate, 'auctionDate', { fallback: new Date() }),
    auctionStart,
    auctionEnd,
    factor: bid.auctionStart === undefined && bid.percent === undefined && bid.factor !== undefined ? row.factor : null,
    // Kept whenever the start did not come from the standard rule, so the schedule shows the same figure.
    customStart: noBid || bid.auctionStart !== undefined || bid.percent !== undefined ? row.auctionStart : null,
    noBid,
    byBid: !noBid && body.byBid === true && (group.method ?? 'auction') === 'auction',
    winnerMemberId: noBid ? undefined : winnerId,
    kasarFinal: row.kasarFinal,
    perMemberAmount: row.perMemberAmount,
    interestPerMonth: row.interestPerMonth,
    status: 'completed',
  });

  if (auctions.length + 1 === group.members - firstAuctionNo(group) + 1) {
    await ChitGroup.updateOne({ _id: group._id }, { status: 'completed' });
  }
  res.status(201).json(auction);
});

/** Whether any money has been received for installment n. */
function paidFor(group, n) {
  return Payment.exists({ chitGroupId: group._id, installmentNo: n, amountPaid: { $gt: 0 } });
}

/**
 * The saved month with no bid that is about to be changed or removed. A month with a winner
 * is final, and so is one that money has already been received for.
 */
async function editableNoBid(req) {
  const group = await service.findGroup(req.params.id);
  const n = readInstallmentNo(group, req.params.instNo);
  const auction = await Auction.findOne({ chitGroupId: group._id, installmentNo: n });
  if (!auction?.noBid) throw conflict('Only an installment marked as not bid can be changed');
  if (await paidFor(group, n)) throw conflict(`Delete the payments for installment ${n} first`);
  return { group, n, auction };
}

router.put('/:instNo', async (req, res) => {
  const { group, n, auction } = await editableNoBid(req);
  const row = monthRow(group, n, { noBid: true, auctionEnd: input.integer(req.body?.auctionEnd, 'auctionEnd') });
  auction.set({
    auctionEnd: row.auctionEnd,
    kasarFinal: row.kasarFinal,
    perMemberAmount: row.perMemberAmount,
    interestPerMonth: row.interestPerMonth,
  });
  await auction.save();
  // Records with nothing received still hold the old amount due.
  await Payment.deleteMany({ chitGroupId: group._id, installmentNo: n, amountPaid: 0 });
  res.json(auction);
});

/**
 * Removes a recorded auction (or fixed payout), so that month is open again.
 * In an auction chit the amount due comes from the auction, so money received for the month
 * has to be deleted first. A fixed chit's dues do not change.
 */
router.delete('/:instNo', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const n = readInstallmentNo(group, req.params.instNo);
  const auction = await Auction.findOne({ chitGroupId: group._id, installmentNo: n });
  if (!auction) throw conflict(`Nothing is recorded for installment ${n}`);
  const fixed = group.method === 'fixed';
  if (!fixed && (await paidFor(group, n))) throw conflict(`Delete the payments for installment ${n} first`);

  await auction.deleteOne();
  // Records with nothing received still hold the old amount due.
  if (!fixed) await Payment.deleteMany({ chitGroupId: group._id, installmentNo: n, amountPaid: 0 });
  await ChitGroup.updateOne({ _id: group._id }, { status: 'active' });
  res.status(204).end();
});

module.exports = router;

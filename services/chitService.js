/** Combines stored records with the calculator. No chit maths lives outside chitCalculator. */
const ChitGroup = require('../models/ChitGroup');
const Member = require('../models/Member');
const Auction = require('../models/Auction');
const Payment = require('../models/Payment');
const { baseValues, calculateSchedule, firstAuctionNo, seatCount } = require('./chitCalculator');
const { installmentDate, today } = require('../utils/dates');
const { objectId } = require('../utils/input');
const { notFound } = require('../utils/errors');

async function findGroup(id) {
  const group = await ChitGroup.findById(objectId(id, 'Chit group')).lean();
  if (!group) throw notFound('Chit group not found');
  return group;
}

/**
 * Calculated schedule enriched with dates, winners and billing flags.
 *  isFinal: the amount can no longer change, so payments may be recorded.
 *  isDue:   the amount is final and billed, so anything unpaid is a pending due.
 */
function buildSchedule(group, auctions, members = []) {
  const completed = auctions.filter((a) => a.status === 'completed');
  const byNo = new Map(completed.map((a) => [a.installmentNo, a]));
  const names = new Map(members.map((m) => [String(m._id), m.name]));
  const schedule = calculateSchedule(
    group,
    Object.fromEntries(completed.map((a) => [a.installmentNo, a.auctionEnd])),
    Object.fromEntries(completed.map((a) => [a.installmentNo, a.auctionStart])),
    Object.fromEntries(completed.map((a) => [a.installmentNo, a.factor ?? null])),
    Object.fromEntries(completed.map((a) => [a.installmentNo, a.customStart ?? null])),
  );
  const now = today();

  schedule.installments = schedule.installments.map((row) => {
    const auction = byNo.get(row.installmentNo);
    const date = installmentDate(group.startDate, row.installmentNo);
    const isFinal = !row.isEstimate;
    return {
      ...row,
      date,
      isFinal,
      // Fixed amounts fall due on their date; auction amounts once the auction is held.
      isDue: group.method === 'fixed' ? date <= now : Boolean(auction) || (isFinal && date <= now),
      auctionCompleted: Boolean(auction),
      auctionDate: auction?.auctionDate ?? null,
      noBid: Boolean(auction?.noBid),
      // The opening and final bids of a month recorded by bid amount: what the winner gives up.
      byBid: Boolean(auction?.byBid),
      bidStart: auction?.byBid ? group.chitValue - row.auctionStart : null,
      bidEnd: auction?.byBid ? group.chitValue - row.auctionEnd : null,
      winnerMemberId: auction?.winnerMemberId ? String(auction.winnerMemberId) : null,
      winnerName: auction?.noBid ? 'Not bid' : auction ? names.get(String(auction.winnerMemberId)) ?? null : null,
    };
  });
  return schedule;
}

const paymentKey = (memberId, installmentNo) => `${memberId}:${installmentNo}`;
const paidMap = (payments) => new Map(payments.map((p) => [paymentKey(p.memberId, p.installmentNo), p.amountPaid]));

/** Unpaid billed amount for one member, optionally only for months before `beforeNo`. */
function memberDue(schedule, paid, memberId, beforeNo = Infinity) {
  return schedule.installments
    .filter((r) => r.isDue && r.installmentNo < beforeNo)
    .reduce((sum, r) => sum + Math.max(0, r.perMemberAmount - (paid.get(paymentKey(memberId, r.installmentNo)) ?? 0)), 0);
}

/** Collection and pending dues across all members for one group. */
function summarise(schedule, members, payments) {
  const paid = paidMap(payments);
  return {
    totalCollection: payments.reduce((sum, p) => sum + p.amountPaid, 0),
    pendingDues: members.reduce((sum, m) => sum + memberDue(schedule, paid, m._id), 0),
  };
}

/** The first installment still waiting for its auction, or null when all are done. */
function nextAuctionNo(group, auctions) {
  const done = new Set(auctions.filter((a) => a.status === 'completed').map((a) => a.installmentNo));
  for (let n = firstAuctionNo(group); n <= group.members; n += 1) if (!done.has(n)) return n;
  return null;
}

async function loadGroupData(group) {
  const filter = { chitGroupId: group._id };
  const [members, auctions, payments] = await Promise.all([
    Member.find(filter).sort({ joinedAt: 1, _id: 1 }).lean(),
    Auction.find(filter).lean(),
    Payment.find(filter).lean(),
  ]);
  return { members, auctions, payments, schedule: buildSchedule(group, auctions, members) };
}

function groupSummary(group, data) {
  const fixed = group.method === 'fixed';
  const { commission, amountAfterCommission } = fixed ? { commission: null, amountAfterCommission: null } : baseValues(group);
  const reached = data.schedule.installments.filter((r) => r.date <= today());
  return {
    ...group,
    method: group.method ?? 'auction',
    // The latest month whose date has arrived (month 1 before the chit starts).
    currentInstallmentNo: reached.length || 1,
    commission,
    amountAfterCommission,
    memberCount: data.members.length,
    chitType: group.chitType ?? 'regular',
    seats: seatCount(group),
    completedAuctions: data.auctions.length,
    firstAuctionNo: firstAuctionNo(group),
    auctionCount: group.members - firstAuctionNo(group) + 1,
    nextAuctionNo: nextAuctionNo(group, data.auctions),
    totalPerMember: data.schedule.totalPerMember,
    ...summarise(data.schedule, data.members, data.payments),
  };
}

module.exports = { findGroup, buildSchedule, summarise, paidMap, memberDue, nextAuctionNo, loadGroupData, groupSummary };

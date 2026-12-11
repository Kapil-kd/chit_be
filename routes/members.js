const express = require('express');
const enrolment = require('../services/enrolment');
const { seatCount } = require('../services/chitCalculator');
const service = require('../services/chitService');
const { inDateOrder } = require('../services/paymentHistory');
const input = require('../utils/input');
const { badRequest, notFound } = require('../utils/errors');

const router = express.Router({ mergeParams: true });

router.get('/', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const { members, schedule } = await service.loadGroupData(group);
  const wins = new Map(schedule.installments.filter((r) => r.winnerMemberId).map((r) => [r.winnerMemberId, r]));
  res.json(
    members.map((member) => {
      const win = wins.get(String(member._id));
      return {
        ...member,
        // The amount taken: the published payout (fixed) or the winning bid (auction).
        won: win ? { installmentNo: win.installmentNo, date: win.date, amount: win.payout ?? win.auctionEnd } : null,
      };
    }),
  );
});

/** Adds customers to the group: { customerIds: [...] } */
router.post('/', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const customers = await enrolment.findCustomers(req.body?.customerIds, seatCount(group));
  if (customers.length === 0) throw badRequest('Select at least one customer');
  res.status(201).json(await enrolment.enrol(group, customers));
});

router.get('/:mid/ledger', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const memberId = input.objectId(req.params.mid, 'Member');
  const { members, payments, schedule } = await service.loadGroupData(group);
  const member = members.find((m) => String(m._id) === memberId);
  if (!member) throw notFound('Member not found in this chit group');

  const mine = new Map(payments.filter((p) => String(p.memberId) === memberId).map((p) => [p.installmentNo, p]));
  let runningBalance = 0;
  const rows = schedule.installments.map((row) => {
    const payment = mine.get(row.installmentNo);
    const paid = payment?.amountPaid ?? 0;
    const billed = row.isDue || paid > 0;
    const balance = billed ? row.perMemberAmount - paid : 0;
    runningBalance += balance;
    let status = 'upcoming';
    if (billed) status = balance === 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
    return {
      installmentNo: row.installmentNo,
      date: row.date,
      due: row.perMemberAmount,
      isEstimate: row.isEstimate,
      isDue: row.isDue,
      paid,
      balance,
      runningBalance,
      paidDate: payment?.paidDate ?? null,
      mode: payment?.mode ?? null,
      paymentId: payment?._id ?? null,
      entries: inDateOrder(payment?.entries),
      status,
      won: row.winnerMemberId === memberId,
    };
  });

  const billedRows = rows.filter((r) => r.status !== 'upcoming');
  res.json({
    group: { _id: group._id, name: group.name },
    member,
    rows,
    totals: {
      billed: billedRows.reduce((sum, r) => sum + r.due, 0),
      paid: rows.reduce((sum, r) => sum + r.paid, 0),
      balance: runningBalance,
    },
  });
});

module.exports = router;

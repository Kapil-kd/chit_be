const express = require('express');
const Payment = require('../models/Payment');
const service = require('../services/chitService');
const { inDateOrder, changeReceipts } = require('../services/paymentHistory');
const input = require('../utils/input');
const { badRequest, conflict, notFound } = require('../utils/errors');

const router = express.Router({ mergeParams: true });
const { MODES } = Payment;

function findRow(schedule, installmentNo) {
  const row = schedule.installments.find((r) => r.installmentNo === installmentNo);
  if (!row) throw badRequest(`installmentNo must be from 1 to ${schedule.installments.length}`);
  return row;
}

/** Amount, mode and date of one receipt, new or corrected. */
function readReceipt(body, amountField) {
  const amount = input.integer(body[amountField], amountField);
  if (amount <= 0) throw badRequest(`${amountField} must be greater than 0`);
  const mode = body.mode ?? 'cash';
  if (!MODES.includes(mode)) throw badRequest(`mode must be one of: ${MODES.join(', ')}`);
  return { amount, mode, paidDate: input.date(body.paidDate, 'paidDate', { fallback: new Date() }) };
}

/** Changes one existing receipt of this group's payment. */
async function changeReceipt(req, change) {
  const group = await service.findGroup(req.params.id);
  const filter = { _id: input.objectId(req.params.pid, 'Payment'), chitGroupId: group._id };
  const entryId = input.objectId(req.params.eid, 'Receipt');
  return changeReceipts(
    async () => {
      const payment = await Payment.findOne(filter);
      if (!payment?.entries.id(entryId)) throw notFound('Receipt not found');
      return payment;
    },
    (payment) => change(payment.entries.id(entryId)),
  );
}

router.get('/', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const { members, payments, schedule } = await service.loadGroupData(group);
  const row = findRow(schedule, Number(req.query.instNo));
  const byMember = new Map(
    payments.filter((p) => p.installmentNo === row.installmentNo).map((p) => [String(p.memberId), p]),
  );
  const paid = service.paidMap(payments);

  const list = members.map((member) => {
    const payment = byMember.get(String(member._id));
    const amountPaid = payment?.amountPaid ?? 0;
    return {
      memberId: member._id,
      paymentId: payment?._id ?? null,
      name: member.name,
      phone: member.phone,
      amountDue: row.perMemberAmount,
      // Still unpaid from earlier months.
      previousDue: service.memberDue(schedule, paid, member._id, row.installmentNo),
      amountPaid,
      balance: row.perMemberAmount - amountPaid,
      status: payment?.status ?? 'pending',
      paidDate: payment?.paidDate ?? null,
      mode: payment?.mode ?? null,
      entries: inDateOrder(payment?.entries),
    };
  });
  const sum = (key) => list.reduce((total, item) => total + item[key], 0);

  res.json({
    installment: row,
    members: list,
    totals: { due: sum('amountDue'), paid: sum('amountPaid'), balance: sum('balance'), previousDue: sum('previousDue') },
  });
});

/** Records money received as a new receipt: { memberId, installmentNo, amountPaid, mode, paidDate } */
router.post('/', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const body = req.body ?? {};
  const installmentNo = input.integer(body.installmentNo, 'installmentNo');
  const receipt = readReceipt(body, 'amountPaid');

  const { members, schedule } = await service.loadGroupData(group);
  if (!members.some((m) => String(m._id) === body.memberId)) {
    throw badRequest('memberId must be a member of this chit group');
  }
  const row = findRow(schedule, installmentNo);
  if (!row.isFinal) {
    throw conflict(`Record the auction for installment ${installmentNo} before taking payments; its amount is only an estimate`);
  }

  const key = { chitGroupId: group._id, memberId: body.memberId, installmentNo };
  await Payment.updateOne(key, { $setOnInsert: { amountDue: row.perMemberAmount } }, { upsert: true });

  const payment = await changeReceipts(
    () => Payment.findOne(key),
    (current) => {
      const left = current.amountDue - current.amountPaid;
      if (receipt.amount > left) throw conflict(`Only ${left} is left to pay for this installment`);
      current.entries.push(receipt);
    },
  );
  res.status(201).json(payment);
});

/** Corrects one receipt: { amount, mode, paidDate } */
router.put('/:pid/entries/:eid', async (req, res) => {
  const receipt = readReceipt(req.body ?? {}, 'amount');
  res.json(await changeReceipt(req, (entry) => entry.set(receipt)));
});

router.delete('/:pid/entries/:eid', async (req, res) => {
  await changeReceipt(req, (entry) => entry.deleteOne());
  res.status(204).end();
});

module.exports = router;

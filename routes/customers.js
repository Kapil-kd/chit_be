const express = require('express');
const ChitGroup = require('../models/ChitGroup');
const Customer = require('../models/Customer');
const service = require('../services/chitService');
const input = require('../utils/input');
const { notFound } = require('../utils/errors');

const router = express.Router();

/** Paid and unpaid amounts for every seat every customer holds. */
async function seatsByCustomer() {
  const groups = await ChitGroup.find().sort({ createdAt: -1 }).lean();
  const result = new Map();
  for (const group of groups) {
    const { members, payments, schedule } = await service.loadGroupData(group);
    const paid = service.paidMap(payments);
    for (const member of members.filter((m) => m.customerId)) {
      const seats = result.get(String(member.customerId)) ?? [];
      seats.push({
        chitGroupId: group._id,
        chitName: group.name,
        method: group.method ?? 'auction',
        memberId: member._id,
        paid: payments.filter((p) => String(p.memberId) === String(member._id)).reduce((s, p) => s + p.amountPaid, 0),
        due: service.memberDue(schedule, paid, member._id),
      });
      result.set(String(member.customerId), seats);
    }
  }
  return result;
}

function withTotals(customer, seats = []) {
  const sum = (key) => seats.reduce((total, seat) => total + seat[key], 0);
  return { ...customer, chitCount: seats.length, paid: sum('paid'), due: sum('due') };
}

router.get('/', async (req, res) => {
  const [customers, seats] = await Promise.all([
    Customer.find().sort({ name: 1, createdAt: 1 }).collation({ locale: 'en' }).lean(),
    seatsByCustomer(),
  ]);
  res.json(customers.map((c) => withTotals(c, seats.get(String(c._id)))));
});

router.post('/', async (req, res) => {
  const body = req.body ?? {};
  const customer = await Customer.create({
    name: input.text(body.name, 'name', { required: true }),
    phone: input.text(body.phone, 'phone', { max: 20 }),
    address: input.text(body.address, 'address', { max: 300 }),
  });
  res.status(201).json(customer);
});

router.get('/:cid', async (req, res) => {
  const customer = await Customer.findById(input.objectId(req.params.cid, 'Customer')).lean();
  if (!customer) throw notFound('Customer not found');
  const seats = (await seatsByCustomer()).get(String(customer._id)) ?? [];
  res.json({ ...withTotals(customer, seats), chits: seats });
});

module.exports = router;

/** Putting customers into chit groups. */
const mongoose = require('mongoose');
const ChitGroup = require('../models/ChitGroup');
const Customer = require('../models/Customer');
const Member = require('../models/Member');
const { seatCount } = require('./chitCalculator');
const { badRequest, conflict } = require('../utils/errors');

/** Loads the chosen customers, in the order chosen. */
async function findCustomers(ids, groupSize) {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
    throw badRequest('customerIds must be a list of customer ids');
  }
  if (new Set(ids).size !== ids.length) throw badRequest('The same customer is selected twice');
  if (ids.length > groupSize) throw conflict(`This group takes only ${groupSize} members`);
  const found = await Customer.find({ _id: { $in: ids } }).lean();
  if (found.length !== ids.length) throw badRequest('One of the selected customers does not exist');
  const byId = new Map(found.map((c) => [String(c._id), c]));
  return ids.map((id) => byId.get(id));
}

async function enrol(group, customers) {
  const already = await Member.find({ chitGroupId: group._id, customerId: { $in: customers.map((c) => c._id) } }).lean();
  if (already.length) throw conflict(`Already in this group: ${already.map((m) => m.name).join(', ')}`);

  // Claim the seats first; the filter makes this fail if there is not room for all of them.
  const seats = await ChitGroup.updateOne(
    { _id: group._id, memberCount: { $lte: seatCount(group) - customers.length } },
    { $inc: { memberCount: customers.length } },
  );
  if (seats.modifiedCount === 0) throw conflict(`Not enough free places: this group takes ${seatCount(group)} members`);

  const now = Date.now();
  const docs = customers.map((c, i) => ({
    _id: new mongoose.Types.ObjectId(),
    chitGroupId: group._id,
    customerId: c._id,
    name: c.name,
    phone: c.phone,
    address: c.address,
    joinedAt: new Date(now + i),
  }));
  try {
    return await Member.insertMany(docs);
  } catch (error) {
    await Member.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
    await ChitGroup.updateOne({ _id: group._id }, { $inc: { memberCount: -customers.length } });
    throw error;
  }
}

/**
 * Members saved before the customer list existed get a customer record.
 * Same name and phone means the same person. Safe to run on every start.
 */
async function linkMembersToCustomers() {
  const orphans = await Member.find({ customerId: { $exists: false } }).sort({ joinedAt: 1 }).lean();
  for (const member of orphans) {
    const matches = await Customer.find({ name: member.name, phone: member.phone }).lean();
    let customer = null;
    for (const candidate of matches) {
      if (!(await Member.exists({ chitGroupId: member.chitGroupId, customerId: candidate._id }))) {
        customer = candidate;
        break;
      }
    }
    customer ??= await Customer.create({ name: member.name, phone: member.phone, address: member.address });
    await Member.updateOne({ _id: member._id }, { customerId: customer._id });
  }
  return orphans.length;
}

module.exports = { findCustomers, enrol, linkMembersToCustomers };

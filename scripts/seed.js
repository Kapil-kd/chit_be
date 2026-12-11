/** Creates the 5,00,000 / 20 member / 3% sample chit. Re-running replaces only that sample. */
const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDb } = require('../config/db');
const ChitGroup = require('../models/ChitGroup');
const Member = require('../models/Member');
const Auction = require('../models/Auction');
const Payment = require('../models/Payment');
const { calculateInstallment } = require('../services/chitCalculator');
const { installmentDate } = require('../utils/dates');
const Customer = require('../models/Customer');
const fixedTemplates = require('../services/fixedTemplates');
const { enrol, linkMembersToCustomers } = require('../services/enrolment');

const SAMPLE_NAME = 'Sample Chit 5 Lakh';
const NAMES = [
  'Arun', 'Bhavani', 'Chandran', 'Deepa', 'Elango', 'Fathima', 'Ganesh', 'Hema', 'Ilango', 'Janaki',
  'Karthik', 'Lakshmi', 'Murugan', 'Nithya', 'Prakash', 'Revathi', 'Suresh', 'Uma', 'Vignesh', 'Yamuna',
];
const FIXED_NAME = 'Sample Diwali Chit 2 Lakh';
const BIDS = [
  { installmentNo: 2, auctionEnd: 409000 },
  { installmentNo: 3, auctionEnd: 413000 },
];

async function seed() {
  await linkMembersToCustomers();
  const old = await ChitGroup.find({ name: { $in: [SAMPLE_NAME, FIXED_NAME] } }).select('_id').lean();
  const ids = old.map((g) => g._id);
  await Promise.all([Member, Auction, Payment].map((model) => model.deleteMany({ chitGroupId: { $in: ids } })));
  await ChitGroup.deleteMany({ _id: { $in: ids } });

  const group = await ChitGroup.create({
    name: SAMPLE_NAME,
    chitValue: 500000,
    members: 20,
    commissionPercent: 3,
    startDate: new Date('2026-10-01'),
  });

  // Re-use sample customers from an earlier run instead of duplicating them.
  const customers = [];
  for (const [i, name] of NAMES.entries()) {
    const phone = `90000000${String(i + 1).padStart(2, '0')}`;
    customers.push((await Customer.findOne({ name, phone })) ?? (await Customer.create({ name, phone })));
  }
  const members = await enrol(group, customers);

  for (const [i, { installmentNo, auctionEnd }] of BIDS.entries()) {
    const row = calculateInstallment(group, installmentNo, auctionEnd);
    await Auction.create({
      chitGroupId: group._id,
      installmentNo,
      auctionDate: installmentDate(group.startDate, installmentNo),
      auctionStart: row.auctionStart,
      auctionEnd,
      winnerMemberId: members[i + 1]._id,
      kasarFinal: row.kasarFinal,
      perMemberAmount: row.perMemberAmount,
      interestPerMonth: row.interestPerMonth,
    });
  }

  const [template] = fixedTemplates;
  const fixed = await ChitGroup.create({
    name: FIXED_NAME,
    method: 'fixed',
    chitValue: template.chitValue,
    members: template.members,
    schedule: template.schedule,
    startDate: new Date('2026-10-01'),
  });
  await enrol(fixed, customers.slice(0, template.members));

  console.log(`Seeded "${FIXED_NAME}" (fixed method) with ${template.members} members.`);
  console.log(`Seeded "${SAMPLE_NAME}" with ${members.length} members and ${BIDS.length} auctions.`);
}

connectDb(env.mongoUri)
  .then(seed)
  .catch((error) => {
    console.error(`Seed failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());

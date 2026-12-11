const express = require('express');
const ChitGroup = require('../models/ChitGroup');
const Member = require('../models/Member');
const Auction = require('../models/Auction');
const Payment = require('../models/Payment');
const service = require('../services/chitService');
const enrolment = require('../services/enrolment');
const fixedTemplates = require('../services/fixedTemplates');
const { baseValues, calculateSchedule, resolveFixedMonth, resolveStartMonth, firstAuctionNo, seatCount, interestTable } = require('../services/chitCalculator');
const input = require('../utils/input');
const { badRequest, conflict } = require('../utils/errors');

const router = express.Router();

/** The commission as sent: a percentage, or a flat amount when commissionType is 'amount'. */
function readCommission(body) {
  const type = body.commissionType ?? 'percent';
  if (!['percent', 'amount'].includes(type)) throw badRequest('commissionType must be percent or amount');
  if (type === 'percent') return { commissionPercent: body.commissionPercent, commissionAmount: null };
  return { commissionPercent: 0, commissionAmount: input.integer(body.commissionAmount, 'commissionAmount') };
}

function readChitType(body) {
  const chitType = body.chitType ?? 'regular';
  if (!['company', 'regular'].includes(chitType)) throw badRequest('chitType must be company or regular');
  return chitType;
}

/** The typed number of members, if one was sent: at most one for each month. */
function readSeats(body, months) {
  if (body.seats === undefined || body.seats === null) return {};
  const seats = input.integer(body.seats, 'seats');
  if (seats < 1 || seats > months) throw badRequest(`Members must be from 1 to ${months}`);
  return { seats };
}

function readTerms(body) {
  const method = body.method ?? 'auction';
  if (!['auction', 'discount', 'fixed'].includes(method)) throw badRequest('method must be auction, discount or fixed');
  const terms = {
    method,
    chitType: readChitType(body),
    chitValue: input.integer(body.chitValue, 'chitValue'),
    members: input.integer(body.members, 'members'),
  };
  // Month 1 of a company chit is the company's, so it is never auctioned.
  const monthOneAuction = body.monthOneAuction === true && terms.chitType !== 'company';
  if (method === 'auction') return { ...terms, ...readCommission(body), monthOneAuction };
  if (method === 'discount') {
    return readDiscountTerms(body, {
      ...terms,
      ...readCommission(body),
      interestPercent: body.interestPercent ?? null,
      monthOneAuction,
    });
  }
  if (!Array.isArray(body.schedule)) throw badRequest('schedule is required for a fixed chit');
  return {
    ...terms,
    ...readSeats(body, terms.members),
    commissionPercent: 0,
    // Each month may arrive as an installment or as a kasar; only the installment is stored.
    schedule: body.schedule.map((row, i) => ({
      installment: resolveFixedMonth(body, row, i + 1).installment,
      payout: row?.payout ?? null,
    })),
  };
}

/** Adds the month-wise start amounts, if sent. Rows may be amounts or percentages; amounts are stored. */
function readDiscountTerms(body, terms) {
  if (body.starts === undefined || body.starts === null) return terms;
  if (!Array.isArray(body.starts) || body.starts.length !== terms.members) {
    throw badRequest(`starts needs one entry for each of the ${terms.members} months`);
  }
  const startDiscounts = body.starts.map((entry, i) => {
    if (i + 1 < firstAuctionNo(terms)) return null;
    const month = resolveStartMonth(terms, entry, i + 1);
    return month.typed ? month.discountStart : null;
  });
  return { ...terms, startDiscounts };
}

router.get('/', async (req, res) => {
  const groups = await ChitGroup.find().sort({ createdAt: -1 }).lean();
  const chits = await Promise.all(
    groups.map(async (group) => service.groupSummary(group, await service.loadGroupData(group))),
  );
  const sum = (key) => chits.reduce((total, chit) => total + chit[key], 0);
  res.json({
    chits,
    totals: {
      activeCount: chits.filter((c) => c.status === 'active').length,
      totalCollection: sum('totalCollection'),
      pendingDues: sum('pendingDues'),
    },
  });
});

/** Published fixed-method tables that the create form can start from. */
router.get('/templates', (req, res) => res.json(fixedTemplates));

/**
 * Fills in the other half of each fixed month while the table is being typed:
 * { chitValue, members, rows: [{ installment } | { kasar }] }. Blank or invalid rows give null.
 */
router.post('/fill', (req, res) => {
  const body = req.body ?? {};
  const group = { chitValue: input.integer(body.chitValue, 'chitValue'), members: input.integer(body.members, 'members') };
  if (!Array.isArray(body.rows) || body.rows.length > 200) throw badRequest('rows must be a list of months');
  res.json(
    body.rows.map((row, i) => {
      try {
        return { ...resolveFixedMonth(group, row, i + 1), error: null };
      } catch (error) {
        const blank = row?.installment == null && row?.kasar == null;
        return { installment: null, kasarPerMember: null, error: blank ? null : error.message };
      }
    }),
  );
});

/** Works out each row of the month-wise start table as it is typed. */
router.post('/fill-starts', (req, res) => {
  const body = req.body ?? {};
  const group = {
    method: 'discount',
    chitValue: input.integer(body.chitValue, 'chitValue'),
    members: input.integer(body.members, 'members'),
    chitType: readChitType(body),
    ...readCommission(body),
    interestPercent: body.interestPercent ?? null,
    monthOneAuction: body.monthOneAuction === true,
  };
  if (!Array.isArray(body.rows) || body.rows.length > 200) throw badRequest('rows must be a list of months');
  baseValues(group);
  let previous = null;
  res.json(
    body.rows.map((entry, i) => {
      const empty = { typed: false, discountStart: null, percent: null, drop: null, error: null };
      if (i + 1 < firstAuctionNo(group)) return empty;
      try {
        const month = resolveStartMonth(group, entry, i + 1);
        const drop = previous === null ? null : previous - month.discountStart;
        previous = month.discountStart;
        return { ...month, drop, error: null };
      } catch (error) {
        previous = null;
        return { ...empty, error: error.message };
      }
    }),
  );
});

/** Live preview for the create form; saves nothing. */
router.post('/preview', (req, res) => {
  const terms = readTerms(req.body ?? {});
  res.json(terms.method === 'auction' ? baseValues(terms) : calculateSchedule(terms));
});

/** Interest rates and the amount received at each, for the create form. Saves nothing. */
router.post('/interest-table', (req, res) => {
  const body = req.body ?? {};
  const terms = readTerms({ ...body, method: 'auction' });
  baseValues(terms);
  const range = { from: Number(body.from), to: Number(body.to), step: Number(body.step) };
  res.json(interestTable(terms, input.integer(body.month, 'month'), range));
});

router.post('/', async (req, res) => {
  const body = req.body ?? {};
  const terms = readTerms(body);
  // Rejects out-of-range terms, and chit values too small to ever hold an auction.
  const { installments } = calculateSchedule(terms);
  if (installments.some((row) => row.hasAuction && row.auctionStart <= 0)) {
    throw badRequest('chitValue is too small for auctions');
  }
  const fields = {
    ...terms,
    name: input.text(body.name, 'name', { required: true }),
    startDate: input.date(body.startDate, 'startDate'),
  };
  const groupCode = input.text(body.groupCode, 'groupCode', { max: 20 }).toUpperCase();
  if (groupCode) {
    // Codes are separate for each method. Chits saved before there was a method are auction chits.
    const sameMethod = terms.method === 'auction' ? { $in: ['auction', null] } : terms.method;
    if (await ChitGroup.exists({ groupCode, method: sameMethod })) {
      throw conflict(`Group code ${groupCode} is already used by another ${terms.method} chit`);
    }
    fields.groupCode = groupCode;
  }
  // Check the chosen customers before anything is saved.
  const customers = await enrolment.findCustomers(body.customerIds ?? [], seatCount(terms));

  const group = await ChitGroup.create(fields);
  try {
    if (customers.length) await enrolment.enrol(group, customers);
  } catch (error) {
    await ChitGroup.deleteOne({ _id: group._id });
    throw error;
  }
  res.status(201).json(group);
});

router.get('/:id', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  res.json(service.groupSummary(group, await service.loadGroupData(group)));
});

router.get('/:id/schedule', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const { schedule } = await service.loadGroupData(group);
  res.json(schedule);
});

/** Deletes a group with its members, auctions and payments. The customers themselves are kept. */
router.delete('/:id', async (req, res) => {
  const group = await service.findGroup(req.params.id);
  const filter = { chitGroupId: group._id };
  await Promise.all([Payment.deleteMany(filter), Auction.deleteMany(filter), Member.deleteMany(filter)]);
  // Last, so that if something above fails the group is still listed and can be deleted again.
  await ChitGroup.deleteOne({ _id: group._id });
  res.status(204).end();
});

router.use('/:id/members', require('./members'));
router.use('/:id/auctions', require('./auctions'));
router.use('/:id/payments', require('./payments'));

module.exports = router;

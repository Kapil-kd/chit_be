/** API tests against a throwaway database on the local MongoDB. */
const mongoose = require('mongoose');
const request = require('supertest');
const { connectDb } = require('../config/db');
const { createApp } = require('../app');

const base = process.env.TEST_MONGODB_URI || `mongodb://127.0.0.1:27017/chitfund_test_${process.pid}`;
const app = createApp();
const api = () => request(app);

let chitId;
const members = [];

beforeAll(() => connectDb(base));
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const bid = (n, auctionEnd, winnerMemberId) =>
  api().post(`/api/chits/${chitId}/auctions/${n}`).send({ auctionEnd, winnerMemberId });
const addCustomers = (names) =>
  Promise.all(names.map(async (name) => (await api().post('/api/customers').send({ name }).expect(201)).body._id));
const pay = (body) => api().post(`/api/chits/${chitId}/payments`).send(body);

test('creates a group and rejects bad input', async () => {
  const body = { name: 'Test', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };
  await api().post('/api/chits').send({ ...body, chitValue: 500000.5 }).expect(400);
  await api().post('/api/chits').send({ ...body, startDate: '2026-02-30' }).expect(400);
  await api().post('/api/chits').send({ ...body, name: '  ' }).expect(400);
  const res = await api().post('/api/chits').send(body).expect(201);
  chitId = res.body._id;
  const preview = await api().post('/api/chits/preview').send(body).expect(200);
  expect(preview.body).toEqual({ commission: 15000, amountAfterCommission: 485000 });
});

test('member count cannot exceed the group size, even with parallel requests', async () => {
  const customers = await addCustomers(Array.from({ length: 23 }, (_, i) => `M${i}`));
  const responses = await Promise.all(
    customers.map((id) => api().post(`/api/chits/${chitId}/members`).send({ customerIds: [id] })),
  );
  expect(responses.filter((r) => r.status === 201)).toHaveLength(20);
  expect(responses.filter((r) => r.status === 409)).toHaveLength(3);
  members.push(...responses.filter((r) => r.status === 201).map((r) => r.body[0]._id));
});

test('auction validations', async () => {
  await bid(1, 400000, members[0]).expect(400);
  await bid(3, 413000, members[0]).expect(409); // installment 2 not done yet
  await bid(2, 411500, members[0]).expect(400); // above auction start
  await bid(2, 0, members[0]).expect(400);
  await bid(2, 409000, new mongoose.Types.ObjectId().toString()).expect(400);

  const saved = await bid(2, 409000, members[0]).expect(201);
  expect(saved.body).toMatchObject({ kasarFinal: 76000, perMemberAmount: 21200, interestPerMonth: 1.03 });

  await bid(2, 409000, members[1]).expect(409); // already recorded
  await bid(3, 413000, members[0]).expect(409); // already won
  await bid(3, 413000, members[1]).expect(201);
});

test('preview calculates without saving', async () => {
  const res = await api().get(`/api/chits/${chitId}/auctions/4/preview?auctionEnd=416000`).expect(200);
  expect(res.body.result).toMatchObject({ kasarFinal: 69000, perMemberAmount: 21550 });
  expect(res.body.eligibleMembers).toHaveLength(18);
  expect(res.body.blockedReason).toBeNull();
  const schedule = await api().get(`/api/chits/${chitId}/schedule`).expect(200);
  expect(schedule.body.totalPerMember).toBe(462852);
});

test('payments, part payments and ledger', async () => {
  const memberId = members[0];
  await pay({ memberId, installmentNo: 4, amountPaid: 100 }).expect(409); // still an estimate
  await pay({ memberId, installmentNo: 2, amountPaid: 30000 }).expect(409); // overpayment

  const part = await pay({ memberId, installmentNo: 2, amountPaid: 1200, mode: 'upi' }).expect(201);
  expect(part.body.status).toBe('partial');

  const twice = await Promise.all([1, 2].map(() => pay({ memberId, installmentNo: 2, amountPaid: 20000 })));
  expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);

  const status = await api().get(`/api/chits/${chitId}/payments?instNo=2`).expect(200);
  expect(status.body.totals).toEqual({ due: 424000, paid: 21200, balance: 402800, previousDue: 500000 });

  const ledger = await api().get(`/api/chits/${chitId}/members/${memberId}/ledger`).expect(200);
  // Start date is in the past: 1, 2, 3 and the fixed last installment are all billed.
  expect(ledger.body.totals).toEqual({ billed: 92600, paid: 21200, balance: 71400 });

  const list = await api().get('/api/chits').expect(200);
  expect(list.body.totals).toEqual({ activeCount: 1, totalCollection: 21200, pendingDues: 92600 * 20 - 21200 });
});

test('unknown ids give 404', async () => {
  await api().get('/api/chits/nope').expect(404);
  await api().get(`/api/chits/${new mongoose.Types.ObjectId()}`).expect(404);
});

describe('customers and fixed chits', () => {
  const templates = require('../services/fixedTemplates');
  const { chitValue, members: size, schedule } = templates[0];
  const body = { name: 'Diwali Chit', method: 'fixed', chitValue, members: size, startDate: '2020-01-01', schedule };
  let ids;
  let fixedId;
  let seats;

  test('creates a fixed chit with members picked from the customer list', async () => {
    ids = await addCustomers(Array.from({ length: 11 }, (_, i) => `D${i}`));
    const preview = await api().post('/api/chits/preview').send(body).expect(200);
    expect(preview.body).toMatchObject({ totalPerMember: 179400, totalKasarPerMember: 20600 });

    const before = (await api().get('/api/chits')).body.chits.length;
    await api().post('/api/chits').send({ ...body, customerIds: ids }).expect(409); // 11 for 10 places
    await api().post('/api/chits').send({ ...body, customerIds: [ids[0], ids[0]] }).expect(400);
    await api().post('/api/chits').send({ ...body, schedule: schedule.slice(1) }).expect(400);
    expect((await api().get('/api/chits')).body.chits).toHaveLength(before);

    fixedId = (await api().post('/api/chits').send({ ...body, customerIds: ids.slice(0, 9) }).expect(201)).body._id;
    await api().post(`/api/chits/${fixedId}/members`).send({ customerIds: [ids[0]] }).expect(409);
    await api().post(`/api/chits/${fixedId}/members`).send({ customerIds: [ids[9], ids[10]] }).expect(409);
    await api().post(`/api/chits/${fixedId}/members`).send({ customerIds: [ids[9]] }).expect(201);
    seats = (await api().get(`/api/chits/${fixedId}/members`)).body;
    expect(seats.map((m) => m.name)).toEqual(Array.from({ length: 10 }, (_, i) => `D${i}`));
  });

  test('accepts months entered as kasar', async () => {
    const filled = await api()
      .post('/api/chits/fill')
      .send({ chitValue: 100000, members: 20, rows: [{ installment: 5000 }, { kasar: 1000 }, {}, { kasar: 9000 }] })
      .expect(200);
    expect(filled.body.map((r) => [r.installment, r.kasarPerMember])).toEqual([[5000, 0], [4000, 1000], [null, null], [null, null]]);
    expect(filled.body[2].error).toBeNull();
    expect(filled.body[3].error).toMatch('Month 4');

    const byKasar = schedule.map((row) => ({ kasar: 20000 - row.installment, payout: row.payout }));
    const preview = await api().post('/api/chits/preview').send({ ...body, schedule: byKasar }).expect(200);
    expect(preview.body).toMatchObject({ totalPerMember: 179400, totalKasarPerMember: 20600 });
  });

  test('takes entered amounts without an auction and shows paid and due', async () => {
    const memberId = seats[0]._id;
    const url = `/api/chits/${fixedId}/payments`;
    await api().post(url).send({ memberId, installmentNo: 2, amountPaid: 10000 }).expect(201);
    const month3 = (await api().get(`${url}?instNo=3`)).body;
    expect(month3.members[0]).toMatchObject({ amountDue: 16000, previousDue: 25400, amountPaid: 0, balance: 16000 });

    // Month 1 is collected like any other month, even though its payout is the company's.
    const first = await api().post(url).send({ memberId: seats[1]._id, installmentNo: 1, amountPaid: 20000 }).expect(201);
    expect(first.body.status).toBe('paid');

    // All ten dates have passed: 1,79,400 billed, 10,000 paid.
    const customer = (await api().get(`/api/customers/${ids[0]}`).expect(200)).body;
    expect(customer).toMatchObject({ chitCount: 1, paid: 10000, due: 169400 });
  });

  test('keeps each part payment as a receipt that can be edited and deleted', async () => {
    const url = `/api/chits/${fixedId}/payments`;
    const memberId = seats[0]._id;
    const read = async () => (await api().get(`${url}?instNo=2`)).body.members[0];

    // 10,000 was taken above; add a second part.
    await api().post(url).send({ memberId, installmentNo: 2, amountPaid: 2000, mode: 'upi', paidDate: '2099-01-01' }).expect(201);
    let row = await read();
    expect(row.entries.map((e) => e.amount)).toEqual([10000, 2000]);
    expect(row).toMatchObject({ amountPaid: 12000, balance: 3400, status: 'partial', mode: 'upi' });

    const [first, second] = row.entries;
    const entry = (e) => `${url}/${row.paymentId}/entries/${e._id}`;
    await api().put(entry(second)).send({ amount: 5401 }).expect(409); // would exceed 15,400
    await api().put(entry(second)).send({ amount: 0 }).expect(400);
    await api().delete(`/api/chits/${chitId}/payments/${row.paymentId}/entries/${first._id}`).expect(404); // other group

    await api().put(entry(second)).send({ amount: 5400, mode: 'bank', paidDate: '2099-02-01' }).expect(200);
    row = await read();
    expect(row).toMatchObject({ amountPaid: 15400, balance: 0, status: 'paid', mode: 'bank' });

    await api().delete(entry(first)).expect(204);
    row = await read();
    expect(row).toMatchObject({ amountPaid: 5400, balance: 10000, status: 'partial' });
    await api().delete(entry(first)).expect(404);
    await api().delete(entry(second)).expect(204);
    expect(await read()).toMatchObject({ amountPaid: 0, balance: 15400, status: 'pending', paidDate: null, entries: [] });

    // Parallel part payments are all kept, and never overshoot.
    const sent = await Promise.all(
      [8000, 7000, 1000].map((amountPaid) => api().post(url).send({ memberId, installmentNo: 2, amountPaid })),
    );
    row = await read();
    const accepted = sent.filter((r) => r.status === 201).length;
    expect(sent.every((r) => [201, 409].includes(r.status))).toBe(true);
    expect(row.entries).toHaveLength(accepted);
    expect(row.amountPaid).toBe(row.entries.reduce((sum, e) => sum + e.amount, 0));
    expect(row.amountPaid).toBeLessThanOrEqual(15400);

    const ledger = (await api().get(`/api/chits/${fixedId}/members/${memberId}/ledger`)).body;
    expect(ledger.rows[1].entries).toHaveLength(accepted);
  });

  test('turns payments saved without receipts into one receipt', async () => {
    const Payment = require('../models/Payment');
    const { addMissingReceipts } = require('../services/paymentHistory');
    const { insertedId } = await Payment.collection.insertOne({
      chitGroupId: new mongoose.Types.ObjectId(), memberId: new mongoose.Types.ObjectId(), installmentNo: 1,
      amountDue: 100, amountPaid: 60, mode: 'upi', paidDate: new Date('2020-01-01'), status: 'partial',
    });
    expect(await addMissingReceipts()).toBe(1);
    expect(await addMissingReceipts()).toBe(0);
    const saved = await Payment.findById(insertedId).lean();
    expect(saved.entries).toMatchObject([{ amount: 60, mode: 'upi' }]);
  });

  test('assigns published payouts in any order, once per member', async () => {
    const take = (n, winnerMemberId) => api().post(`/api/chits/${fixedId}/auctions/${n}`).send({ winnerMemberId });
    await take(1, seats[0]._id).expect(400);
    const saved = await take(5, seats[0]._id).expect(201);
    expect(saved.body).toMatchObject({ auctionEnd: 162000, perMemberAmount: 17200, kasarFinal: 28000 });
    await take(5, seats[1]._id).expect(409);
    await take(2, seats[0]._id).expect(409);
    const list = (await api().get(`/api/chits/${fixedId}/members`)).body;
    expect(list[0].won).toMatchObject({ installmentNo: 5, amount: 162000 });
  });

  test('links members saved before the customer list existed', async () => {
    const Member = require('../models/Member');
    const Customer = require('../models/Customer');
    const { linkMembersToCustomers } = require('../services/enrolment');
    const id = new mongoose.Types.ObjectId();
    // Two identical old rows in one group must become two customers.
    await Member.collection.insertMany([1, 2].map(() => ({ chitGroupId: id, name: 'Old', phone: '1', address: '' })));
    expect(await linkMembersToCustomers()).toBe(2);
    expect(await linkMembersToCustomers()).toBe(0);
    expect(await Customer.countDocuments({ name: 'Old' })).toBe(2);
  });
});

describe('discount auction chits', () => {
  const body = { name: 'Discount', method: 'discount', chitValue: 100000, members: 20, commissionPercent: 4, startDate: '2020-01-01' };
  let id;
  let member;

  test('creates, previews and records an auction', async () => {
    await api().post('/api/chits').send({ ...body, interestPercent: 50 }).expect(400);
    const preview = await api().post('/api/chits/preview').send({ ...body, interestPercent: 1 }).expect(200);
    expect(preview.body.installments[1].discountStart).toBe(18000);

    id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'Disc' }).expect(201)).body._id;
    member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;

    const url = `/api/chits/${id}/auctions/2`;
    const dry = await api().get(`${url}/preview?discountStart=20000&discount=30000`).expect(200);
    expect(dry.body.result).toMatchObject({ payout: 70000, perMemberAmount: 3700, kasarPerMember: 1300 });

    await api().post(url).send({ discountStart: 20000, winnerMemberId: member }).expect(400);
    await api().post(url).send({ discountStart: 20000, discount: 19000, winnerMemberId: member }).expect(400);
    const saved = await api().post(url).send({ discountStart: 20000, discount: 30000, winnerMemberId: member }).expect(201);
    expect(saved.body).toMatchObject({ auctionStart: 80000, auctionEnd: 70000, perMemberAmount: 3700, kasarFinal: 26000 });

    const schedule = (await api().get(`/api/chits/${id}/schedule`)).body;
    expect(schedule.installments[1]).toMatchObject({ discountStart: 20000, discount: 30000, winnerName: 'Disc' });
    expect((await api().get(`/api/chits/${id}`)).body).toMatchObject({ method: 'discount', commission: 4000, nextAuctionNo: 3 });
    const list = (await api().get(`/api/chits/${id}/members`)).body;
    expect(list[0].won.amount).toBe(70000);
  });

  test('takes payment of the auctioned amount', async () => {
    const paid = await api().post(`/api/chits/${id}/payments`).send({ memberId: member, installmentNo: 2, amountPaid: 3700 }).expect(201);
    expect(paid.body.status).toBe('paid');
  });
});

describe('discount chit with a start table and a month 1 auction', () => {
  const starts = Array.from({ length: 20 }, () => ({}));
  starts[0] = { discountStart: 225000 };
  starts[1] = { percent: 1.2 };
  const body = { name: 'Ten lakh', method: 'discount', chitValue: 1000000, members: 20, commissionPercent: 4, monthOneAuction: true, startDate: '2020-01-01', starts };

  test('fills the table, saves it and auctions month 1', async () => {
    const filled = (await api().post('/api/chits/fill-starts').send({ ...body, rows: starts }).expect(200)).body;
    expect(filled[1]).toMatchObject({ discountStart: 216000, percent: 1.2, drop: 9000 });
    await api().post('/api/chits').send({ ...body, starts: starts.slice(1) }).expect(400);

    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'Ten' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    expect((await api().get(`/api/chits/${id}`)).body).toMatchObject({ firstAuctionNo: 1, nextAuctionNo: 1, auctionCount: 20 });

    const preview = (await api().get(`/api/chits/${id}/auctions/1/preview`)).body;
    expect(preview).toMatchObject({ blockedReason: null, installment: { discountStart: 225000 } });
    await api().post(`/api/chits/${id}/auctions/2`).send({ discount: 385000, winnerMemberId: member }).expect(409);
    const saved = await api().post(`/api/chits/${id}/auctions/1`).send({ discount: 385000, winnerMemberId: member }).expect(201);
    expect(saved.body).toMatchObject({ auctionStart: 775000, auctionEnd: 615000, perMemberAmount: 32750 });

    const schedule = (await api().get(`/api/chits/${id}/schedule`)).body;
    expect(schedule.installments[1].discountStart).toBe(216000);
  });
});

describe('group code, chit type and commission amount', () => {
  const body = { name: 'Company', groupCode: 'dw-01', chitType: 'company', chitValue: 500000, members: 20, commissionType: 'amount', commissionAmount: 15000, startDate: '2020-01-01' };

  test('a company chit takes 19 customers and bills each a twentieth', async () => {
    const ids = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => (await api().post('/api/customers').send({ name: `C${i}` })).body._id),
    );
    await api().post('/api/chits').send({ ...body, customerIds: ids }).expect(409);
    const id = (await api().post('/api/chits').send({ ...body, customerIds: ids.slice(0, 19) }).expect(201)).body._id;
    await api().post(`/api/chits/${id}/members`).send({ customerIds: [ids[19]] }).expect(409);

    const chit = (await api().get(`/api/chits/${id}`)).body;
    expect(chit).toMatchObject({ groupCode: 'DW-01', chitType: 'company', members: 20, seats: 19, memberCount: 19, commission: 15000, auctionCount: 19 });
    const month1 = (await api().get(`/api/chits/${id}/payments?instNo=1`)).body;
    expect(month1.installment.perMemberAmount).toBe(25000);
    expect(month1.totals.due).toBe(25000 * 19);
  });

  test('group codes cannot be reused, and the chit type is checked', async () => {
    await api().post('/api/chits').send({ ...body, groupCode: 'DW-01' }).expect(409);
    // Another method can use the same code.
    await api().post('/api/chits').send({ ...body, method: 'discount', groupCode: 'DW-01' }).expect(201);
    await api().post('/api/chits').send({ ...body, method: 'discount', groupCode: 'DW-01' }).expect(409);
    await api().post('/api/chits').send({ ...body, groupCode: 'X', chitType: 'other' }).expect(400);
    await api().post('/api/chits').send({ ...body, groupCode: 'X', commissionAmount: 500000 }).expect(400);
    // No code is fine, more than once.
    await api().post('/api/chits').send({ ...body, groupCode: '' }).expect(201);
    await api().post('/api/chits').send({ ...body, groupCode: '' }).expect(201);
  });
});

describe('auction with a changed factor', () => {
  test('is previewed, saved and kept in the schedule', async () => {
    const body = { name: 'Factor', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'F' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    const url = `/api/chits/${id}/auctions/2`;

    const dry = (await api().get(`${url}/preview?factor=1.1`).expect(200)).body;
    expect(dry.installment).toMatchObject({ factor: 1.1, auctionStart: 440909 });
    await api().get(`${url}/preview?factor=abc`).expect(400);

    // 4,30,000 is above the standard start (4,11,000) but allowed at factor 1.1.
    await api().post(url).send({ auctionEnd: 430000, winnerMemberId: member }).expect(400);
    await api().post(url).send({ auctionEnd: 430000, factor: 1.1, winnerMemberId: member }).expect(201);
    const schedule = (await api().get(`/api/chits/${id}/schedule`).expect(200)).body;
    expect(schedule.installments[1]).toMatchObject({ factor: 1.1, auctionStart: 440909, auctionEnd: 430000 });
    expect(schedule.installments[2].factor).toBe(1.17);

    // Month 3 has 17 balance months: 0.6% each is a factor of 1.102.
    const next = `/api/chits/${id}/auctions/3`;
    const typed = (await api().get(`${next}/preview?percent=0.6`).expect(200)).body;
    expect(typed.installment).toMatchObject({ factor: 1.102, auctionStart: 440109 });
    const other = (await api().post('/api/customers').send({ name: 'G' }).expect(201)).body._id;
    const second = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [other] }).expect(201)).body;
    const winnerMemberId = second.find((m) => m.customerId === other)._id;
    const saved = await api().post(next).send({ auctionEnd: 440000, percent: 0.6, winnerMemberId }).expect(201);
    expect(saved.body).toMatchObject({ auctionStart: 440109, customStart: 440109 });
  });
});

describe('auction with a typed start amount', () => {
  test('is previewed, saved and kept in the schedule', async () => {
    const body = { name: 'Typed start', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'T' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    const url = `/api/chits/${id}/auctions/2`;

    const dry = (await api().get(`${url}/preview?auctionStart=420250`).expect(200)).body;
    expect(dry.installment).toMatchObject({ auctionStart: 420250, kasarAtStart: 64750 });
    await api().get(`${url}/preview?auctionStart=500000`).expect(400);

    await api().post(url).send({ auctionStart: 420250, auctionEnd: 420000, winnerMemberId: member }).expect(201);
    const schedule = (await api().get(`/api/chits/${id}/schedule`).expect(200)).body;
    expect(schedule.installments[1]).toMatchObject({ auctionStart: 420250, auctionEnd: 420000 });
  });
});

describe('final bid given as a percentage', () => {
  test('is turned into rupees, checked against the start and saved', async () => {
    const body = { name: 'Bid percent', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'P' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    const url = `/api/chits/${id}/auctions/2`;

    // 18 balance months: 1.2% each is a factor of 1.216, so 4,85,000 becomes 3,98,849.
    const dry = (await api().get(`${url}/preview?bidPercent=1.2`).expect(200)).body;
    expect(dry.result.auctionEnd).toBe(398849);
    // A lower percentage means a bid above the auction start.
    await api().get(`${url}/preview?bidPercent=0.5`).expect(400);
    const saved = await api().post(url).send({ bidPercent: 1.2, winnerMemberId: member }).expect(201);
    expect(saved.body.auctionEnd).toBe(398849);
  });
});

describe('opening bid given as a percentage', () => {
  test('is the amount after commission x percent x balance months', async () => {
    const body = { name: 'Bid start', chitValue: 500000, members: 20, commissionPercent: 4, monthOneAuction: true, startDate: '2020-01-01' };
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const preview = async (n, query) => (await api().get(`/api/chits/${id}/auctions/${n}/preview?${query}`).expect(200)).body.installment;

    // 4,80,000 x 1.25% = 6,000 a month: 19 months for installment 1, 18 for installment 2.
    expect(await preview(1, 'bidStartPercent=1.25')).toMatchObject({ auctionStart: 500000 - 114000, bidStartPercent: 1.25 });
    expect(await preview(2, 'bidStartPercent=1.25')).toMatchObject({ auctionStart: 500000 - 108000 });
    // A typed amount gives its percentage back.
    expect((await preview(1, 'auctionStart=318000')).bidStartPercent).toBe(1.996);
    // Never below the commission.
    expect((await preview(18, 'bidStartPercent=1')).auctionStart).toBe(480000);
    await api().get(`/api/chits/${id}/auctions/1/preview?bidStartPercent=11`).expect(400);
  });
});

describe('auction recorded by bid amount', () => {
  test('keeps the bids as typed for the schedule', async () => {
    const body = { name: 'By bid', chitValue: 500000, members: 20, commissionPercent: 4, monthOneAuction: true, startDate: '2020-01-01' };
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'B' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;

    // Opening bid 1,14,000 and final bid 1,82,000 are sent as what the member would receive.
    await api().post(`/api/chits/${id}/auctions/1`).send({ auctionStart: 386000, auctionEnd: 318000, byBid: true, winnerMemberId: member }).expect(201);
    const [first, second] = (await api().get(`/api/chits/${id}/schedule`).expect(200)).body.installments;
    expect(first).toMatchObject({ byBid: true, bidStart: 114000, bidEnd: 182000, bidStartPercent: 1.25 });
    expect(second).toMatchObject({ byBid: false, bidStart: null });
  });
});

describe('a month nobody bids on', () => {
  const body = { name: 'No bid', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };

  test('has no winner, no kasar, and everyone pays in full', async () => {
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'N' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    const url = (n) => `/api/chits/${id}/auctions/${n}`;

    const dry = (await api().get(`${url(2)}/preview?noBid=true`).expect(200)).body;
    expect(dry.result).toMatchObject({ auctionEnd: 485000, kasarFinal: 0, perMemberAmount: 25000 });

    await api().post(url(2)).send({ noBid: true }).expect(201);
    await api().post(url(2)).send({ noBid: true }).expect(409);
    // A second month without a bid is fine, and a member can still win later.
    await api().post(url(3)).send({ noBid: true }).expect(201);
    await api().post(url(4)).send({ auctionEnd: 410000, winnerMemberId: member }).expect(201);

    const rows = (await api().get(`/api/chits/${id}/schedule`).expect(200)).body.installments;
    expect(rows[1]).toMatchObject({ noBid: true, winnerName: 'Not bid', winnerMemberId: null, perMemberAmount: 25000 });
    const dues = (await api().get(`/api/chits/${id}/payments?instNo=2`).expect(200)).body;
    expect(dues.totals.due).toBe(25000);
  });

  test('is refused for other methods', async () => {
    const id = (await api().post('/api/chits').send({ ...body, method: 'discount' }).expect(201)).body._id;
    await api().post(`/api/chits/${id}/auctions/2`).send({ noBid: true }).expect(400);
  });

  test('the old winner index is replaced', async () => {
    const Auction = require('../models/Auction');
    await Auction.init();
    await Auction.collection.dropIndex('chitGroupId_1_winnerMemberId_1');
    // The old index cannot be built while two months in a group have no winner.
    await Auction.deleteMany({ noBid: true });
    await Auction.collection.createIndex({ chitGroupId: 1, winnerMemberId: 1 }, { unique: true });
    expect(await Auction.updateWinnerIndex()).toBe(true);
    expect(await Auction.updateWinnerIndex()).toBe(false);
    const index = (await Auction.collection.indexes()).find((i) => i.key.winnerMemberId);
    expect(index.partialFilterExpression).toBeDefined();
  });
});

describe('changing a month nobody bid on', () => {
  const body = { name: 'Edit no bid', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };

  test('the amount can be set, changed and undone until money is received', async () => {
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'E' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    const url = (n) => `/api/chits/${id}/auctions/${n}`;
    const row = async (n) => (await api().get(`/api/chits/${id}/schedule`).expect(200)).body.installments[n - 1];

    await api().post(url(2)).send({ noBid: true, auctionEnd: 465000 }).expect(201);
    expect(await row(2)).toMatchObject({ auctionEnd: 465000, kasarFinal: 20000, perMemberAmount: 24000 });

    await api().put(url(2)).send({ auctionEnd: 485000 }).expect(200);
    expect(await row(2)).toMatchObject({ auctionEnd: 485000, kasarFinal: 0, perMemberAmount: 25000 });
    await api().put(url(2)).send({ auctionEnd: 485001 }).expect(400);

    await api().post(url(3)).send({ noBid: true }).expect(201);
    await api().delete(url(3)).expect(204);
    await api().delete(url(3)).expect(409);
    expect((await row(3)).auctionCompleted).toBe(false);

    await api().post(`/api/chits/${id}/payments`).send({ memberId: member, installmentNo: 2, amountPaid: 1000 }).expect(201);
    expect((await api().get(`${url(2)}/preview`)).body.recorded).toMatchObject({ noBid: true, hasPayments: true });
    await api().put(url(2)).send({ auctionEnd: 465000 }).expect(409);
    await api().delete(url(2)).expect(409);
  });

  test('a month with a winner cannot be changed', async () => {
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'W' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    await api().post(`/api/chits/${id}/auctions/2`).send({ auctionEnd: 410000, winnerMemberId: member }).expect(201);
    await api().put(`/api/chits/${id}/auctions/2`).send({ auctionEnd: 400000 }).expect(409);
  });
});

describe('interest table for the create form', () => {
  test('is calculated without saving anything', async () => {
    const body = { chitValue: 500000, members: 20, commissionPercent: 3, month: 4, from: '0', to: '2', step: '0.10' };
    const res = await api().post('/api/chits/interest-table').send(body).expect(200);
    expect(res.body.rows).toHaveLength(21);
    expect(res.body.rows[10]).toEqual({ percent: 1, amount: 418103 });
    await api().post('/api/chits/interest-table').send({ ...body, step: 0 }).expect(400);
  });
});

describe('an auction chit that auctions month 1', () => {
  const body = { name: 'Month one', chitValue: 500000, members: 20, commissionPercent: 3, monthOneAuction: true, startDate: '2020-01-01' };

  test('records installment 1 first', async () => {
    const id = (await api().post('/api/chits').send(body).expect(201)).body._id;
    const customer = (await api().post('/api/customers').send({ name: 'M1' }).expect(201)).body._id;
    const member = (await api().post(`/api/chits/${id}/members`).send({ customerIds: [customer] }).expect(201)).body[0]._id;
    expect((await api().get(`/api/chits/${id}`)).body).toMatchObject({ firstAuctionNo: 1, nextAuctionNo: 1, auctionCount: 20 });
    await api().post(`/api/chits/${id}/auctions/2`).send({ auctionEnd: 400000, winnerMemberId: member }).expect(409);
    await api().post(`/api/chits/${id}/auctions/1`).send({ auctionEnd: 400000, winnerMemberId: member }).expect(201);
    const rows = (await api().get(`/api/chits/${id}/schedule`)).body.installments;
    expect(rows[0]).toMatchObject({ auctionEnd: 400000, perMemberAmount: 20750, winnerName: 'M1' });
  });

  test('is ignored for a company chit', async () => {
    const id = (await api().post('/api/chits').send({ ...body, chitType: 'company' }).expect(201)).body._id;
    expect((await api().get(`/api/chits/${id}`)).body).toMatchObject({ firstAuctionNo: 2, seats: 19 });
    await api().post(`/api/chits/${id}/auctions/1`).send({ noBid: true }).expect(400);
  });
});

describe('deleting an auction', () => {
  const body = { name: 'Delete', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };

  async function setUp(extra = {}) {
    const id = (await api().post('/api/chits').send({ ...body, ...extra }).expect(201)).body._id;
    const ids = [];
    for (const name of ['D1', 'D2', 'D3']) ids.push((await api().post('/api/customers').send({ name }).expect(201)).body._id);
    const members = (await api().post(`/api/chits/${id}/members`).send({ customerIds: ids }).expect(201)).body;
    return { id, members: members.map((m) => m._id), url: (n) => `/api/chits/${id}/auctions/${n}` };
  }

  test('opens the month again and frees the winner, even in the middle', async () => {
    const { id, members, url } = await setUp();
    await api().post(url(2)).send({ auctionEnd: 400000, winnerMemberId: members[0] }).expect(201);
    await api().post(url(3)).send({ auctionEnd: 400000, winnerMemberId: members[1] }).expect(201);

    await api().delete(url(2)).expect(204);
    const chit = (await api().get(`/api/chits/${id}`)).body;
    expect(chit).toMatchObject({ nextAuctionNo: 2, completedAuctions: 1 });
    const rows = (await api().get(`/api/chits/${id}/schedule`)).body.installments;
    expect(rows[1].auctionCompleted).toBe(false);
    expect(rows[2].auctionCompleted).toBe(true);
    await api().post(url(2)).send({ auctionEnd: 405000, winnerMemberId: members[0] }).expect(201);
  });

  test('is refused once money has been received', async () => {
    const { id, members, url } = await setUp();
    await api().post(url(2)).send({ auctionEnd: 400000, winnerMemberId: members[0] }).expect(201);
    await api().post(`/api/chits/${id}/payments`).send({ memberId: members[1], installmentNo: 2, amountPaid: 500 }).expect(201);
    await api().delete(url(2)).expect(409);
  });
});

describe('deleting a chit group', () => {
  test('removes its members, auctions and payments but keeps the customers', async () => {
    const body = { name: 'Gone', groupCode: 'GONE-1', chitValue: 500000, members: 20, commissionPercent: 3, startDate: '2020-01-01' };
    const customer = (await api().post('/api/customers').send({ name: 'Kept' }).expect(201)).body._id;
    const id = (await api().post('/api/chits').send({ ...body, customerIds: [customer] }).expect(201)).body._id;
    const other = (await api().post('/api/chits').send({ ...body, groupCode: 'STAY-1', customerIds: [customer] }).expect(201)).body._id;
    const member = (await api().get(`/api/chits/${id}/members`)).body[0]._id;
    await api().post(`/api/chits/${id}/auctions/2`).send({ auctionEnd: 400000, winnerMemberId: member }).expect(201);
    await api().post(`/api/chits/${id}/payments`).send({ memberId: member, installmentNo: 2, amountPaid: 100 }).expect(201);

    await api().delete(`/api/chits/${id}`).expect(204);
    await api().get(`/api/chits/${id}`).expect(404);
    await api().delete(`/api/chits/${id}`).expect(404);
    for (const name of ['Member', 'Auction', 'Payment']) {
      expect(await require(`../models/${name}`).countDocuments({ chitGroupId: id })).toBe(0);
    }
    await api().get(`/api/customers/${customer}`).expect(200);
    expect((await api().get(`/api/chits/${other}/members`)).body).toHaveLength(1);
    // The code can be used again.
    await api().post('/api/chits').send(body).expect(201);
  });
});

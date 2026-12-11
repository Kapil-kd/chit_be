const {
  baseValues,
  calculateInstallment,
  calculateSchedule,
} = require('../services/chitCalculator');

const group = { chitValue: 500000, members: 20, commissionPercent: 3 };
const ends = { 2: 409000, 3: 413000 };

describe('base values', () => {
  test('commission and amount after commission', () => {
    expect(baseValues(group)).toEqual({ commission: 15000, amountAfterCommission: 485000 });
  });
});

describe('installment table', () => {
  // inst, balance, factor, auctionStart, kasarStart, auctionEnd, perMember, interest
  test.each([
    [1, 19, null, null, 0, null, 25000, null],
    [2, 18, 1.18, 411017, 73983, 409000, 21200, 1.03],
    [3, 17, 1.17, 414530, 70470, 413000, 21400, 1.03],
    [4, 16, 1.16, 418103, 66897, null, 21655, 1.0],
    [10, 10, 1.1, 440909, 44091, null, 22795, 1.0],
    [19, 1, 1.01, 480198, 4802, null, 24760, 1.0],
    [20, 0, 1.0, 485000, 0, null, 25000, null],
  ])('installment %i', (n, balanceMonths, factor, auctionStart, kasarAtStart, auctionEnd, perMemberAmount, interestPerMonth) => {
    expect(calculateInstallment(group, n, auctionEnd)).toMatchObject({
      balanceMonths,
      factor,
      auctionStart,
      kasarAtStart,
      auctionEnd,
      perMemberAmount,
      interestPerMonth,
    });
  });

  test('total per member with auctions 2 and 3 entered', () => {
    expect(calculateSchedule(group, ends).totalPerMember).toBe(462852);
  });

  test('both per-member formulas agree on every installment', () => {
    const { commission, installments } = calculateSchedule(group, ends);
    for (const row of installments.filter((r) => r.hasAuction && !r.isLast)) {
      const end = row.auctionEnd ?? row.auctionStart;
      // Each due is rounded to the rupee, so the two ways of working it out differ by under one.
      expect(row.perMemberAmount).toBe(Math.round((end + commission) / group.members));
      expect(Math.abs(row.perMemberAmount - (group.chitValue - row.kasarFinal) / group.members)).toBeLessThan(1);
    }
  });

  test('estimates are flagged only where a bid is still awaited', () => {
    const { installments } = calculateSchedule(group, ends);
    expect(installments.filter((r) => !r.isEstimate).map((r) => r.installmentNo)).toEqual([1, 2, 3, 20]);
  });
});

describe('special cases and validation', () => {
  test('installment 1 has no kasar and rejects a bid', () => {
    expect(calculateInstallment(group, 1).kasarFinal).toBe(0);
    expect(() => calculateInstallment(group, 1, 400000)).toThrow('Installment 1 cannot have an auction');
  });

  test('final kasar comes from the bid', () => {
    expect(calculateInstallment(group, 2, 409000)).toMatchObject({ kasarFinal: 76000, kasarPerMember: 3800 });
  });

  test('bid equal to auction start is allowed', () => {
    expect(calculateInstallment(group, 2, 411017).kasarFinal).toBe(73983);
  });

  test.each([[411018], [0], [-5], [409000.5], ['409000']])('rejects bid %p', (bid) => {
    expect(() => calculateInstallment(group, 2, bid)).toThrow();
  });

  test('last installment only accepts the full amount after commission', () => {
    expect(() => calculateInstallment(group, 20, 480000)).toThrow('last installment');
    expect(calculateInstallment(group, 20, 485000)).toMatchObject({
      kasarFinal: 0,
      perMemberAmount: 25000,
      interestPerMonth: null,
    });
  });

  test.each([[0], [21], [1.5]])('rejects installment number %p', (n) => {
    expect(() => calculateInstallment(group, n)).toThrow('installmentNo');
  });

  test('money stays in whole rupees when divisions are uneven', () => {
    const odd = { chitValue: 100000, members: 7, commissionPercent: 2.5 };
    const { installments, commission } = calculateSchedule(odd);
    expect(Number.isInteger(commission)).toBe(true);
    for (const row of installments) {
      for (const key of ['kasarAtStart', 'kasarFinal', 'perMemberAmount', 'kasarPerMember']) {
        expect(Number.isInteger(row[key])).toBe(true);
      }
    }
  });
});

describe('commission amount and company chits', () => {
  const { seatCount, firstAuctionNo } = require('../services/chitCalculator');

  test('a flat commission gives the same result as the matching percentage', () => {
    const flat = { ...group, commissionPercent: 0, commissionAmount: 15000 };
    expect(calculateSchedule(flat, ends)).toEqual(calculateSchedule(group, ends));
  });

  test.each([[-1], [500000], [10.5]])('rejects commission amount %p', (commissionAmount) => {
    expect(() => baseValues({ ...group, commissionAmount })).toThrow('commissionAmount');
  });

  test('a company chit has one customer fewer but divides dues by the same months', () => {
    const company = { ...group, chitType: 'company' };
    expect(seatCount(company)).toBe(19);
    expect(seatCount(group)).toBe(20);
    expect(calculateSchedule(company, ends).totalPerMember).toBe(462852);
    expect(firstAuctionNo({ ...company, method: 'discount', monthOneAuction: true })).toBe(2);
  });
});

describe('changing the factor for a month', () => {
  test('the auction start follows the factor', () => {
    expect(calculateInstallment(group, 4, null, 1.16)).toMatchObject({ auctionStart: 418103, factor: 1.16 });
    expect(calculateInstallment(group, 4, null, 1.18)).toMatchObject({ auctionStart: 411017, kasarAtStart: 73983 });
    expect(calculateInstallment(group, 4, null, 1.1)).toMatchObject({ auctionStart: 440909 });
  });

  test('the bid is checked against the changed start', () => {
    expect(() => calculateInstallment(group, 4, 415000, 1.18)).toThrow('auction start');
    expect(calculateInstallment(group, 4, 430000, 1.1).kasarFinal).toBe(55000);
  });

  test.each([[0.99], [26], [1.123456], [NaN]])('rejects factor %p', (factor) => {
    expect(() => calculateInstallment(group, 4, null, factor)).toThrow('factor');
  });
});

describe('percentage per balance month', () => {
  const { factorFromPercent } = require('../services/chitCalculator');

  test.each([[1, 1.16, 418103], [0.6, 1.096, 442518], [1.18, 1.1888, 407974], [0, 1, 485000]])(
    '%p%% in month 4',
    (percent, factor, auctionStart) => {
      expect(factorFromPercent(group, 4, percent)).toBe(factor);
      expect(calculateInstallment(group, 4, null, factor).auctionStart).toBe(auctionStart);
    },
  );

  test.each([[-1], [11], [NaN]])('rejects %p', (percent) => {
    expect(() => factorFromPercent(group, 4, percent)).toThrow('percentage');
  });
});

describe('auction start typed as an amount', () => {
  test('is used as typed and expressed as a rate', () => {
    const row = calculateInstallment(group, 4, null, null, 410250);
    expect(row).toMatchObject({ auctionStart: 410250, kasarAtStart: 74750, percentPerMonth: 1.139 });
  });

  test('limits the bid', () => {
    expect(() => calculateInstallment(group, 4, 411000, null, 410000)).toThrow('auction start');
    expect(calculateInstallment(group, 4, 410000, null, 410000).kasarFinal).toBe(75000);
  });

  test.each([[0], [485001], [1000.5]])('rejects %p', (start) => {
    expect(() => calculateInstallment(group, 4, null, null, start)).toThrow('auction start');
  });
});

describe('amount for a typed percentage', () => {
  const { amountFromPercent } = require('../services/chitCalculator');

  test.each([[0, 485000], [0.1, 477362], [0.2, 469961], [0.5, 449074], [1, 418103], [1.8, 376553]])(
    'matches the published table at %p%% in installment 4',
    (percent, amount) => {
      expect(amountFromPercent(group, 4, percent)).toBe(amount);
    },
  );
});

describe('interest table over a range', () => {
  const { interestTable } = require('../services/chitCalculator');

  test('matches the published table for month 4', () => {
    const { balanceMonths, rows } = interestTable(group, 4, { from: 0, to: 1.8, step: 0.1 });
    expect(balanceMonths).toBe(16);
    expect(rows.map((r) => r.amount)).toEqual([
      485000, 477362, 469961, 462786, 455827, 449074, 442518, 436151, 429965, 423951,
      418103, 412415, 406879, 401490, 396242, 391129, 386146, 381289, 376553,
    ]);
    expect(rows[3].percent).toBe(0.3);
  });

  test.each([
    [4, { from: 2, to: 1, step: 0.1 }, 'less than'],
    [4, { from: 0, to: 11, step: 0.1 }, 'from 0 to 10'],
    [4, { from: 0, to: 2, step: 0 }, 'gap'],
    [4, { from: 0, to: 10, step: 0.01 }, 'too many'],
    [21, { from: 0, to: 2, step: 0.1 }, 'month'],
  ])('rejects month %p with %p', (month, range, message) => {
    expect(() => interestTable(group, month, range)).toThrow(message);
  });
});

describe('auctioning month 1', () => {
  const { firstAuctionNo } = require('../services/chitCalculator');
  const open = { ...group, monthOneAuction: true };

  test('month 1 gets an auction start and kasar', () => {
    expect(firstAuctionNo(open)).toBe(1);
    expect(calculateInstallment(open, 1)).toMatchObject({ hasAuction: true, balanceMonths: 19, auctionStart: 407563, kasarAtStart: 77437 });
    expect(calculateInstallment(open, 1, 400000)).toMatchObject({ kasarFinal: 85000, perMemberAmount: 20750 });
  });

  test('a company chit keeps month 1 without kasar', () => {
    const company = { ...open, chitType: 'company' };
    expect(firstAuctionNo(company)).toBe(2);
    expect(calculateInstallment(company, 1)).toMatchObject({ hasAuction: false, kasarFinal: 0, perMemberAmount: 25000 });
  });
});

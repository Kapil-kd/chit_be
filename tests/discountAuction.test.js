const { calculateDiscountInstallment, calculateSchedule } = require('../services/chitCalculator');

const group = { method: 'discount', chitValue: 100000, members: 20, commissionPercent: 4 };

describe('discount auction', () => {
  test('worked example: start 20,000, auction ends at 30,000', () => {
    expect(calculateDiscountInstallment(group, 2, { discountStart: 20000, discount: 30000 })).toMatchObject({
      commission: 4000,
      payout: 70000,
      perMemberAmount: 3700,
      kasarPerMember: 1300,
      kasarFinal: 26000,
      interestPerMonth: 2.06,
      isEstimate: false,
    });
  });

  test('start amount comes from interest for the balance months', () => {
    const withInterest = { ...group, interestPercent: 1 };
    expect(calculateDiscountInstallment(withInterest, 2)).toMatchObject({ discountStart: 18000, payout: 82000, isEstimate: true });
    // Never below the commission.
    expect(calculateDiscountInstallment(withInterest, 19).discountStart).toBe(4000);
  });

  test('without interest the estimate takes only the commission off', () => {
    expect(calculateDiscountInstallment(group, 5)).toMatchObject({ discountStart: 4000, perMemberAmount: 5000, kasarPerMember: 0 });
  });

  test('first and last months', () => {
    expect(calculateDiscountInstallment(group, 1)).toMatchObject({ perMemberAmount: 5000, payout: null, hasAuction: false });
    expect(calculateDiscountInstallment(group, 20)).toMatchObject({ payout: 96000, perMemberAmount: 5000, isEstimate: false });
    expect(() => calculateDiscountInstallment(group, 20, { discount: 5000 })).toThrow('last installment');
  });

  test.each([
    [{ discountStart: 20000, discount: 19999 }, 'Final auction amount'],
    [{ discountStart: 3999, discount: 30000 }, 'Start amount'],
    [{ discountStart: 20000, discount: 100000 }, 'Final auction amount'],
    [{ discountStart: 20000.5, discount: 30000 }, 'Start amount'],
  ])('rejects %p', (bid, message) => {
    expect(() => calculateDiscountInstallment(group, 2, bid)).toThrow(message);
  });

  test('schedule uses recorded auctions', () => {
    const { installments, totalPerMember } = calculateSchedule(group, { 2: 70000 }, { 2: 80000 });
    expect(installments[1]).toMatchObject({ discountStart: 20000, discount: 30000, perMemberAmount: 3700 });
    expect(totalPerMember).toBe(19 * 5000 + 3700);
  });
});

describe('month-wise start amounts', () => {
  const { resolveStartMonth, firstAuctionNo } = require('../services/chitCalculator');
  const lakhs = { method: 'discount', chitValue: 1000000, members: 20, commissionPercent: 4, monthOneAuction: true };

  test('month 1 auction: start 2,25,000, ends at 3,85,000', () => {
    expect(firstAuctionNo(lakhs)).toBe(1);
    expect(calculateDiscountInstallment(lakhs, 1, { discountStart: 225000, discount: 385000 })).toMatchObject({
      balanceMonths: 19,
      payout: 615000,
      perMemberAmount: 32750,
      kasarPerMember: 17250,
      startPercent: 1.184,
    });
  });

  test('amount and percentage give each other', () => {
    expect(resolveStartMonth(lakhs, { discountStart: 216000 }, 2)).toMatchObject({ percent: 1.2, typed: true });
    expect(resolveStartMonth(lakhs, { percent: 1.2 }, 2)).toMatchObject({ discountStart: 216000 });
    expect(resolveStartMonth(lakhs, {}, 2)).toMatchObject({ typed: false, discountStart: 40000 });
  });

  test('planned amounts are used until an auction is recorded', () => {
    const planned = { ...lakhs, startDiscounts: [225000, 216000, null] };
    expect(calculateDiscountInstallment(planned, 2).discountStart).toBe(216000);
    expect(calculateDiscountInstallment(planned, 3).discountStart).toBe(40000);
  });

  test.each([[{ discountStart: 39999 }, 2], [{ discountStart: 1000000 }, 2], [{ percent: -1 }, 2], [{ percent: 1 }, 20]])(
    'rejects %p in month %i',
    (entry, n) => expect(() => resolveStartMonth(lakhs, entry, n)).toThrow(`Month ${n}`),
  );
});

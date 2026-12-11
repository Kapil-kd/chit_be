const { calculateSchedule, resolveFixedMonth } = require('../services/chitCalculator');
const templates = require('../services/fixedTemplates');

const build = (id) => {
  const { chitValue, members, schedule } = templates.find((t) => t.id === id);
  return { method: 'fixed', chitValue, members, schedule };
};

describe('fixed method', () => {
  test.each([
    ['2l-10', 179400, 20600],
    ['5l-20', 421500, 78500],
  ])('%s totals match the published table', (id, totalPerMember, totalKasarPerMember) => {
    expect(calculateSchedule(build(id))).toMatchObject({ totalPerMember, totalKasarPerMember });
  });

  test('rows carry installment, kasar and payout', () => {
    const { installments } = calculateSchedule(build('2l-10'));
    expect(installments[0]).toMatchObject({ perMemberAmount: 20000, kasarPerMember: 0, payout: null, isEstimate: false });
    expect(installments[1]).toMatchObject({ perMemberAmount: 15400, kasarPerMember: 4600, payout: 144000 });
    expect(installments[8]).toMatchObject({ perMemberAmount: 19400, kasarPerMember: 600, payout: 190000 });
  });

  test.each([
    ['a missing month', (s) => s.pop(), 'exactly 10 months'],
    ['an installment above the even share', (s) => { s[1].installment = 20001; }, 'Month 2'],
    ['a blank payout', (s) => { s[4].payout = null; }, 'Month 5'],
    ['a payout in month 1', (s) => { s[0].payout = 1000; }, 'company month'],
    ['a fraction', (s) => { s[2].installment = 16000.5; }, 'Month 3'],
  ])('rejects %s', (name, spoil, message) => {
    const group = build('2l-10');
    group.schedule = group.schedule.map((row) => ({ ...row }));
    spoil(group.schedule);
    expect(() => calculateSchedule(group)).toThrow(message);
  });
});

describe('entering kasar instead of the installment', () => {
  const group = { chitValue: 100000, members: 20 };

  test('either side gives the other', () => {
    expect(resolveFixedMonth(group, { kasar: 1000 }, 2)).toEqual({ installment: 4000, kasarPerMember: 1000 });
    expect(resolveFixedMonth(group, { installment: 4000 }, 2)).toEqual({ installment: 4000, kasarPerMember: 1000 });
    expect(resolveFixedMonth(group, { kasar: 0 }, 1).installment).toBe(5000);
  });

  test.each([[{ kasar: 5000 }], [{ kasar: -1 }], [{ kasar: 10.5 }], [{ kasar: 1000, installment: 4500 }], [{}]])(
    'rejects %p',
    (entry) => expect(() => resolveFixedMonth(group, entry, 2)).toThrow('Month 2'),
  );
});

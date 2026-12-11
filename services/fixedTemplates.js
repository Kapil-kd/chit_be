/** Published fixed-method tables. Payout month 1 is null: it is the company / registration month. */
const rows = (installments, payouts) =>
  installments.map((installment, i) => ({ installment, payout: i === 0 ? null : payouts[i - 1] }));

module.exports = [
  {
    id: '2l-10',
    label: '2,00,000 - 10 members',
    chitValue: 200000,
    members: 10,
    schedule: rows(
      [20000, 15400, 16000, 16600, 17200, 17800, 18400, 19000, 19400, 19600],
      [144000, 150000, 156000, 162000, 168000, 174000, 184000, 190000, 194000],
    ),
  },
  {
    id: '5l-20',
    label: '5,00,000 - 20 members',
    chitValue: 500000,
    members: 20,
    schedule: rows(
      [25000, 17750, 18000, 18250, 18500, 18750, 19000, 19250, 19500, 20000,
        20500, 21000, 21500, 22000, 22500, 23000, 23500, 24000, 24500, 25000],
      [330000, 335000, 340000, 345000, 350000, 355000, 360000, 365000, 375000, 385000,
        395000, 405000, 415000, 425000, 435000, 445000, 455000, 465000, 480000],
    ),
  },
];

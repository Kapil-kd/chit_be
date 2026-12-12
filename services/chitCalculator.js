/**
 * The single source of truth for chit fund maths.
 * Pure functions only: no database, no HTTP. The client never calculates;
 * it displays what the API returns from here.
 *
 * All money values are whole rupees. Where a division does not come out even,
 * the result is rounded to the nearest rupee.
 */


class ChitCalcError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChitCalcError';
    this.status = 400;
  }
}

function assertGroup({ chitValue, members, commissionPercent }) {
  if (!Number.isSafeInteger(chitValue) || chitValue <= 0) {
    throw new ChitCalcError('chitValue must be a positive whole number of rupees');
  }
  if (!Number.isInteger(members) || members < 2 || members > 200) {
    throw new ChitCalcError('members must be a whole number from 2 to 200');
  }
  if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent >= 100) {
    throw new ChitCalcError('commissionPercent must be from 0 up to (not including) 100');
  }
}

function baseValues(group) {
  assertGroup(group);
  const { chitValue, commissionPercent, commissionAmount } = group;
  // The commission is either a flat amount or a percentage of the chit value.
  const flat = commissionAmount !== undefined && commissionAmount !== null;
  if (flat && (!Number.isSafeInteger(commissionAmount) || commissionAmount < 0 || commissionAmount >= chitValue)) {
    throw new ChitCalcError('commissionAmount must be whole rupees, less than the chit value');
  }
  const commission = flat ? commissionAmount : Math.round((chitValue * commissionPercent) / 100);
  return { commission, amountAfterCommission: chitValue - commission };
}

function assertInstallmentNo(group, installmentNo) {
  if (!Number.isInteger(installmentNo) || installmentNo < 1 || installmentNo > group.members) {
    throw new ChitCalcError(`installmentNo must be from 1 to ${group.members}`);
  }
}

/** The factor for a percentage per balance month: 0.6% over 16 months is 1.096. The standard is 1%. */
function factorFromPercent(group, installmentNo, percent) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 10) {
    throw new ChitCalcError('percentage must be from 0 to 10');
  }
  const balanceMonths = group.members - installmentNo;
  return Math.round((100 + percent * balanceMonths) * 100) / 10000;
}

/** The amount for a typed percentage, to the nearest rupee. */
function amountFromPercent(group, installmentNo, percent) {
  return Math.round(baseValues(group).amountAfterCommission / factorFromPercent(group, installmentNo, percent));
}

/**
 * The amount received in one month at every rate from `from` to `to` per cent, `step` apart.
 * Rates have at most two decimals.
 */
function interestTable(group, installmentNo, { from, to, step }) {
  if (!Number.isInteger(installmentNo) || installmentNo < 1 || installmentNo > group.members) {
    throw new ChitCalcError(`month must be from 1 to ${group.members}`);
  }
  // Counted in hundredths of a per cent, so repeated steps never drift.
  const [first, last, gap] = [from, to, step].map((value) => Math.round(value * 100));
  if (![from, to].every((value) => Number.isFinite(value) && value >= 0 && value <= 10)) {
    throw new ChitCalcError('start and end interest must be from 0 to 10');
  }
  if (last < first) throw new ChitCalcError('end interest cannot be less than start interest');
  if (!(gap >= 1)) throw new ChitCalcError('interest gap must be at least 0.01');
  const count = Math.floor((last - first) / gap) + 1;
  if (count > 201) throw new ChitCalcError('too many rows: use a bigger interest gap');
  return {
    balanceMonths: group.members - installmentNo,
    rows: Array.from({ length: count }, (_, i) => {
      const percent = (first + i * gap) / 100;
      return { percent, amount: amountFromPercent(group, installmentNo, percent) };
    }),
  };
}

/**
 * The opening bid (the amount a member gives up) for a rate per balance month:
 * amountAfterCommission x percent x balanceMonths / 100, never below the commission.
 */
function bidStartFromPercent(group, installmentNo, percent) {
  const { commission, amountAfterCommission } = baseValues(group);
  assertInstallmentNo(group, installmentNo);
  if (!Number.isFinite(percent) || percent < 0 || percent > 10) {
    throw new ChitCalcError('percentage must be from 0 to 10');
  }
  const balanceMonths = group.members - installmentNo;
  return Math.max(commission, Math.round((amountAfterCommission * percent * balanceMonths) / 100));
}

/** amountAfterCommission / factor, to the nearest rupee. */
function auctionStartFor(amountAfterCommission, factor) {
  return Math.round(amountAfterCommission / factor);
}

function validateAuctionEnd(auctionEnd, auctionStart) {
  if (!Number.isInteger(auctionEnd)) {
    throw new ChitCalcError('auctionEnd must be a whole number of rupees');
  }
  if (auctionEnd <= 0) throw new ChitCalcError('auctionEnd must be greater than 0');
  if (auctionEnd > auctionStart) {
    throw new ChitCalcError(`auctionEnd cannot be more than the auction start (${auctionStart})`);
  }
}

/**
 * Calculates one installment.
 * @param group { chitValue, members, commissionPercent }
 * @param installmentNo 1-based
 * @param auctionEnd final bid, or null/undefined to estimate with the auction start
 * @param customFactor replaces the standard 1 + balanceMonths / 100 for this month
 * @param customStart  an auction start typed as an amount; it is used as it is, without rounding
 */
function calculateInstallment(group, installmentNo, auctionEnd = null, customFactor = null, customStart = null) {
  const { commission, amountAfterCommission } = baseValues(group);
  assertInstallmentNo(group, installmentNo);

  const { chitValue, members } = group;
  const balanceMonths = members - installmentNo;
  const evenShare = Math.round(chitValue / members);
  const hasBid = auctionEnd !== null && auctionEnd !== undefined;

  // Unless the chit auctions it, month 1 belongs to the foreman/company: no auction, no kasar.
  if (installmentNo < firstAuctionNo(group)) {
    if (hasBid) throw new ChitCalcError('Installment 1 cannot have an auction');
    return {
      installmentNo,
      balanceMonths,
      factor: null,
      auctionStart: null,
      kasarAtStart: 0,
      auctionEnd: null,
      kasarFinal: 0,
      kasarPerMember: 0,
      perMemberAmount: evenShare,
      interestPerMonth: null,
      hasAuction: false,
      isLast: false,
      isEstimate: false,
    };
  }

  const isLast = balanceMonths === 0;
  const standard = (100 + balanceMonths) / 100;
  const custom = customFactor !== null && customFactor !== undefined;
  if (custom) {
    if (!Number.isFinite(customFactor) || customFactor < 1 || customFactor > 25) {
      throw new ChitCalcError('factor must be a number from 1 to 25, such as 1.18');
    }
    if (Math.abs(customFactor * 10000 - Math.round(customFactor * 10000)) > 1e-6) {
      throw new ChitCalcError('factor can have at most 4 decimal places');
    }
    if (isLast && customFactor !== 1) throw new ChitCalcError('The last installment has no kasar: its factor is 1');
  }
  const typed = customStart !== null && customStart !== undefined;
  if (typed) {
    if (!Number.isSafeInteger(customStart) || customStart < 1 || customStart > amountAfterCommission) {
      throw new ChitCalcError(`auction start must be whole rupees, from 1 to ${amountAfterCommission}`);
    }
    if (isLast && customStart !== amountAfterCommission) {
      throw new ChitCalcError('The last installment has no kasar: its auction start cannot change');
    }
  }
  const factor = typed ? Math.round((amountAfterCommission / customStart) * 10000) / 10000 : custom ? customFactor : standard;
  const auctionStart = typed ? customStart : isLast ? amountAfterCommission : auctionStartFor(amountAfterCommission, factor);
  // The rate per balance month that a typed start works out to.
  const percentPerMonth = balanceMonths > 0 ? Math.round((amountAfterCommission / auctionStart - 1) * (100 / balanceMonths) * 1000) / 1000 : 0;

  // The same start read as an opening bid: the rate per balance month of the amount after commission.
  const bidStartPercent =
    balanceMonths > 0 ? Math.round(((chitValue - auctionStart) / (amountAfterCommission * balanceMonths)) * 100 * 1000) / 1000 : 0;

  if (hasBid) {
    validateAuctionEnd(auctionEnd, auctionStart);
    if (isLast && auctionEnd !== auctionStart) {
      throw new ChitCalcError(`The last installment has no kasar: auctionEnd must be ${auctionStart}`);
    }
  }

  const effectiveEnd = hasBid ? auctionEnd : auctionStart;
  const kasarAtStart = amountAfterCommission - auctionStart;
  // The last installment has no discount, so kasar is 0 and everyone pays the even share.
  const kasarFinal = isLast ? 0 : amountAfterCommission - effectiveEnd;
  const perMemberAmount = isLast ? evenShare : Math.round((effectiveEnd + commission) / members);
  const interestPerMonth = isLast
    ? null
    : Math.round((kasarFinal / balanceMonths / effectiveEnd) * 100 * 100) / 100;

  return {
    installmentNo,
    balanceMonths,
    percentPerMonth,
    bidStartPercent,
    factor,
    auctionStart,
    kasarAtStart,
    auctionEnd: hasBid ? auctionEnd : null,
    kasarFinal,
    kasarPerMember: evenShare - perMemberAmount,
    perMemberAmount,
    interestPerMonth,
    hasAuction: true,
    isLast,
    // The last installment is fixed by the rules, so it is never an estimate.
    isEstimate: !hasBid && !isLast,
  };
}

/**
 * Discount auction: members bid up the discount taken off the chit value.
 * The winner receives chitValue - discount, and the members share that plus the commission.
 * The opening discount is typed in, or suggested as
 * chitValue x interestPercent x balanceMonths / 100, and is never below the commission.
 */
function suggestedStartDiscount(group, installmentNo) {
  const { commission } = baseValues(group);
  const interest = group.interestPercent ?? 0;
  if (!Number.isFinite(interest) || interest < 0 || interest > 100) {
    throw new ChitCalcError('interestPercent must be from 0 to 100');
  }
  const balanceMonths = group.members - installmentNo;
  // The last month has nobody left to bid against: only the commission comes off.
  if (balanceMonths === 0) return commission;
  const planned = group.startDiscounts?.[installmentNo - 1];
  if (planned !== undefined && planned !== null) return planned;
  const start = Math.max(commission, Math.round((group.chitValue * interest * balanceMonths) / 100));
  if (start >= group.chitValue) {
    throw new ChitCalcError('interestPercent is too high: the start amount would reach the whole chit value');
  }
  return start;
}

/**
 * How many customers the group takes. `members` is the number of months and of equal shares
 * the dues are divided into; in a company chit the company holds one of those shares itself.
 */
function seatCount(group) {
  if (group.seats) return group.seats;
  return group.chitType === 'company' ? group.members - 1 : group.members;
}

/**
 * The first month that is auctioned. Month 1 is auctioned only if chosen, and never in a company chit.
 * In a fixed chit, month 1 is open to a member only if it has a payout.
 */
function firstAuctionNo(group) {
  if (group.method === 'fixed') return group.schedule?.[0]?.payout ? 1 : 2;
  return group.monthOneAuction && group.chitType !== 'company' ? 1 : 2;
}

/** Start amount as a percentage of the chit value per balance month, to 3 decimals. */
function startPercent(chitValue, discountStart, balanceMonths) {
  return balanceMonths > 0 ? Math.round((discountStart / chitValue / balanceMonths) * 100 * 1000) / 1000 : null;
}

/**
 * One row of the month-wise start table, entered as an amount or as a percentage per balance
 * month. A blank row falls back to the suggestion.
 * @param entry { discountStart } | { percent } | {}
 */
function resolveStartMonth(group, entry, installmentNo) {
  const { commission } = baseValues(group);
  assertInstallmentNo(group, installmentNo);
  const balanceMonths = group.members - installmentNo;
  const given = (value) => value !== undefined && value !== null;
  const fail = (message) => {
    throw new ChitCalcError(`Month ${installmentNo}: ${message}`);
  };

  let amount = entry?.discountStart;
  if (given(entry?.percent)) {
    if (!Number.isFinite(entry.percent) || entry.percent < 0) fail('percentage must be 0 or more');
    if (balanceMonths === 0) fail('the last month takes off only the commission');
    amount = Math.round((group.chitValue * entry.percent * balanceMonths) / 100);
  }
  const typed = given(amount);
  if (!typed) amount = suggestedStartDiscount({ ...group, startDiscounts: undefined }, installmentNo);
  if (!Number.isInteger(amount)) fail('start amount must be a whole number of rupees');
  if (amount < commission) fail(`start amount cannot be less than the commission ${commission}`);
  if (amount >= group.chitValue) fail('start amount must be less than the chit value');
  if (balanceMonths === 0 && amount !== commission) fail(`the last month takes off only the commission ${commission}`);
  return { typed, discountStart: amount, percent: startPercent(group.chitValue, amount, balanceMonths) };
}

/**
 * @param bid { discountStart?, discount? } or null to estimate with the opening discount
 */
function calculateDiscountInstallment(group, installmentNo, bid = null) {
  const { commission, amountAfterCommission } = baseValues(group);
  assertInstallmentNo(group, installmentNo);
  const { chitValue, members } = group;
  const given = (value) => value !== undefined && value !== null;

  if (installmentNo < firstAuctionNo(group)) {
    if (given(bid?.discount) || given(bid?.discountStart)) {
      throw new ChitCalcError('Installment 1 cannot have an auction');
    }
    return { ...calculateInstallment(group, 1), discountStart: null, discount: null, payout: null };
  }

  const balanceMonths = members - installmentNo;
  const isLast = balanceMonths === 0;
  const discountStart = bid?.discountStart ?? suggestedStartDiscount(group, installmentNo);
  const discount = bid?.discount ?? null;

  const check = (value, name, min) => {
    if (!Number.isInteger(value)) throw new ChitCalcError(`${name} must be a whole number of rupees`);
    if (value < min) throw new ChitCalcError(`${name} cannot be less than ${min}`);
    if (value >= chitValue) throw new ChitCalcError(`${name} must be less than the chit value`);
  };
  check(discountStart, 'Start amount', commission);
  if (given(discount)) check(discount, 'Final auction amount', discountStart);
  if (isLast && (discountStart !== commission || (given(discount) && discount !== commission))) {
    throw new ChitCalcError(`The last installment has no kasar: only the commission ${commission} comes off`);
  }

  const effective = discount ?? discountStart;
  const payout = chitValue - effective;
  const kasarFinal = effective - commission;
  const perMemberAmount = Math.round((payout + commission) / members);

  return {
    installmentNo,
    balanceMonths,
    factor: null,
    discountStart,
    startPercent: startPercent(chitValue, discountStart, balanceMonths),
    discount,
    payout,
    // Stored on the auction as amounts the winner would take, like the other auction method.
    auctionStart: chitValue - discountStart,
    auctionEnd: given(discount) ? payout : null,
    kasarAtStart: discountStart - commission,
    kasarFinal,
    kasarPerMember: Math.round(chitValue / members) - perMemberAmount,
    perMemberAmount,
    interestPerMonth: isLast ? null : Math.round((kasarFinal / balanceMonths / payout) * 100 * 100) / 100,
    hasAuction: true,
    isLast,
    isEstimate: !given(discount) && !isLast,
    commission,
    amountAfterCommission,
  };
}

function calculateDiscountSchedule(group, auctionEnds, auctionStarts) {
  const base = baseValues(group);
  const installments = [];
  for (let n = 1; n <= group.members; n += 1) {
    const done = auctionEnds[n] !== undefined && auctionEnds[n] !== null;
    const bid = done
      ? { discountStart: group.chitValue - auctionStarts[n], discount: group.chitValue - auctionEnds[n] }
      : null;
    installments.push(calculateDiscountInstallment(group, n, bid));
  }
  const totalPerMember = installments.reduce((sum, row) => sum + row.perMemberAmount, 0);
  return { method: 'discount', ...base, installments, totalPerMember };
}

/**
 * A fixed month may be entered as its installment or as its kasar; the two always add up to
 * the even share. Returns both, or throws if what was entered is out of range.
 */
function resolveFixedMonth({ chitValue, members }, entry, installmentNo) {
  assertGroup({ chitValue, members, commissionPercent: 0 });
  const evenShare = Math.round(chitValue / members);
  const given = (value) => value !== undefined && value !== null;
  let installment = entry?.installment;

  if (given(entry?.kasar)) {
    if (!Number.isSafeInteger(entry.kasar) || entry.kasar < 0 || entry.kasar >= evenShare) {
      throw new ChitCalcError(`Month ${installmentNo}: kasar must be whole rupees from 0 to ${evenShare - 1}`);
    }
    if (given(installment) && installment !== evenShare - entry.kasar) {
      throw new ChitCalcError(`Month ${installmentNo}: installment and kasar must add up to ${evenShare}`);
    }
    installment = evenShare - entry.kasar;
  }
  if (!Number.isSafeInteger(installment) || installment <= 0 || installment > evenShare) {
    throw new ChitCalcError(`Month ${installmentNo}: installment must be whole rupees from 1 to ${evenShare}`);
  }
  return { installment, kasarPerMember: evenShare - installment };
}

/**
 * Fixed method: the foreman publishes each month's installment and payout in advance.
 * There is no auction and no formula; kasar is whatever the installment is below the even share.
 * @param group { chitValue, members, schedule: [{ installment, payout }] } in month order
 */
function calculateFixedSchedule(group) {
  const { chitValue, members, schedule } = group;
  assertGroup({ chitValue, members, commissionPercent: 0 });
  if (!Array.isArray(schedule) || schedule.length !== members) {
    throw new ChitCalcError(`The fixed schedule needs exactly ${members} months`);
  }
  const evenShare = Math.round(chitValue / members);

  const installments = schedule.map((entry, index) => {
    const installmentNo = index + 1;
    const { installment: amount, kasarPerMember } = resolveFixedMonth(group, entry, installmentNo);
    const payout = entry?.payout ?? null;
    // Month 1 without kasar is the company month. With kasar it may have a payout like any other.
    if (installmentNo === 1 && payout !== null && kasarPerMember === 0) {
      throw new ChitCalcError('Month 1 is the company month and has no payout');
    }
    const companyMonth = installmentNo === 1 && payout === null;
    if (!companyMonth && (!Number.isSafeInteger(payout) || payout <= 0 || payout > chitValue)) {
      throw new ChitCalcError(`Month ${installmentNo}: payout must be whole rupees from 1 to ${chitValue}`);
    }
    return {
      installmentNo,
      balanceMonths: members - installmentNo,
      factor: null,
      auctionStart: null,
      kasarAtStart: null,
      auctionEnd: null,
      kasarFinal: kasarPerMember * members,
      kasarPerMember,
      perMemberAmount: amount,
      payout,
      interestPerMonth: null,
      hasAuction: false,
      isLast: installmentNo === members,
      isEstimate: false,
    };
  });

  const sum = (key) => installments.reduce((total, row) => total + row[key], 0);
  return { method: 'fixed', installments, totalPerMember: sum('perMemberAmount'), totalKasarPerMember: sum('kasarPerMember') };
}

/**
 * Full schedule.
 * @param auctionEnds   { [installmentNo]: auctionEnd } for completed auctions
 * @param auctionStarts { [installmentNo]: auctionStart }, needed by the discount method only
 * @param factors       { [installmentNo]: factor } where an auction changed the standard one
 * @param customStarts  { [installmentNo]: auctionStart } where it was typed as an amount
 */
function calculateSchedule(group, auctionEnds = {}, auctionStarts = {}, factors = {}, customStarts = {}) {
  if (group.method === 'fixed') return calculateFixedSchedule(group);
  if (group.method === 'discount') return calculateDiscountSchedule(group, auctionEnds, auctionStarts);
  const base = baseValues(group);
  const installments = [];
  for (let n = 1; n <= group.members; n += 1) {
    installments.push(calculateInstallment(group, n, auctionEnds[n] ?? null, factors[n] ?? null, customStarts[n] ?? null));
  }
  const totalPerMember = installments.reduce((sum, row) => sum + row.perMemberAmount, 0);
  return { method: 'auction', ...base, installments, totalPerMember };
}

module.exports = {
  bidStartFromPercent,
  ChitCalcError,
  baseValues,
  calculateInstallment,
  calculateDiscountInstallment,
  firstAuctionNo,
  seatCount,
  factorFromPercent,
  amountFromPercent,
  interestTable,
  resolveStartMonth,
  suggestedStartDiscount,
  calculateFixedSchedule,
  calculateSchedule,
  resolveFixedMonth,
  validateAuctionEnd,
};

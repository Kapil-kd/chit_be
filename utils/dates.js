/** Same day of month, n-1 months after the start date; clamped for short months. */
function installmentDate(startDate, installmentNo) {
  const start = new Date(startDate);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + installmentNo - 1;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(start.getUTCDate(), lastDay)));
}

/** Today's calendar date on the server, as UTC midnight (how dates are stored). */
function today() {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

module.exports = { installmentDate, today };

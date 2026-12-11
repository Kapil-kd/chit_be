const mongoose = require('mongoose');
const { badRequest, notFound } = require('./errors');

function text(value, field, { required = false, max = 100 } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw badRequest(`${field} must be text`);
  const trimmed = value.trim();
  if (required && !trimmed) throw badRequest(`${field} is required`);
  if (trimmed.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return trimmed;
}

function integer(value, field) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw badRequest(`${field} must be a whole number`);
  }
  return value;
}

/** Parses a YYYY-MM-DD string (or ISO date) into a Date. */
function date(value, field, { fallback } = {}) {
  if ((value === undefined || value === null || value === '') && fallback !== undefined) return fallback;
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? new Date(value) : null;
  // new Date() rolls 2026-02-30 over into March, so compare the day back.
  if (!parsed || Number.isNaN(parsed.getTime()) || (value.length === 10 && parsed.toISOString().slice(0, 10) !== value)) {
    throw badRequest(`${field} must be a valid date (YYYY-MM-DD)`);
  }
  return parsed;
}

function objectId(value, what) {
  if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) throw notFound(`${what} not found`);
  return value;
}

module.exports = { text, integer, date, objectId };

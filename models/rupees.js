/** Schema type for money: whole rupees only, never floats. */
const rupees = (extra = {}) => ({
  type: Number,
  min: 0,
  validate: { validator: Number.isSafeInteger, message: '{PATH} must be a whole number of rupees' },
  ...extra,
});

module.exports = rupees;

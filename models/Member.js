const mongoose = require('mongoose');

const memberSchema = new mongoose.Schema({
  chitGroupId: { type: mongoose.Schema.Types.ObjectId, ref: 'ChitGroup', required: true, index: true },
  // A member is one customer's seat in one group. Name and contacts are copied from the customer.
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  phone: { type: String, trim: true, maxlength: 20, default: '' },
  address: { type: String, trim: true, maxlength: 300, default: '' },
  joinedAt: { type: Date, default: Date.now },
});

// A customer holds at most one seat per group.
memberSchema.index(
  { chitGroupId: 1, customerId: 1 },
  { unique: true, partialFilterExpression: { customerId: { $exists: true } } },
);

module.exports = mongoose.model('Member', memberSchema);

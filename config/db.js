const mongoose = require('mongoose');
const Auction = require('../models/Auction');
const ChitGroup = require('../models/ChitGroup');

async function connectDb(uri) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  // Make sure the unique indexes exist before any writes rely on them.
  // An old index has to be replaced first, or building the indexes fails.
  if (await Auction.updateWinnerIndex()) console.log('Updated the auction winner index');
  if (await ChitGroup.updateCodeIndex()) console.log('Updated the group code index');
  // Auction's own init() stays failed if it ran into the old index, so build its indexes directly.
  await Promise.all(Object.values(mongoose.models).map((model) => (model === Auction ? model.createIndexes() : model.init())));
}

module.exports = { connectDb };

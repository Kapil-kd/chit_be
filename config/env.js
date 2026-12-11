const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

module.exports = {
  port: Number(process.env.PORT) || 5000,
  // There is no login, so listen on this machine only unless explicitly changed.
  host: process.env.HOST || '127.0.0.1',
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/chitfund',
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
};

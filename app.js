const express = require('express');
const cors = require('cors');

function createApp({ clientOrigin } = {}) {
  const app = express();
  app.use(cors({ origin: clientOrigin || 'http://localhost:5173' }));
  app.use(express.json({ limit: '50kb' }));

  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.use('/api/chits', require('./routes/chits'));
  app.use('/api/customers', require('./routes/customers'));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (error.code === 11000) {
      return res.status(409).json({ error: 'That record already exists (installment or winner already used)' });
    }
    if (error.name === 'ValidationError') return res.status(400).json({ error: error.message });
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    return res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : error.message });
  });

  return app;
}

module.exports = { createApp };

const env = require('./config/env');
const { connectDb } = require('./config/db');
const { createApp } = require('./app');
const { linkMembersToCustomers } = require('./services/enrolment');
const { addMissingReceipts } = require('./services/paymentHistory');

const app = createApp(env);

connectDb(env.mongoUri)
  .then(async () => {
    const linked = await linkMembersToCustomers();
    if (linked) console.log(`Added ${linked} existing members to the customer list`);
    const receipts = await addMissingReceipts();
    if (receipts) console.log(`Created receipts for ${receipts} existing payments`);
    app.listen(env.port, env.host, (error) => {
      if (error) throw error;
      console.log(`API listening on http://${env.host}:${env.port}`);
    });
  })
  .catch((error) => {
    console.error(`Could not start: ${error.message}`);
    process.exit(1);
  });

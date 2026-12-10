// Download and verify the test server before Jest's per-test hook deadlines.
const { MongoMemoryServer } = require('mongodb-memory-server');

async function prepareTestDatabase() {
  const server = await MongoMemoryServer.create();
  await server.stop();
}

prepareTestDatabase().catch((error) => {
  console.error('Unable to prepare the MongoDB test server:', error);
  process.exitCode = 1;
});

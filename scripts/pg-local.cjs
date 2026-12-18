const EmbeddedPostgres = require('embedded-postgres').default;
const fs = require('fs');
const path = require('path');

async function start() {
  const databaseDir = path.resolve(__dirname, '..', '.pgdata');
  const pg = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'postgres',
    port: 5433,
    persistent: true,
    onLog: (msg) => {
      if (process.env.DEBUG_PG) console.log('[pg]', msg);
    },
    onError: (err) => console.error('[pg-err]', err),
  });

  if (!fs.existsSync(path.join(databaseDir, 'PG_VERSION'))) {
    await pg.initialise();
  }
  await pg.start();

  // Create database if it doesn't exist
  const client = pg.getPgClient('postgres');
  await client.connect();
  const res = await client.query(
    "SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = 'himalibuti_brahmi'"
  );
  if (res.rowCount > 0 && res.rows[0].enc !== 'UTF8') {
    await client.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'himalibuti_brahmi' AND pid <> pg_backend_pid()"
    );
    await client.query('DROP DATABASE himalibuti_brahmi');
  }
  const res2 = await client.query(
    "SELECT 1 FROM pg_database WHERE datname = 'himalibuti_brahmi'"
  );
  if (res2.rowCount === 0) {
    await client.query(
      "CREATE DATABASE himalibuti_brahmi WITH ENCODING 'UTF8' LC_COLLATE='C' LC_CTYPE='C' TEMPLATE=template0"
    );
    console.log('Created UTF8 database: himalibuti_brahmi');
  }
  await client.end();

  console.log('PostgreSQL running on 127.0.0.1:5433 (database: himalibuti_brahmi)');

  const shutdown = async () => {
    console.log('Stopping local PostgreSQL...');
    await pg.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Failed to start local PostgreSQL:', err);
  process.exit(1);
});

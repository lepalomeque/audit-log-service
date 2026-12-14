import { createApp } from './app';
import { config } from './config';
import { connect, ensureIndexes } from './db';

async function main() {
  if (config.apiKeys.size === 0) throw new Error('Configura al menos una clave en API_KEYS');

  const { client, db } = await connect(config.mongoUri, config.mongoDb);
  await ensureIndexes(db, config.retentionDays);

  const server = createApp(db, config.apiKeys).listen(config.port, () => {
    console.log(`Servicio de auditoría escuchando en http://localhost:${config.port}`);
  });

  const shutdown = () => {
    server.close(() => void client.close().then(() => process.exit(0)));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

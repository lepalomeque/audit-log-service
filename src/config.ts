import 'dotenv/config';

/**
 * API_KEYS tiene el formato "aplicacion:clave,otra:clave2".
 * Cada aplicación que envía eventos tiene su propia clave, y el nombre queda guardado como origen del evento.
 */
export function parseApiKeys(raw: string | undefined): Map<string, string> {
  const keys = new Map<string, string>();
  for (const pair of (raw ?? '').split(',')) {
    const [source, key] = pair.split(':').map((s) => s.trim());
    if (source && key) keys.set(key, source);
  }
  return keys;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  mongoUri: process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017',
  mongoDb: process.env.MONGODB_DB ?? 'audit',
  apiKeys: parseApiKeys(process.env.API_KEYS),
  // 0 o vacío: los eventos se conservan indefinidamente
  retentionDays: Number(process.env.RETENTION_DAYS ?? 0),
};

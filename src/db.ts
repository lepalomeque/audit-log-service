import { Collection, Db, MongoClient, ObjectId } from 'mongodb';
import type { FieldChange } from './diff';

export interface AuditEvent {
  _id?: ObjectId;
  source: string;
  action: string;
  actor: { id: string; name?: string };
  entity: { type: string; id: string };
  changes?: FieldChange[];
  metadata?: Record<string, unknown>;
  occurredAt: Date;
  receivedAt: Date;
}

export async function connect(uri: string, dbName: string): Promise<{ client: MongoClient; db: Db }> {
  const client = new MongoClient(uri);
  await client.connect();
  return { client, db: client.db(dbName) };
}

export const eventsCollection = (db: Db): Collection<AuditEvent> => db.collection<AuditEvent>('events');

/**
 * Índices pensados para las consultas habituales: historial de un registro, acciones de un usuario
 * y listado general por fecha. Si hay retención configurada, un índice TTL borra los eventos antiguos.
 */
export async function ensureIndexes(db: Db, retentionDays = 0): Promise<void> {
  const events = eventsCollection(db);
  await events.createIndexes([
    { key: { 'entity.type': 1, 'entity.id': 1, occurredAt: -1 }, name: 'entity_history' },
    { key: { 'actor.id': 1, occurredAt: -1 }, name: 'actor_history' },
    { key: { occurredAt: -1, _id: -1 }, name: 'timeline' },
  ]);
  if (retentionDays > 0) {
    await events.createIndex(
      { receivedAt: 1 },
      { name: 'retention', expireAfterSeconds: retentionDays * 86_400 },
    );
  }
}

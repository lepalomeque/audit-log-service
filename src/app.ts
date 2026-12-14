import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Db, Filter, ObjectId } from 'mongodb';
import { z, ZodError } from 'zod';
import { AuditEvent, eventsCollection } from './db';
import { diff, redact } from './diff';

const SENSITIVE_FIELDS = ['password', 'passwordHash', 'password_hash', 'token', 'secret'];
const MAX_BATCH = 100;

const eventSchema = z.object({
  action: z.string().min(1).max(50),
  actor: z.object({ id: z.string().min(1), name: z.string().max(120).optional() }),
  entity: z.object({ type: z.string().min(1).max(50), id: z.string().min(1) }),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  // Se puede enviar el registro antes y después del cambio; el servicio calcula qué campos cambiaron
  before: z.record(z.string(), z.unknown()).optional(),
  after: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const querySchema = z.object({
  source: z.string().optional(),
  action: z.string().optional(),
  actorId: z.string().optional(),
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
});

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    source?: string;
  }
}

/** El cursor codifica la posición del último evento devuelto: fecha + id, para que el orden sea estable. */
export const encodeCursor = (e: AuditEvent) =>
  Buffer.from(`${e.occurredAt.toISOString()}|${e._id!.toHexString()}`).toString('base64url');

function decodeCursor(cursor: string): { occurredAt: Date; id: ObjectId } {
  const [date, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const occurredAt = new Date(date);
  if (Number.isNaN(occurredAt.getTime()) || !id || !ObjectId.isValid(id)) throw new HttpError(400, 'Cursor no válido');
  return { occurredAt, id: new ObjectId(id) };
}

function toResponse({ _id, ...rest }: AuditEvent) {
  return { id: _id!.toHexString(), ...rest };
}

export function createApp(db: Db, apiKeys: Map<string, string>) {
  const app = express();
  const events = eventsCollection(db);

  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', async (_req, res) => {
    await db.command({ ping: 1 });
    res.json({ status: 'ok' });
  });

  // Cada aplicación se identifica con su clave; el origen del evento sale de la clave, no del cuerpo
  app.use((req, _res, next) => {
    const source = apiKeys.get(req.header('X-Api-Key') ?? '');
    if (!source) throw new HttpError(401, 'Clave de API no válida');
    req.source = source;
    next();
  });

  app.post('/events', async (req, res) => {
    const batch = Array.isArray(req.body) ? req.body : [req.body];
    if (batch.length === 0 || batch.length > MAX_BATCH) {
      throw new HttpError(400, `Se aceptan entre 1 y ${MAX_BATCH} eventos por petición`);
    }
    const receivedAt = new Date();
    const docs: AuditEvent[] = batch.map((raw) => {
      const e = eventSchema.parse(raw);
      const doc: AuditEvent = {
        source: req.source!,
        action: e.action,
        actor: e.actor,
        entity: e.entity,
        occurredAt: e.occurredAt ? new Date(e.occurredAt) : receivedAt,
        receivedAt,
      };
      if (e.before || e.after) doc.changes = redact(diff(e.before ?? {}, e.after ?? {}), SENSITIVE_FIELDS);
      if (e.metadata) doc.metadata = e.metadata;
      return doc;
    });

    const result = await events.insertMany(docs);
    res.status(201).json({ inserted: result.insertedCount, ids: Object.values(result.insertedIds).map(String) });
  });

  app.get('/events', async (req, res) => {
    const q = querySchema.parse(req.query);
    const filter: Filter<AuditEvent> = {};
    if (q.source) filter.source = q.source;
    if (q.action) filter.action = q.action;
    if (q.actorId) filter['actor.id'] = q.actorId;
    if (q.entityType) filter['entity.type'] = q.entityType;
    if (q.entityId) filter['entity.id'] = q.entityId;
    if (q.from || q.to) {
      filter.occurredAt = {
        ...(q.from && { $gte: new Date(q.from) }),
        ...(q.to && { $lt: new Date(q.to) }),
      };
    }

    const conditions: Filter<AuditEvent>[] = [filter];
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      conditions.push({ $or: [{ occurredAt: { $lt: c.occurredAt } }, { occurredAt: c.occurredAt, _id: { $lt: c.id } }] });
    }

    // Se pide uno más para saber si hay otra página
    const docs = await events
      .find({ $and: conditions })
      .sort({ occurredAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .toArray();
    const page = docs.slice(0, q.limit);
    res.json({
      items: page.map(toResponse),
      nextCursor: docs.length > q.limit ? encodeCursor(page[page.length - 1]) : null,
    });
  });

  app.get('/events/:id', async (req, res) => {
    if (!ObjectId.isValid(req.params.id)) throw new HttpError(404, 'Evento no encontrado');
    const doc = await events.findOne({ _id: new ObjectId(req.params.id) });
    if (!doc) throw new HttpError(404, 'Evento no encontrado');
    res.json(toResponse(doc));
  });

  // Resumen de actividad: cuántos eventos hubo por aplicación y acción en un periodo
  app.get('/stats', async (req, res) => {
    const q = querySchema.pick({ from: true, to: true }).parse(req.query);
    const match: Filter<AuditEvent> = {};
    if (q.from || q.to) {
      match.occurredAt = { ...(q.from && { $gte: new Date(q.from) }), ...(q.to && { $lt: new Date(q.to) }) };
    }
    const rows = await events
      .aggregate<{ source: string; action: string; count: number; lastAt: Date }>([
        { $match: match },
        { $group: { _id: { source: '$source', action: '$action' }, count: { $sum: 1 }, lastAt: { $max: '$occurredAt' } } },
        { $project: { _id: 0, source: '$_id.source', action: '$_id.action', count: 1, lastAt: 1 } },
        { $sort: { count: -1, source: 1, action: 1 } },
      ])
      .toArray();
    res.json(rows);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Ruta no encontrada' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) return res.status(400).json({ error: 'Datos no válidos', details: err.issues });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof SyntaxError) return res.status(400).json({ error: 'JSON no válido' });
    console.error(err);
    return res.status(500).json({ error: 'Error interno del servidor' });
  });

  return app;
}

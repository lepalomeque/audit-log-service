import { randomBytes } from 'node:crypto';
import { Db, MongoClient } from 'mongodb';
import request from 'supertest';
import { createApp } from '../src/app';
import { ensureIndexes } from '../src/db';

// Cada ejecución usa una base de datos propia que se borra al terminar
const uri = process.env.MONGODB_URI_TEST ?? 'mongodb://127.0.0.1:27017';
const keys = new Map([
  ['clave-citas', 'citas-api'],
  ['clave-web', 'panel-web'],
]);

let client: MongoClient;
let db: Db;
let app: ReturnType<typeof createApp>;

const asCitas = () => ({ 'X-Api-Key': 'clave-citas' });
const asWeb = () => ({ 'X-Api-Key': 'clave-web' });

const event = (overrides: Record<string, unknown> = {}) => ({
  action: 'update',
  actor: { id: 'u1', name: 'Recepción' },
  entity: { type: 'patient', id: '42' },
  ...overrides,
});

beforeAll(async () => {
  client = await MongoClient.connect(uri);
  db = client.db(`audit_test_${randomBytes(4).toString('hex')}`);
  await ensureIndexes(db, 30);
  app = createApp(db, keys);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

describe('autenticación', () => {
  it('rechaza peticiones sin clave o con una clave desconocida', async () => {
    expect((await request(app).get('/events')).status).toBe(401);
    expect((await request(app).get('/events').set('X-Api-Key', 'otra')).status).toBe(401);
  });

  it('/health no necesita clave', async () => {
    expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
  });
});

describe('registro de eventos', () => {
  it('guarda un evento con el origen de la clave y calcula los cambios', async () => {
    const res = await request(app)
      .post('/events')
      .set(asCitas())
      .send(
        event({
          source: 'intento-de-suplantar',
          before: { phone: '0991111111', password: 'vieja' },
          after: { phone: '0992222222', password: 'nueva' },
        }),
      );
    expect(res.status).toBe(201);
    expect(res.body.inserted).toBe(1);

    const saved = await request(app).get(`/events/${res.body.ids[0]}`).set(asCitas());
    expect(saved.body).toMatchObject({
      source: 'citas-api',
      action: 'update',
      changes: [
        { field: 'password', from: '[oculto]', to: '[oculto]' },
        { field: 'phone', from: '0991111111', to: '0992222222' },
      ],
    });
  });

  it('acepta lotes y valida cada evento', async () => {
    const ok = await request(app)
      .post('/events')
      .set(asWeb())
      .send([event({ action: 'login', entity: { type: 'user', id: 'u1' } }), event({ action: 'view' })]);
    expect(ok.body.inserted).toBe(2);

    const bad = await request(app).post('/events').set(asWeb()).send([event(), { action: 'sin-actor' }]);
    expect(bad.status).toBe(400);

    const tooMany = await request(app).post('/events').set(asWeb()).send(Array.from({ length: 101 }, () => event()));
    expect(tooMany.status).toBe(400);
  });

  it('responde 400 si el JSON está mal formado', async () => {
    const res = await request(app).post('/events').set(asWeb()).set('Content-Type', 'application/json').send('{"a":');
    expect(res.status).toBe(400);
  });
});

describe('consultas', () => {
  beforeAll(async () => {
    // 25 eventos del paciente 7, uno por minuto
    const base = Date.parse('2026-03-01T10:00:00Z');
    const batch = Array.from({ length: 25 }, (_, i) =>
      event({ entity: { type: 'patient', id: '7' }, occurredAt: new Date(base + i * 60_000).toISOString() }),
    );
    await request(app).post('/events').set(asCitas()).send(batch).expect(201);
  });

  it('devuelve el historial de un registro, del más reciente al más antiguo, paginado con cursor', async () => {
    const first = await request(app).get('/events?entityType=patient&entityId=7&limit=10').set(asCitas());
    expect(first.body.items).toHaveLength(10);
    expect(first.body.items[0].occurredAt).toBe('2026-03-01T10:24:00.000Z');

    const seen = new Set<string>(first.body.items.map((e: { id: string }) => e.id));
    let cursor = first.body.nextCursor;
    let pages = 1;
    while (cursor) {
      const next = await request(app).get(`/events?entityType=patient&entityId=7&limit=10&cursor=${cursor}`).set(asCitas());
      next.body.items.forEach((e: { id: string }) => seen.add(e.id));
      cursor = next.body.nextCursor;
      pages++;
    }
    expect(pages).toBe(3);
    expect(seen.size).toBe(25);
  });

  it('filtra por rango de fechas', async () => {
    const res = await request(app)
      .get('/events?entityId=7&from=2026-03-01T10:05:00Z&to=2026-03-01T10:10:00Z')
      .set(asCitas());
    expect(res.body.items).toHaveLength(5);
  });

  it('rechaza cursores manipulados', async () => {
    const res = await request(app).get('/events?cursor=no-es-un-cursor').set(asCitas());
    expect(res.status).toBe(400);
  });

  it('resume la actividad por aplicación y acción', async () => {
    const res = await request(app).get('/stats').set(asCitas());
    expect(res.body[0]).toMatchObject({ source: 'citas-api', action: 'update', count: 26 });
    expect(res.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'panel-web', action: 'login', count: 1 }),
        expect.objectContaining({ source: 'panel-web', action: 'view', count: 1 }),
      ]),
    );
  });

  it('crea el índice de retención', async () => {
    const indexes = await db.collection('events').indexes();
    expect(indexes.find((i) => i.name === 'retention')?.expireAfterSeconds).toBe(30 * 86_400);
  });

  it('devuelve 404 para un id inexistente', async () => {
    expect((await request(app).get('/events/000000000000000000000000').set(asCitas())).status).toBe(404);
    expect((await request(app).get('/events/abc').set(asCitas())).status).toBe(404);
  });
});

# Servicio de auditoría

![CI](https://github.com/lepalomeque/audit-log-service/actions/workflows/ci.yml/badge.svg)

Microservicio que guarda el historial de acciones de otras aplicaciones: quién hizo qué, sobre qué registro y cuándo. Las aplicaciones envían eventos por HTTP y luego se puede consultar el historial de un registro, la actividad de un usuario o un resumen por periodo.

Está pensado para acompañar a [medical-appointments-api](https://github.com/lepalomeque/medical-appointments-api), por ejemplo para registrar quién canceló una cita o modificó los datos de un paciente. Proyecto de portafolio con datos ficticios.

## Tecnologías

- Node.js 22, TypeScript y Express 5
- MongoDB 7 con el driver oficial (sin ODM): índices compuestos, índice TTL y agregaciones
- zod para validar las peticiones
- Jest y Supertest con MongoDB real
- Docker, Docker Compose y GitHub Actions

## Decisiones de diseño

- **Solo inserción.** No hay endpoints para editar ni borrar eventos: un historial que se puede modificar no sirve como auditoría. Los eventos antiguos los elimina MongoDB con un índice TTL si se configura `RETENTION_DAYS`.
- **El origen lo pone el servidor.** Cada aplicación tiene su clave (`X-Api-Key`) y el campo `source` se toma de ella, no del cuerpo, así una aplicación no puede hacerse pasar por otra.
- **Cambios calculados en el servicio.** La aplicación puede enviar el registro antes y después (`before`/`after`) y el servicio guarda solo los campos que cambiaron. Los campos sensibles (`password`, `token`…) se guardan como `[oculto]`.
- **Paginación por cursor.** Con muchos eventos, `skip` se vuelve lento; el cursor guarda la fecha y el id del último evento devuelto y la consulta usa el índice `occurredAt, _id`.
- **Índices** según las consultas: historial de un registro (`entity.type, entity.id, occurredAt`), acciones de un usuario (`actor.id, occurredAt`) y línea de tiempo general.

## Endpoints

Todas las rutas, salvo `/health`, requieren la cabecera `X-Api-Key`.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/health` | Estado del servicio y de la conexión a MongoDB |
| POST | `/events` | Registra un evento o un lote (máx. 100) |
| GET | `/events?entityType=&entityId=&actorId=&action=&source=&from=&to=&limit=&cursor=` | Consulta paginada, del más reciente al más antiguo |
| GET | `/events/:id` | Un evento |
| GET | `/stats?from=&to=` | Número de eventos por aplicación y acción |

### Ejemplo

```bash
curl -X POST http://localhost:4000/events \
  -H "X-Api-Key: clave-citas-api" -H "Content-Type: application/json" \
  -d '{
    "action": "update",
    "actor": { "id": "7", "name": "Recepción" },
    "entity": { "type": "appointment", "id": "15" },
    "before": { "status": "scheduled" },
    "after":  { "status": "cancelled" }
  }'
```

Queda guardado así:

```json
{
  "source": "citas-api",
  "action": "update",
  "actor": { "id": "7", "name": "Recepción" },
  "entity": { "type": "appointment", "id": "15" },
  "changes": [{ "field": "status", "from": "scheduled", "to": "cancelled" }],
  "occurredAt": "2026-12-14T19:29:04.112Z",
  "receivedAt": "2026-12-14T19:29:04.112Z"
}
```

La respuesta de `GET /events` trae `items` y `nextCursor`; para la página siguiente se repite la consulta con `cursor=<nextCursor>` hasta que sea `null`.

## Cómo ejecutarlo

Con Docker:

```bash
docker compose up -d --build
curl http://localhost:4000/health
```

En local (Node.js 22):

```bash
docker compose up -d mongo
npm ci
cp .env.example .env
npm run dev
```

## Pruebas

Se ejecutan contra MongoDB real; cada ejecución crea una base de datos temporal y la borra al terminar.

```bash
docker compose up -d mongo
npm test
```

Cubren la autenticación por clave, el cálculo y la ocultación de cambios, los lotes y su validación, la paginación por cursor, los filtros por fecha, las estadísticas y la creación del índice TTL.

## Autor

Leiver Palomeque · [LinkedIn](https://www.linkedin.com/in/leiver-palomeque-28a191454/) · [GitHub](https://github.com/lepalomeque)

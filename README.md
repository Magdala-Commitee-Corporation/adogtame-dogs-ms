# adogtame-dogs-ms

Microservicio `Dogs` de Adogtame. Función AWS Lambda en TypeScript detrás de su propia API HTTP de API Gateway, desplegada con SST v4.

Documentación del servicio: [`adog_MS.md`](https://github.com/Magdala-Commitee-Corporation/adogtame-docs/blob/main/agent/instruments/adog_MS.md).

## Ambientes

| Stage | API directa | Por CloudFront |
|---|---|---|
| `dev` | https://dogs-api.dev.adogtame.vieerr.xyz | https://dev.adogtame.vieerr.xyz/api/dogs |
| `prod` | https://dogs-api.adogtame.vieerr.xyz | https://adogtame.vieerr.xyz/api/dogs |

La API limita el tráfico a 50 peticiones por segundo con ráfagas de 100 y responde 429 al exceder (RNF-23).

## Uso

```bash
npm install
npm test             # node:test + PGlite (sin Docker ni AWS)
npm run typecheck
npm run dev          # sst dev en el stage dev
npm run deploy:dev
npm run db:generate  # nueva migración a partir de src/db/schema.ts
npm run db:migrate -- dev   # aplica las migraciones a la base `dogs` por la Data API
npm run db:seed -- dev      # razas y colores (idempotente)
```

Requiere el perfil de AWS `bier-personal`. La base `dogs` la crea `adogtame-infra` (`db:bootstrap`). Las credenciales del clúster se leen de SSM `/adogtame/<stage>/db/*`.

## Rutas públicas

El Router de CloudFront quita el prefijo `/api/dogs`; aquí las rutas empiezan en `/`. La identidad llega del autorizador de sesión, nunca del cliente. Los errores siguen el contrato `{ codigo, mensaje, detalles? }`.

| Método y ruta | Quién | Descripción |
|---|---|---|
| `GET /` | Público | Perros disponibles con filtros y paginación (abajo). Administrador: `?incluirEliminados=true` incluye eliminados, de cuentas dadas de baja y adoptados. |
| `GET /{id}` | Público | Ficha con fotos y publicador. Adoptado: `estado: "adoptado"`. Eliminado o de cuenta dada de baja: 404 (el administrador sí lo ve, con `eliminado: true`). |
| `POST /photos` | Sesión | Sube **una** foto (multipart, campo `file`). Responde `201 { clave }` con la clave en `tmp/`. |
| `POST /{id}/photos` | Publicador | Igual que `/photos`, comprobando que el perro es tuyo. |
| `POST /` | Sesión | Publica un perro (`fotos`: de 1 a 5 claves de `tmp/`). Responde `201` con la ficha. |
| `PUT /{id}` | Publicador | Edita todos los datos y las fotos (`fotos`: claves `tmp/` nuevas y claves finales que se conservan, en orden). El administrador recibe 403. |
| `DELETE /{id}` | Publicador o administrador | Borrado lógico irreversible; publica `PerroEliminado`. `204`. |
| `GET /mine` | Sesión | Mis perros (disponibles y adoptados), del más reciente al más antiguo. |
| `PUT /{id}/status` | Publicador | Cuerpo `{ "estado": "adoptado" \| "disponible" }`. Publica `PerroAdoptado` al adoptar; conserva la fecha de publicación. |
| `PUT /{id}/favorite`, `DELETE /{id}/favorite` | Sesión | Marca o quita el favorito (idempotente, `204`). |
| `GET /favorites` | Sesión | Favoritos del último agregado al primero; incluye adoptados y excluye eliminados. |
| `GET /catalogs/breeds`, `GET /catalogs/colors` | Público | Valores activos (el administrador ve todos). `[{ id, nombre, activo, enUso }]`. |
| `POST /catalogs/{breeds\|colors}` | Administrador | `{ nombre }` → `201`. Nombre repetido (sin importar mayúsculas): 409 «El valor ya existe». |
| `PUT /catalogs/{breeds\|colors}/{id}` | Administrador | `{ nombre?, activo? }` (renombrar, activar, desactivar). |
| `DELETE /catalogs/{breeds\|colors}/{id}` | Administrador | `204`; en uso: 409 «El valor está en uso; solo puede desactivarse». |
| `GET /health` | Público | Estado del servicio. |

Las listas (`/`, `/mine`, `/favorites`) responden `{ items, total, pagina, limite }`; parámetros `pagina` (1) y `limite` (100, máximo 100).

### Filtros de `GET /`

Los mismos nombres que usa la web (`adogtame-web/src/api/rutas.ts`); un filtro vacío se ignora y se combinan con «y».

| Parámetro | Valores |
|---|---|
| `q` | Parte del nombre, sin distinguir mayúsculas. |
| `raza`, `color` | Id del catálogo. |
| `edad` | `cachorro` (menos de 1 año), `joven` (1 a 3), `adulto` (3 a 8), `senior` (más de 8). Se calcula con la fecha de nacimiento. |
| `tamano` | `pequeno`, `mediano`, `grande`. |
| `sexo` | `macho`, `hembra`. |
| `pelaje` | `corto`, `mediano`, `largo`. |
| `esterilizado` | `true`, `false`. |
| `publicadoDesde` | Fecha `YYYY-MM-DD` (hora de Ecuador). |
| `incluirEliminados` | `true`: solo para el administrador. |

```bash
curl 'https://dev.adogtame.vieerr.xyz/api/dogs?tamano=mediano&sexo=macho&edad=adulto'
```

```json
{ "items": [{ "idPerro": "…", "nombre": "Rex", "fechaNacimiento": "2020-04-01", "tamano": "mediano", "sexo": "macho",
  "estado": "disponible", "fotoPrincipal": "perros/<id>/<uuid>.jpg", "raza": { "id": 1, "nombre": "Mestizo" },
  "esFavorito": false, "eliminado": false, "idPublicador": "…", "fechaPublicacion": "2026-12-15T…Z",
  "publicador": { "idUsuario": "…", "nombre": "Ana", "rol": "MIEMBRO", "fotoUrl": null, "verificado": false, "eliminado": false } }],
  "total": 1, "pagina": 1, "limite": 100 }
```

El `publicador` lo pide el servicio a `Auth` en un solo lote. Si `Auth` falla, los perros se devuelven con `publicador: null` y se registra el error. En la ficha, el teléfono y el correo del publicador solo se incluyen con sesión (RN-15).

### Fotos

1. `POST /photos` (multipart, campo `file`, una por petición): máximo 2 MB; el tipo (JPEG, PNG o WebP) se decide por los primeros bytes, no por la extensión; se **quitan los metadatos** y se genera el nombre. Queda en `tmp/<uuid>.<ext>`, que expira en 1 día.
2. `POST /` (o `PUT /{id}`) con `fotos: ["tmp/…"]`: cada foto se mueve a `perros/<idPerro>/<uuid>.<ext>`. Si falla un movimiento o la base, se borran las ya movidas y no queda ningún perro a medias (RNF-11).
3. Las fotos se sirven en `https://<dominio>/fotos/<clave>`. Al eliminar un perro no se borran (RN-23); al quitarlas en una edición, sí.

**Metadatos sin dependencias nativas:** la limpieza (EXIF, XMP, comentarios, bloques de texto) la hace `@adogtame/shared/storage` recortando los segmentos del propio archivo, sin recodificar la imagen (sin `sharp` ni binarios en el paquete de la Lambda).

## Operaciones internas

La función `Internal` (SSM `/adogtame/<stage>/dogs/internal-fn` y `internal-fn-arn`) expone, con los esquemas de `@adogtame/shared/contracts`:

| Operación | La usa | Descripción |
|---|---|---|
| `consultarPerros({ ids })` | Requests | Lote (hasta 100): `{ idPerro, nombre, estado, idPublicador, publicadorEliminado, fotoPrincipal, fechaPublicacion }`. No devuelve eliminados. |
| `candidatos({ excluirPublicador, excluirCachorros, excluirNecesidadesEspeciales, limite })` | Recommendation | Disponibles, visibles, no propios, con los atributos de la fórmula (sin ubicación). |
| `marcarAdoptado({ idPerro, origen })` | Requests | Idempotente. Con `origen: "requests"` (por omisión) no publica `PerroAdoptado`. |
| `listarPerrosDePublicador({ idPublicador, limite })` | Auth | Perros visibles (disponibles y adoptados) de un perfil público. |

## Datos

PostgreSQL (base `dogs` del clúster Aurora compartido, Drizzle por la Data API con reintento mientras el clúster se reanuda): `perro`, `foto_perro`, `raza`, `color`, `favorito`, `outbox`, `evento_procesado` (idempotencia) y `cuenta_cambio` (última baja o restauración aplicada por cuenta, para ignorar eventos desordenados). Migraciones en `drizzle/`. La regla «fecha de nacimiento no futura ni de más de 20 años» se valida en el servicio (un `CHECK` con `current_date` fallaría al actualizar un perro viejo); la base conserva `peso_kg` entre 0,5 y 90 y los límites de texto.

## Eventos

La función `Events` está suscrita **directamente** a los temas SNS de `adogtame-infra`, con filtro por tipo de evento (`suscribirFuncionASns` de `@adogtame/shared/sst`): sin colas intermedias, sin sondeo y sin costo en reposo. Lambda reintenta la invocación 2 veces y, agotados los intentos, deja el evento en la cola de fallos `EventsDlq` (sin consumidor). El consumidor (`src/handlers/events.ts`) tiene un límite de 60 s. Detalle de los eventos en `adog_MS.md` §7.

Los eventos pendientes del *outbox* se reenvían en la siguiente petición que use la base, sin tarea programada, para no despertar el cluster de Aurora pausado (`adog_ARCH.md` §4.2).

## Ramas

`main` (producción), `dev` (integración) y `testing` (pruebas).

El consumidor aplica `AdopcionAceptada` (marca adoptado y publica `PerroAdoptado`) y `CuentaEliminada` / `CuentaRestaurada` (marca `publicador_eliminado` de los perros de la cuenta, ignorando eventos más antiguos que el último aplicado). Publica `PerroAdoptado` y `PerroEliminado` por el outbox; los pendientes salen al terminar cada petición o lote.

## Pruebas en local

```bash
npm run lint
npm test                  # unitarias, sin Docker
npm run test:coverage     # unitarias con cobertura mínima
docker compose up -d --wait# PostgreSQL
npm run test:integration  # usa .env.integration.testing
docker compose down
```

## CI/CD y pruebas

- **Pruebas:** convenciones en [`TESTING.md`](https://github.com/Magdala-Commitee-Corporation/adogtame-shared/blob/dev/TESTING.md). `npm run lint`, `npm run typecheck` y `npm test` deben pasar.
- **CI** (`.github/workflows/ci.yml`): en cada *pull request* a `dev`, `testing` o `main`, y en cada *push* a `testing`, corre con Node 24 lint (Biome), typecheck, pruebas unitarias y de integración (PostgreSQL). En los PR a `testing` o `main` y en los *push* a `testing` exige además cobertura mínima (90 % de líneas y ramas, 85 % de funciones) y `npm audit` sin vulnerabilidades altas en las dependencias de producción. El check `CI` resume el resultado. No accede a AWS.
- **Despliegue a `dev`:** al unir a `dev`, `.github/workflows/cd.yml` valida con el CI y luego ejecuta `npx sst deploy --stage dev` con el rol de GitHub OIDC `adogtame-github-deploy-dev` (variable de repositorio `AWS_DEPLOY_ROLE_ARN`). Hay un solo despliegue a la vez por repositorio (`concurrency`).
- **Migraciones:** después del despliegue corre `npx tsx scripts/db.ts migrate dev` contra Aurora.
- **Producción:** el trabajo `deploy-prod` (rama `main`) está **desactivado**: solo corre si la variable `DEPLOY_PROD` vale `true` y existe `AWS_DEPLOY_ROLE_ARN_PROD`.

/**
 * HTTP API of the Dogs service. One Hono app inside one Lambda function; the same app runs in
 * tests against PGlite (app.request()). The Router strips `/api/dogs`, so routes start at `/`.
 *
 * Identity comes from the session authorizer (`identidad()`), never from the client.
 * Route order matters: `/mine`, `/favorites`, `/photos` and `/catalogs/*` are registered before `/:id`.
 */
import {
  type EntornoIdentidad,
  ApiError,
  crearApp,
  crearLogger,
  exigirIdentidad,
  dependenciaNoDisponible,
  noEncontrado,
  requiereRol,
  requiereSesion,
  validacion,
} from "@adogtame/shared";
import type { AlmacenamientoImagenes } from "@adogtame/shared/storage";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import {
  type TipoCatalogo,
  crearItem,
  crearItemSchema,
  editarItem,
  editarItemSchema,
  eliminarItem,
  listarCatalogo,
} from "./catalogs.js";
import type { Db } from "./db/client.js";
import {
  type Servicios,
  cambiarEstado,
  crearPerro,
  editarPerro,
  eliminarPerro,
  exigirPublicador,
  listarFavoritos,
  listarMisPerros,
  listarPerros,
  marcarFavorito,
  obtenerPerro,
  quitarFavorito,
} from "./dogs.js";
import { estadoSchema, filtrosSchema, formularioPerroSchema, paginaSchema } from "./dominio.js";
import { type Publicador, publishPending } from "./lib/outbox.js";
import type { ObtenerPublicadores } from "./publishers.js";

export interface AppDeps {
  /** Undefined when the stage has no database (adog_ARCH.md §3.6). */
  db?: Db;
  /** Publishes outbox events to SNS. Undefined disables publishing. */
  publish?: Publicador;
  /** Photo storage (S3). Undefined answers DEPENDENCIA_NO_DISPONIBLE on uploads. */
  almacenamiento?: AlmacenamientoImagenes;
  /** Batch lookup of publishers in Auth. Undefined or failing: dogs are returned with `publicador: null`. */
  publicadores?: ObtenerPublicadores;
  stage?: string;
}

type Env = { Variables: EntornoIdentidad["Variables"] & { db: Db } };

const leerJson = async (c: { req: { json: () => Promise<unknown> } }) => {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, "VALIDACION", "El cuerpo de la petición debe ser JSON.");
  }
};

/** Catalog ids are SMALLINT: anything else cannot exist, so it is a 404 like any missing value. */
const idCatalogo = (valor: string) => {
  const id = Number(valor);
  if (!Number.isInteger(id) || id < 1 || id > 32767) throw noEncontrado("El valor no existe.");
  return id;
};

export const createApp = (deps: AppDeps) => {
  const app = crearApp<Env>("dogs");
  const log = crearLogger("dogs");
  const servicios = (c: { var: { db: Db } }): Servicios => ({
    db: c.var.db,
    almacenamiento: deps.almacenamiento,
    publicadores: deps.publicadores,
    log,
  });
  const contexto = (c: { var: { identidad: import("@adogtame/shared").Identidad | null; requestId?: string } }) => ({
    identidad: c.var.identidad,
    requestId: c.var.requestId,
  });

  /** Requires the database and, after the request, publishes pending outbox events (adog_ARCH.md §4.2). */
  const conBase = createMiddleware<Env>(async (c, next) => {
    if (!deps.db) throw dependenciaNoDisponible();
    c.set("db", deps.db);
    await next();
    if (deps.publish) {
      await publishPending(deps.db, deps.publish).catch((error) =>
        console.error(JSON.stringify({ servicio: "dogs", outbox: "flush-failed", error: String(error) })),
      );
    }
  });

  app.get("/health", (c) =>
    c.json({ service: "dogs", stage: deps.stage ?? "unknown", status: "ok", database: deps.db ? "configured" : "none" }),
  );

  // Catalogs (RF-19, RF-30): anyone reads, only the administrator writes.
  const catalogos = new Hono<Env>();
  catalogos.use(conBase);
  for (const tipo of ["breeds", "colors"] as TipoCatalogo[]) {
    catalogos.get(`/${tipo}`, async (c) => c.json(await listarCatalogo(c.var.db, tipo, c.var.identidad?.rol === "ADMINISTRADOR")));
    catalogos.post(`/${tipo}`, requiereRol<Env>("ADMINISTRADOR"), async (c) =>
      c.json(await crearItem(c.var.db, tipo, crearItemSchema.parse(await leerJson(c))), 201),
    );
    catalogos.put(`/${tipo}/:id`, requiereRol<Env>("ADMINISTRADOR"), async (c) =>
      c.json(await editarItem(c.var.db, tipo, idCatalogo(c.req.param("id")), editarItemSchema.parse(await leerJson(c)))),
    );
    catalogos.delete(`/${tipo}/:id`, requiereRol<Env>("ADMINISTRADOR"), async (c) => {
      await eliminarItem(c.var.db, tipo, idCatalogo(c.req.param("id")));
      return c.body(null, 204);
    });
  }
  app.route("/catalogs", catalogos);

  /** One photo per request (multipart, field `file`): validated by content, stripped, stored in `tmp/` (RF-19, RNF-22). */
  const subirFoto = async (c: Context<Env>) => {
    if (!deps.almacenamiento) throw dependenciaNoDisponible();
    const cuerpo = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const archivo = cuerpo.file ?? cuerpo.foto;
    if (!(archivo instanceof File)) throw validacion("Adjunta una imagen.", [{ campo: "file", mensaje: "Adjunta una imagen." }]);
    try {
      const { clave } = await deps.almacenamiento.subirTemporal(new Uint8Array(await archivo.arrayBuffer()));
      return c.json({ clave }, 201);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      log.error("no se pudo guardar la foto temporal", { error: String(error) });
      throw dependenciaNoDisponible(503, "No se pudo guardar la foto. Inténtalo de nuevo.");
    }
  };
  app.post("/photos", requiereSesion<Env>(), subirFoto);

  // `/mine` and `/favorites` go before `/:id` so the id route cannot capture them.
  const perros = new Hono<Env>();
  perros.use(conBase);
  perros.get("/", async (c) =>
    c.json(await listarPerros(servicios(c), contexto(c), filtrosSchema.parse(c.req.query()), paginaSchema.parse(c.req.query()))),
  );
  perros.get("/mine", requiereSesion<Env>(), async (c) =>
    c.json(await listarMisPerros(servicios(c), contexto(c), exigirIdentidad(c).idUsuario, paginaSchema.parse(c.req.query()))),
  );
  perros.get("/favorites", requiereSesion<Env>(), async (c) =>
    c.json(await listarFavoritos(servicios(c), contexto(c), exigirIdentidad(c).idUsuario, paginaSchema.parse(c.req.query()))),
  );
  perros.post("/", requiereSesion<Env>(), async (c) =>
    c.json(await crearPerro(servicios(c), contexto(c), formularioPerroSchema.parse(await leerJson(c))), 201),
  );
  perros.get("/:id", async (c) => c.json(await obtenerPerro(servicios(c), contexto(c), c.req.param("id"))));
  perros.put("/:id", requiereSesion<Env>(), async (c) =>
    c.json(await editarPerro(servicios(c), contexto(c), c.req.param("id"), formularioPerroSchema.parse(await leerJson(c)))),
  );
  perros.delete("/:id", requiereSesion<Env>(), async (c) => {
    await eliminarPerro(servicios(c), contexto(c), c.req.param("id"));
    return c.body(null, 204);
  });
  perros.put("/:id/status", requiereSesion<Env>(), async (c) =>
    c.json(await cambiarEstado(servicios(c), contexto(c), c.req.param("id"), estadoSchema.parse(await leerJson(c)).estado)),
  );
  perros.put("/:id/favorite", requiereSesion<Env>(), async (c) => {
    await marcarFavorito(servicios(c), contexto(c), c.req.param("id"));
    return c.body(null, 204);
  });
  perros.delete("/:id/favorite", requiereSesion<Env>(), async (c) => {
    await quitarFavorito(servicios(c), contexto(c), c.req.param("id"));
    return c.body(null, 204);
  });
  perros.post("/:id/photos", requiereSesion<Env>(), async (c) => {
    await exigirPublicador(servicios(c), contexto(c), c.req.param("id"));
    return subirFoto(c);
  });
  app.route("/", perros);

  return app;
};

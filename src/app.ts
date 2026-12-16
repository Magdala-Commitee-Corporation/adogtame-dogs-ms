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
  dependenciaNoDisponible,
  noEncontrado,
  requiereRol,
} from "@adogtame/shared";
import { Hono } from "hono";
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
import { type Publicador, publishPending } from "./lib/outbox.js";

export interface AppDeps {
  /** Undefined when the stage has no database (adog_ARCH.md §3.6). */
  db?: Db;
  /** Publishes outbox events to SNS. Undefined disables publishing. */
  publish?: Publicador;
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

  return app;
};

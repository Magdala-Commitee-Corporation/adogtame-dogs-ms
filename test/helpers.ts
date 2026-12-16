import { type Identidad } from "@adogtame/shared";
import { entornoConIdentidad } from "@adogtame/shared/testing";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp } from "../src/app.js";
import type { Db } from "../src/db/client.js";
import * as schema from "../src/db/schema.js";
import { seed } from "../src/db/seed.js";
import type { Evento } from "../src/lib/outbox.js";

export const ID_ADMIN = "00000000-0000-4000-8000-0000000000aa";
export const ID_ANA = "00000000-0000-4000-8000-000000000001";
export const ID_LUIS = "00000000-0000-4000-8000-000000000002";
export const ADMIN: Identidad = { idUsuario: ID_ADMIN, rol: "ADMINISTRADOR", idPersona: ID_ADMIN, idRefugio: null };
export const ANA: Identidad = { idUsuario: ID_ANA, rol: "MIEMBRO", idPersona: ID_ANA, idRefugio: null };
export const LUIS: Identidad = { idUsuario: ID_LUIS, rol: "MIEMBRO", idPersona: ID_LUIS, idRefugio: null };

/** In-process PostgreSQL (PGlite) with the real migrations and seed: no Docker, no AWS. */
export const createTestDb = async (): Promise<Db> => {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  await seed(db as unknown as Db);
  return db as unknown as Db;
};

export const createTestApp = async () => {
  const db = await createTestDb();
  const published: Evento[] = [];
  const app = createApp({ db, stage: "test", publish: async (evento) => void published.push(evento) });
  /** `identidad`: lo que entregaría el autorizador. Por omisión, un administrador. `null` = visitante. */
  const call = (method: string, path: string, body?: unknown, identidad: Identidad | null = ADMIN) =>
    app.request(
      path,
      { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
      entornoConIdentidad(identidad),
    );
  return { app, db, call, published };
};

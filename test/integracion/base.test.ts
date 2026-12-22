/**
 * Integración con un PostgreSQL real (`compose.yaml`): migraciones, restricciones, concurrencia y la API.
 * En AWS el acceso es por la Data API de Aurora, que no se puede reproducir en local; aquí se usa el
 * controlador `node-postgres`. Cada ejecución crea su propia base y la elimina al terminar.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { setTimeout as esperar } from "node:timers/promises";
import { entornoConIdentidad } from "@adogtame/shared/testing";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { createApp } from "../../src/app.js";
import type { Db } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import { seed, COLORES, RAZAS } from "../../src/db/seed.js";
import { crearConsumidorDogs } from "../../src/events.js";
import { operacionesDogs } from "../../src/internal.js";
import type { Evento } from "../../src/lib/outbox.js";
import { ANA, ID_ANA, crearAlmacenFalso, jpegConExif, publicadorDe } from "../helpers.js";

// Se detiene antes de cualquier conexión si la base no es local.
const url = process.env.DATABASE_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
  throw new Error("Las pruebas de integración solo corren contra un PostgreSQL local (DATABASE_URL).");
}

const base = `dogs_it_${Date.now()}`;
const urlDe = (nombre: string) => Object.assign(new URL(url), { pathname: `/${nombre}` }).toString();
let pool: pg.Pool;
let db: Db;

/** El contenedor puede tardar unos segundos en aceptar conexiones. */
const administrar = async (consulta: string) => {
  for (let intento = 1; ; intento++) {
    const cliente = new pg.Client({ connectionString: url });
    try {
      await cliente.connect();
      await cliente.query(consulta);
      return;
    } catch (error) {
      if (intento === 30) throw error;
      await esperar(1000);
    } finally {
      await cliente.end().catch(() => undefined);
    }
  }
};

before(async () => {
  await administrar(`CREATE DATABASE ${base}`);
  pool = new pg.Pool({ connectionString: urlDe(base) });
  const conexion = drizzle(pool, { schema });
  await migrate(conexion, { migrationsFolder: "./drizzle" });
  db = conexion as unknown as Db;
  await seed(db);
});

after(async () => {
  await pool.end();
  await administrar(`DROP DATABASE ${base} WITH (FORCE)`);
});

const crearApi = () => {
  const publicados: Evento[] = [];
  const { almacen } = crearAlmacenFalso();
  const app = createApp({
    db,
    stage: "test",
    publish: async (evento) => void publicados.push(evento),
    almacenamiento: almacen,
    publicadores: async () => [publicadorDe(ID_ANA, "Ana Pérez")],
  });
  const pedir = (metodo: string, ruta: string, cuerpo?: unknown) =>
    app.request(
      ruta,
      { method: metodo, headers: { "content-type": "application/json" }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) },
      entornoConIdentidad(ANA),
    );
  const crearPerro = async () => {
    const f = new FormData();
    f.append("file", new File([jpegConExif() as BlobPart], "foto.jpg"));
    const foto = await app.request("/photos", { method: "POST", body: f }, entornoConIdentidad(ANA));
    const { clave } = (await foto.json()) as { clave: string };
    const [raza] = await db.select().from(schema.raza).where(eq(schema.raza.nombre, "Mestizo"));
    const [color] = await db.select().from(schema.color).where(eq(schema.color.nombre, "Café"));
    const res = await pedir("POST", "/", {
      nombre: "Firulais",
      idRaza: raza.idRaza,
      idColor: color.idColor,
      fechaNacimiento: "2022-03-10",
      tamano: "mediano",
      pesoKg: 12.5,
      pelaje: "corto",
      sexo: "macho",
      ubicacion: "Quito",
      vacunasAlDia: true,
      esterilizado: false,
      descripcion: "Muy cariñoso",
      caracteristicas: "",
      necesidadesEspeciales: "",
      fotos: [clave],
    });
    assert.equal(res.status, 201, await res.clone().text());
    return (await res.json()) as { idPerro: string; pesoKg: number };
  };
  return { pedir, crearPerro, publicados };
};

describe("migraciones y catálogos en PostgreSQL", () => {
  test("volver a migrar y sembrar no cambia nada", async () => {
    await migrate(drizzle(pool, { schema }), { migrationsFolder: "./drizzle" });
    await seed(db);
    assert.equal((await db.select().from(schema.raza)).length, RAZAS.length);
    assert.equal((await db.select().from(schema.color)).length, COLORES.length);
  });

  test("la base rechaza nombres repetidos sin distinguir mayúsculas y pesos fuera de rango", async () => {
    await assert.rejects(async () => await db.insert(schema.raza).values({ nombre: "MESTIZO" }));
    await assert.rejects(
      async () =>
        await db.insert(schema.perro).values({
          idPublicador: ID_ANA, idRaza: 1, idColor: 1, nombre: "X", fechaNacimiento: "2022-01-01", tamano: "mediano",
          pesoKg: 500, pelaje: "corto", sexo: "macho", ubicacion: "Quito", vacunasAlDia: true, esterilizado: true,
        }),
    );
  });
});

describe("API sobre PostgreSQL", () => {
  test("publica, lista, marca favorito y adopta", async () => {
    const { pedir, crearPerro, publicados } = crearApi();
    const perro = await crearPerro();
    assert.equal(perro.pesoKg, 12.5);

    assert.equal((await pedir("PUT", `/${perro.idPerro}/favorite`)).status, 204);
    assert.equal((await pedir("PUT", `/${perro.idPerro}/favorite`)).status, 204);
    const favoritos = (await (await pedir("GET", "/favorites")).json()) as { total: number };
    assert.equal(favoritos.total, 1);

    const operaciones = operacionesDogs(db);
    const contexto = {} as never;
    const primera = await operaciones.marcarAdoptado({ idPerro: perro.idPerro, origen: "auth" } as never, contexto);
    const segunda = await operaciones.marcarAdoptado({ idPerro: perro.idPerro, origen: "auth" } as never, contexto);
    assert.deepEqual([primera.cambio, segunda.cambio], [true, false]);
    // La siguiente petición publica lo que quedó en el outbox.
    await pedir("GET", "/");
    for (let intento = 0; intento < 20 && !publicados.length; intento++) await esperar(100);
    assert.deepEqual(publicados.map((e) => e.tipo), ["PerroAdoptado"]);
  });

  test("CuentaEliminada oculta los perros de la cuenta y es idempotente", async () => {
    const { crearPerro } = crearApi();
    const { idPerro } = await crearPerro();
    const consumidor = crearConsumidorDogs(db);
    const evento = { idEvento: crypto.randomUUID(), tipo: "CuentaEliminada", fecha: new Date().toISOString(), datos: { idUsuario: ID_ANA, fechaCambio: new Date().toISOString() } };
    const lote = { Records: [{ messageId: "1", body: JSON.stringify({ Message: JSON.stringify(evento), MessageAttributes: { tipo: { Value: evento.tipo } } }) }] };
    await consumidor(lote as never);
    await consumidor(lote as never);
    const [fila] = await db.select().from(schema.perro).where(eq(schema.perro.idPerro, idPerro));
    assert.equal(fila.publicadorEliminado, true);
    assert.equal((await db.select().from(schema.eventoProcesado)).length, 1);
  });
});

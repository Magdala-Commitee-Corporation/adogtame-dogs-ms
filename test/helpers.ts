import assert from "node:assert/strict";
import { type Identidad } from "@adogtame/shared";
import type { Publicador } from "@adogtame/shared/contracts";
import { type AlmacenamientoImagenes, esClaveTemporal, validarImagen } from "@adogtame/shared/storage";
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

/** Minimal JPEG with an EXIF segment (APP1) that must be stripped. */
export const jpegConExif = () =>
  new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x47, 0x50, // "Exif" + fake GPS
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0xd9,
  ]);

/** In-memory photo storage with the real validation; `fallarPromoverEn` makes the n-th promotion fail. */
export const crearAlmacenFalso = () => {
  const objetos = new Map<string, Uint8Array>();
  const estado = { fallarPromoverEn: 0, promociones: 0, fallarSubida: false };
  const almacen: AlmacenamientoImagenes = {
    async subirTemporal(bytes) {
      if (estado.fallarSubida) throw new Error("S3 caído");
      const img = validarImagen(bytes);
      const clave = `tmp/${crypto.randomUUID()}.${img.ext}`;
      objetos.set(clave, img.bytes);
      return { clave, mime: img.mime };
    },
    async promover(claveTemporal, prefijo) {
      estado.promociones++;
      if (estado.fallarPromoverEn && estado.promociones === estado.fallarPromoverEn) throw new Error("S3 caído");
      if (!esClaveTemporal(claveTemporal)) throw new Error("clave inválida");
      const bytes = objetos.get(claveTemporal);
      if (!bytes) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      const final = `${prefijo}/${crypto.randomUUID()}.${claveTemporal.split(".").pop()}`;
      objetos.set(final, bytes);
      objetos.delete(claveTemporal);
      return final;
    },
    async eliminar(clave) {
      objetos.delete(clave);
    },
    urlPublica: (clave) => `https://test/fotos/${clave}`,
  };
  return { almacen, objetos, estado };
};

export const publicadorDe = (idUsuario: string, nombre: string, extra: Partial<Publicador> = {}): Publicador => ({
  idUsuario,
  nombre,
  fotoPerfilUrl: null,
  tipoCuenta: "MIEMBRO",
  verificado: false,
  eliminado: false,
  ...extra,
});

export const createTestApp = async () => {
  const db = await createTestDb();
  const published: Evento[] = [];
  const { almacen, objetos, estado } = crearAlmacenFalso();
  const auth = {
    publicadores: [publicadorDe(ID_ANA, "Ana Pérez"), publicadorDe(ID_LUIS, "Luis Mora"), publicadorDe(ID_ADMIN, "Admin", { tipoCuenta: "ADMINISTRADOR" })],
    falla: false,
    llamadas: [] as { ids: string[]; conContacto: boolean }[],
  };
  const app = createApp({
    db,
    stage: "test",
    publish: async (evento) => void published.push(evento),
    almacenamiento: almacen,
    publicadores: async (ids, conContacto) => {
      auth.llamadas.push({ ids, conContacto });
      if (auth.falla) throw new Error("Auth caído");
      return auth.publicadores
        .filter((p) => ids.includes(p.idUsuario))
        .map((p) => (conContacto ? { ...p, contacto: { correo: "a@example.com", telefono: "0991234567" } } : p));
    },
  });
  /** `identidad`: lo que entregaría el autorizador. Por omisión, un administrador. `null` = visitante. */
  const call = (method: string, path: string, body?: unknown, identidad: Identidad | null = ADMIN) =>
    app.request(
      path,
      { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
      entornoConIdentidad(identidad),
    );
  const subir = (bytes: Uint8Array, identidad: Identidad | null = ANA, ruta = "/photos", nombre = "foto.jpg") => {
    const f = new FormData();
    f.append("file", new File([bytes as BlobPart], nombre));
    return app.request(ruta, { method: "POST", body: f }, entornoConIdentidad(identidad));
  };
  /** Uploads one valid photo and returns its temporary key. */
  const fotoTemporal = async (identidad: Identidad | null = ANA) => ((await (await subir(jpegConExif(), identidad)).json()) as { clave: string }).clave;
  const idCatalogo = async (tipo: "breeds" | "colors", nombre: string) =>
    ((await (await call("GET", `/catalogs/${tipo}`)).json()) as { id: number; nombre: string }[]).find((x) => x.nombre === nombre)!.id;
  /** A valid body to create a dog; `extra` overrides fields. */
  const formulario = async (extra: Record<string, unknown> = {}) => ({
    nombre: "Firulais",
    idRaza: await idCatalogo("breeds", "Mestizo"),
    idColor: await idCatalogo("colors", "Café"),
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
    fotos: [await fotoTemporal()],
    ...extra,
  });
  const crearPerro = async (extra: Record<string, unknown> = {}, identidad: Identidad | null = ANA) => {
    const res = await call("POST", "/", await formulario(extra), identidad);
    assert.equal(res.status, 201, await res.clone().text());
    return (await res.json()) as { idPerro: string; [k: string]: any };
  };
  return { app, db, call, published, subir, fotoTemporal, formulario, crearPerro, idCatalogo, objetos, almacenEstado: estado, auth };
};

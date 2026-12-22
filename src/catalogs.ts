/** Catalogs of breeds and colors (RF-30, RN-26, RN-27): application functions. */
import { conflicto, esViolacionUnica, noEncontrado, textoSchema } from "@adogtame/shared";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db/client.js";
import { color, perro, raza } from "./db/schema.js";

export interface ItemCatalogo {
  id: number;
  nombre: string;
  activo: boolean;
  enUso: boolean;
}

/** Everything that differs between the two catalogs. */
export const CATALOGOS = {
  breeds: { tabla: raza, id: raza.idRaza, nombre: raza.nombre, activo: raza.activo, uso: perro.idRaza, etiqueta: "La raza" },
  colors: { tabla: color, id: color.idColor, nombre: color.nombre, activo: color.activo, uso: perro.idColor, etiqueta: "El color" },
} as const;
export type TipoCatalogo = keyof typeof CATALOGOS;

export const crearItemSchema = z.object({ nombre: textoSchema(60) });
export const editarItemSchema = z
  .object({ nombre: textoSchema(60).optional(), activo: z.boolean().optional() })
  .refine((d) => d.nombre !== undefined || d.activo !== undefined, { message: "Indica el nombre o el estado." });

const NOMBRE_REPETIDO = "El valor ya existe";

const fila = (_tipo: TipoCatalogo, enUso: boolean) => (r: { id: number; nombre: string; activo: boolean }): ItemCatalogo => ({
  id: r.id,
  nombre: r.nombre,
  activo: r.activo,
  enUso,
});

const columnas = (c: (typeof CATALOGOS)[TipoCatalogo]) => ({ id: c.id, nombre: c.nombre, activo: c.activo });

const estaEnUso = async (db: Db, tipo: TipoCatalogo, id: number) => {
  const c = CATALOGOS[tipo];
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(perro).where(eq(c.uso, id));
  return r.n > 0;
};

/** Active values; the administrator sees all of them (RF-30). */
export const listarCatalogo = async (db: Db, tipo: TipoCatalogo, todos: boolean): Promise<ItemCatalogo[]> => {
  const c = CATALOGOS[tipo];
  const enUso = sql<boolean>`EXISTS (SELECT 1 FROM ${perro} WHERE ${c.uso} = ${c.id})`;
  const filas = await db
    .select({ ...columnas(c), enUso })
    .from(c.tabla)
    .where(todos ? undefined : eq(c.activo, true))
    .orderBy(asc(sql`lower(${c.nombre})`));
  return filas.map((f) => ({ id: f.id, nombre: f.nombre, activo: f.activo, enUso: f.enUso }));
};

const guardar = async <T>(operacion: () => Promise<T>): Promise<T> => {
  try {
    return await operacion();
  } catch (error) {
    if (esViolacionUnica(error)) throw conflicto(NOMBRE_REPETIDO);
    throw error;
  }
};

export const crearItem = async (db: Db, tipo: TipoCatalogo, datos: z.infer<typeof crearItemSchema>): Promise<ItemCatalogo> => {
  const c = CATALOGOS[tipo];
  const [r] = await guardar(() => db.insert(c.tabla).values({ nombre: datos.nombre }).returning(columnas(c)));
  return fila(tipo, false)(r);
};

export const editarItem = async (
  db: Db,
  tipo: TipoCatalogo,
  id: number,
  datos: z.infer<typeof editarItemSchema>,
): Promise<ItemCatalogo> => {
  const c = CATALOGOS[tipo];
  const cambios = { ...(datos.nombre !== undefined && { nombre: datos.nombre }), ...(datos.activo !== undefined && { activo: datos.activo }) };
  const [r] = await guardar(() => db.update(c.tabla).set(cambios).where(eq(c.id, id)).returning(columnas(c)));
  if (!r) throw noEncontrado(`${c.etiqueta} no existe.`);
  return fila(tipo, await estaEnUso(db, tipo, id))(r);
};

/** A value in use is never deleted, only deactivated (RN-27). */
export const eliminarItem = async (db: Db, tipo: TipoCatalogo, id: number): Promise<void> => {
  const c = CATALOGOS[tipo];
  const [existe] = await db.select({ id: c.id }).from(c.tabla).where(eq(c.id, id));
  if (!existe) throw noEncontrado(`${c.etiqueta} no existe.`);
  if (await estaEnUso(db, tipo, id)) throw conflicto("El valor está en uso; solo puede desactivarse");
  await db.delete(c.tabla).where(eq(c.id, id));
};

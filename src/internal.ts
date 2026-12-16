/**
 * Internal operations of Dogs (adog_MS.md §4.4), exposed by the `Internal` Lambda to the other
 * services. They never call back to the caller. Shapes come from `@adogtame/shared/contracts`.
 */
import { noEncontrado } from "@adogtame/shared";
import type { PerroCandidato, PerroTarjeta } from "@adogtame/shared/contracts";
import { type ImplementacionesInternas, crearManejadorInterno } from "@adogtame/shared/internal";
import { type SQL, and, desc, eq, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { color, fotoPerro, perro, raza } from "./db/schema.js";
import { hoyEnEcuador, restarAnios } from "./dominio.js";
import { marcarAdoptado } from "./dogs.js";

const resumenes = async (db: Db, donde: SQL | undefined, limite?: number): Promise<PerroTarjeta[]> => {
  const q = db
    .select({
      idPerro: perro.idPerro,
      nombre: perro.nombre,
      fechaNacimiento: perro.fechaNacimiento,
      tamano: perro.tamano,
      sexo: perro.sexo,
      estado: perro.estado,
      idPublicador: perro.idPublicador,
      publicadorEliminado: perro.publicadorEliminado,
      fotoPrincipal: fotoPerro.claveAlmacenamiento,
      fechaPublicacion: perro.fechaPublicacion,
    })
    .from(perro)
    .leftJoin(fotoPerro, and(eq(fotoPerro.idPerro, perro.idPerro), eq(fotoPerro.orden, 1)))
    .where(donde)
    .orderBy(desc(perro.fechaPublicacion));
  const filas = await (limite ? q.limit(limite) : q);
  return filas.map((f) => ({ ...f, fechaPublicacion: f.fechaPublicacion.toISOString() }));
};

export const operacionesDogs = (db: Db): ImplementacionesInternas<"dogs"> => ({
  /** Batch by id; deleted or unknown dogs do not appear. */
  consultarPerros: async ({ ids }) => ({
    perros: ids.length ? await resumenes(db, and(inArray(perro.idPerro, ids), eq(perro.eliminado, false))) : [],
  }),

  /** Available, visible dogs not published by the adopter, with the attributes of the affinity formula (RN-43). */
  candidatos: async ({ excluirPublicador, excluirCachorros, excluirNecesidadesEspeciales, limite }) => {
    const hoy = hoyEnEcuador();
    const donde = and(
      eq(perro.estado, "disponible"),
      eq(perro.eliminado, false),
      eq(perro.publicadorEliminado, false),
      ne(perro.idPublicador, excluirPublicador),
      excluirCachorros ? lte(perro.fechaNacimiento, restarAnios(hoy, 1)) : undefined,
      excluirNecesidadesEspeciales ? or(isNull(perro.necesidadesEspeciales), sql`btrim(${perro.necesidadesEspeciales}) = ''`) : undefined,
    );
    const filas = await db
      .select({
        idPerro: perro.idPerro,
        nombre: perro.nombre,
        fechaNacimiento: perro.fechaNacimiento,
        tamano: perro.tamano,
        pesoKg: perro.pesoKg,
        pelaje: perro.pelaje,
        sexo: perro.sexo,
        razaNombre: raza.nombre,
        colorNombre: color.nombre,
        vacunasAlDia: perro.vacunasAlDia,
        esterilizado: perro.esterilizado,
        caracteristicas: perro.caracteristicas,
        descripcion: perro.descripcion,
        necesidadesEspeciales: perro.necesidadesEspeciales,
        fechaPublicacion: perro.fechaPublicacion,
        fotoPrincipal: fotoPerro.claveAlmacenamiento,
      })
      .from(perro)
      .innerJoin(raza, eq(raza.idRaza, perro.idRaza))
      .innerJoin(color, eq(color.idColor, perro.idColor))
      .leftJoin(fotoPerro, and(eq(fotoPerro.idPerro, perro.idPerro), eq(fotoPerro.orden, 1)))
      .where(donde)
      .orderBy(desc(perro.fechaPublicacion))
      .limit(limite);
    const perros: PerroCandidato[] = filas.map((f) => ({
      ...f,
      necesidadesEspeciales: f.necesidadesEspeciales?.trim() ? f.necesidadesEspeciales : null,
      fechaPublicacion: f.fechaPublicacion.toISOString(),
    }));
    return { perros };
  },

  /** Idempotent. From Requests it does not publish `PerroAdoptado`: Requests already rejected its own pending requests. */
  marcarAdoptado: async ({ idPerro, origen }) => {
    const r = await marcarAdoptado(db, idPerro, "marcado por una operación interna", origen !== "requests");
    if (!r) throw noEncontrado("Perro no encontrado");
    return { idPerro, ...r };
  },

  /** Visible dogs (available and adopted) of a public profile. */
  listarPerrosDePublicador: async ({ idPublicador, limite }) => ({
    perros: await resumenes(db, and(eq(perro.idPublicador, idPublicador), eq(perro.eliminado, false), eq(perro.publicadorEliminado, false)), limite),
  }),
});

export const crearInternal = (db: Db) => crearManejadorInterno("dogs", operacionesDogs(db));

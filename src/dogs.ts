/**
 * Application functions of the dogs (RF-01, RF-02, RF-12, RF-19 to RF-23, RF-29, RF-32, RF-33):
 * authorize, orchestrate the transaction and shape the response. Rules live in `dominio.ts`.
 */
import { type Identidad, type Logger, noEncontrado, sinPermiso, validacion } from "@adogtame/shared";
import type { AlmacenamientoImagenes } from "@adogtame/shared/storage";
import { type SQL, and, asc, desc, eq, getTableColumns, gte, ilike, inArray, lte, sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { color, favorito, fotoPerro, perro, raza } from "./db/schema.js";
import { type FiltrosPerros, type FormularioPerro, type Pagina, hoyEnEcuador, rangoDeEdad } from "./dominio.js";
import { enqueue } from "./lib/outbox.js";
import { borrarFotos, prepararFotos } from "./photos.js";
import { type ObtenerPublicadores, type PublicadorPerro, cargarPublicadores } from "./publishers.js";

export interface Servicios {
  db: Db;
  almacenamiento?: AlmacenamientoImagenes;
  publicadores?: ObtenerPublicadores;
  log: Logger;
}

/** Who asks: `identidad` is null for a visitor. */
export interface Contexto {
  identidad: Identidad | null;
  requestId?: string;
}

const esAdmin = (c: Contexto) => c.identidad?.rol === "ADMINISTRADOR";

const columnasPerro = {
  ...getTableColumns(perro),
  razaNombre: raza.nombre,
  colorNombre: color.nombre,
};
type FilaPerro = Awaited<ReturnType<typeof consultarFilas>>[number];

const consultarFilas = (db: Db, donde: SQL | undefined, orden: SQL[], limite?: number, desplazamiento?: number) => {
  const q = db
    .select(columnasPerro)
    .from(perro)
    .innerJoin(raza, eq(raza.idRaza, perro.idRaza))
    .innerJoin(color, eq(color.idColor, perro.idColor))
    .where(donde)
    .orderBy(...orden);
  return limite === undefined ? q : q.limit(limite).offset(desplazamiento ?? 0);
};

const oculto = (f: Pick<FilaPerro, "eliminado" | "publicadorEliminado">) => f.eliminado || f.publicadorEliminado;
const visiblePara = (f: FilaPerro, c: Contexto) => !oculto(f) || esAdmin(c);
const PERRO_NO_ENCONTRADO = "Perro no encontrado";

// ---------- Response shapes ----------

export interface Resumen {
  idPerro: string;
  nombre: string;
  fechaNacimiento: string;
  tamano: FilaPerro["tamano"];
  sexo: FilaPerro["sexo"];
  estado: FilaPerro["estado"];
  fotoPrincipal: string | null;
  raza: { id: number; nombre: string };
  esFavorito: boolean;
  /** Only an administrator sees a hidden dog: true if it was deleted or its publisher was removed. */
  eliminado: boolean;
  idPublicador: string;
  fechaPublicacion: string;
  publicador: PublicadorPerro | null;
}

const resumen = (f: FilaPerro, foto: string | null, esFavorito: boolean, pub: PublicadorPerro | undefined): Resumen => ({
  idPerro: f.idPerro,
  nombre: f.nombre,
  fechaNacimiento: f.fechaNacimiento,
  tamano: f.tamano,
  sexo: f.sexo,
  estado: f.estado,
  fotoPrincipal: foto,
  raza: { id: f.idRaza, nombre: f.razaNombre },
  esFavorito,
  eliminado: oculto(f),
  idPublicador: f.idPublicador,
  fechaPublicacion: f.fechaPublicacion.toISOString(),
  publicador: pub ?? null,
});

const fotosDe = (db: Db, ids: string[]) =>
  ids.length
    ? db.select({ idPerro: fotoPerro.idPerro, clave: fotoPerro.claveAlmacenamiento, orden: fotoPerro.orden }).from(fotoPerro).where(inArray(fotoPerro.idPerro, ids)).orderBy(asc(fotoPerro.orden))
    : Promise.resolve([]);

const favoritosDe = async (db: Db, idUsuario: string | undefined, ids: string[]) => {
  if (!idUsuario || ids.length === 0) return new Set<string>();
  const filas = await db.select({ idPerro: favorito.idPerro }).from(favorito).where(and(eq(favorito.idUsuario, idUsuario), inArray(favorito.idPerro, ids)));
  return new Set(filas.map((f) => f.idPerro));
};

/** Cards for a page of rows: main photo, favorite mark and publisher in one batch each (RNF-01). */
const armarResumenes = async (s: Servicios, c: Contexto, filas: FilaPerro[]): Promise<Resumen[]> => {
  const ids = filas.map((f) => f.idPerro);
  const [fotos, favoritos, publicadores] = await Promise.all([
    fotosDe(s.db, ids),
    favoritosDe(s.db, c.identidad?.idUsuario, ids),
    cargarPublicadores(s.publicadores, filas.map((f) => f.idPublicador), false, s.log, c.requestId),
  ]);
  const principal = new Map<string, string>();
  for (const f of fotos) if (!principal.has(f.idPerro)) principal.set(f.idPerro, f.clave);
  return filas.map((f) => resumen(f, principal.get(f.idPerro) ?? null, favoritos.has(f.idPerro), publicadores.get(f.idPublicador)));
};

export interface Pagina_<T> {
  items: T[];
  total: number;
  pagina: number;
  limite: number;
}

const contar = async (db: Db, donde: SQL | undefined) => {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(perro).where(donde);
  return r.n;
};

const paginar = async (s: Servicios, c: Contexto, donde: SQL | undefined, orden: SQL[], p: Pagina): Promise<Pagina_<Resumen>> => {
  const [filas, total] = await Promise.all([consultarFilas(s.db, donde, orden, p.limite, (p.pagina - 1) * p.limite), contar(s.db, donde)]);
  return { items: await armarResumenes(s, c, filas), total, pagina: p.pagina, limite: p.limite };
};

// ---------- Listing (RF-01) ----------

const escaparLike = (t: string) => t.replace(/[\\%_]/g, (m) => `\\${m}`);

const condicionesDeFiltros = (f: FiltrosPerros, hoy: string): SQL[] => {
  const cond: (SQL | undefined)[] = [
    f.q ? ilike(perro.nombre, `%${escaparLike(f.q)}%`) : undefined,
    f.raza ? eq(perro.idRaza, f.raza) : undefined,
    f.color ? eq(perro.idColor, f.color) : undefined,
    f.tamano ? eq(perro.tamano, f.tamano) : undefined,
    f.sexo ? eq(perro.sexo, f.sexo) : undefined,
    f.pelaje ? eq(perro.pelaje, f.pelaje) : undefined,
    f.esterilizado === undefined ? undefined : eq(perro.esterilizado, f.esterilizado),
    f.publicadoDesde ? gte(perro.fechaPublicacion, new Date(`${f.publicadoDesde}T00:00:00-05:00`)) : undefined,
  ];
  if (f.edad) {
    const { desde, hasta } = rangoDeEdad(f.edad, hoy);
    cond.push(desde ? sql`${perro.fechaNacimiento} > ${desde}::date` : undefined, hasta ? lte(perro.fechaNacimiento, hasta) : undefined);
  }
  return cond.filter((x): x is SQL => x !== undefined);
};

/** Public listing: available, not deleted, publisher not removed. An administrator may include everything. */
export const listarPerros = async (s: Servicios, c: Contexto, filtros: FiltrosPerros, p: Pagina) => {
  const todo = esAdmin(c) && filtros.incluirEliminados === true;
  const base = todo ? [] : [eq(perro.estado, "disponible"), eq(perro.eliminado, false), eq(perro.publicadorEliminado, false)];
  const donde = and(...base, ...condicionesDeFiltros(filtros, hoyEnEcuador()));
  return paginar(s, c, donde, [desc(perro.fechaPublicacion), asc(perro.idPerro)], p);
};

/** "My dogs": available and adopted, newest first (RF-32). */
export const listarMisPerros = async (s: Servicios, c: Contexto, idUsuario: string, p: Pagina) =>
  paginar(s, c, and(eq(perro.idPublicador, idUsuario), eq(perro.eliminado, false)), [desc(perro.fechaPublicacion), asc(perro.idPerro)], p);

/** Favorites, last added first; adopted ones included, hidden ones excluded (RF-33, RN-16, RN-18). */
export const listarFavoritos = async (s: Servicios, c: Contexto, idUsuario: string, p: Pagina): Promise<Pagina_<Resumen>> => {
  const donde = and(eq(favorito.idUsuario, idUsuario), eq(perro.eliminado, false), eq(perro.publicadorEliminado, false));
  const [filas, [total]] = await Promise.all([
    s.db
      .select({ ...columnasPerro, fechaAgregado: favorito.fechaAgregado })
      .from(favorito)
      .innerJoin(perro, eq(perro.idPerro, favorito.idPerro))
      .innerJoin(raza, eq(raza.idRaza, perro.idRaza))
      .innerJoin(color, eq(color.idColor, perro.idColor))
      .where(donde)
      .orderBy(desc(favorito.fechaAgregado), asc(perro.idPerro))
      .limit(p.limite)
      .offset((p.pagina - 1) * p.limite),
    s.db.select({ n: sql<number>`count(*)::int` }).from(favorito).innerJoin(perro, eq(perro.idPerro, favorito.idPerro)).where(donde),
  ]);
  return { items: await armarResumenes(s, c, filas), total: total.n, pagina: p.pagina, limite: p.limite };
};

// ---------- Detail (RF-02, RF-29) ----------

const buscarFila = async (db: Db, idPerro: string) => {
  const [f] = await consultarFilas(db, eq(perro.idPerro, idPerro), []);
  return f;
};

/** Row or 404; a hidden dog answers the same as a missing one (RNF-07) except for an administrator. */
const exigirVisible = async (db: Db, idPerro: string, c: Contexto) => {
  const f = idValido(idPerro) ? await buscarFila(db, idPerro) : undefined;
  if (!f || !visiblePara(f, c)) throw noEncontrado(PERRO_NO_ENCONTRADO);
  return f;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idValido = (id: string) => UUID.test(id);

export interface Detalle extends Resumen {
  pesoKg: number;
  pelaje: FilaPerro["pelaje"];
  ubicacion: string;
  vacunasAlDia: boolean;
  esterilizado: boolean;
  descripcion: string | null;
  caracteristicas: string | null;
  necesidadesEspeciales: string | null;
  color: { id: number; nombre: string };
  fotos: { clave: string; orden: number }[];
}

const detalleDe = async (s: Servicios, c: Contexto, f: FilaPerro): Promise<Detalle> => {
  const [fotos, favoritos, publicadores] = await Promise.all([
    fotosDe(s.db, [f.idPerro]),
    favoritosDe(s.db, c.identidad?.idUsuario, [f.idPerro]),
    // Phone and email only for a logged-in user (RN-15).
    cargarPublicadores(s.publicadores, [f.idPublicador], c.identidad !== null, s.log, c.requestId),
  ]);
  return {
    ...resumen(f, fotos[0]?.clave ?? null, favoritos.has(f.idPerro), publicadores.get(f.idPublicador)),
    pesoKg: f.pesoKg,
    pelaje: f.pelaje,
    ubicacion: f.ubicacion,
    vacunasAlDia: f.vacunasAlDia,
    esterilizado: f.esterilizado,
    descripcion: f.descripcion,
    caracteristicas: f.caracteristicas,
    necesidadesEspeciales: f.necesidadesEspeciales,
    color: { id: f.idColor, nombre: f.colorNombre },
    fotos: fotos.map(({ clave, orden }) => ({ clave, orden })),
  };
};

export const obtenerPerro = async (s: Servicios, c: Contexto, idPerro: string): Promise<Detalle> =>
  detalleDe(s, c, await exigirVisible(s.db, idPerro, c));

// ---------- Create and edit (RF-19, RF-20) ----------

const MENSAJE_CATALOGO = "Selecciona una raza y un color válidos.";

/** Only active catalog values are offered; a dog keeps the inactive one it already uses (RN-26). */
const validarCatalogos = async (db: Db, d: Pick<FormularioPerro, "idRaza" | "idColor">, actual?: Pick<FilaPerro, "idRaza" | "idColor">) => {
  const [razas, colores] = await Promise.all([
    db.select({ activo: raza.activo }).from(raza).where(eq(raza.idRaza, d.idRaza)),
    db.select({ activo: color.activo }).from(color).where(eq(color.idColor, d.idColor)),
  ]);
  const detalles = [
    ...(!razas[0] || (!razas[0].activo && actual?.idRaza !== d.idRaza) ? [{ campo: "idRaza", mensaje: MENSAJE_CATALOGO }] : []),
    ...(!colores[0] || (!colores[0].activo && actual?.idColor !== d.idColor) ? [{ campo: "idColor", mensaje: MENSAJE_CATALOGO }] : []),
  ];
  if (detalles.length) throw validacion(MENSAJE_CATALOGO, detalles);
};

const valoresPerro = (d: FormularioPerro) => ({
  nombre: d.nombre,
  idRaza: d.idRaza,
  idColor: d.idColor,
  fechaNacimiento: d.fechaNacimiento,
  tamano: d.tamano,
  pesoKg: d.pesoKg,
  pelaje: d.pelaje,
  sexo: d.sexo,
  ubicacion: d.ubicacion,
  vacunasAlDia: d.vacunasAlDia,
  esterilizado: d.esterilizado,
  descripcion: d.descripcion,
  caracteristicas: d.caracteristicas,
  necesidadesEspeciales: d.necesidadesEspeciales,
});

const filasFoto = (idPerro: string, claves: string[]) =>
  claves.map((claveAlmacenamiento, i) => ({ idPerro, claveAlmacenamiento, orden: i + 1 }));

/** Publishes the dog as available. The photos are moved from `tmp/` first; if anything fails nothing remains (RNF-11). */
export const crearPerro = async (s: Servicios, c: Contexto, datos: FormularioPerro): Promise<Detalle> => {
  const idPublicador = c.identidad!.idUsuario;
  await validarCatalogos(s.db, datos);
  const idPerro = crypto.randomUUID();
  const { finales, creadas } = await prepararFotos(s.almacenamiento, datos.fotos, [], idPerro, s.log);
  try {
    await s.db.transaction(async (tx) => {
      await tx.insert(perro).values({ idPerro, idPublicador, ...valoresPerro(datos) });
      await tx.insert(fotoPerro).values(filasFoto(idPerro, finales));
    });
  } catch (error) {
    await borrarFotos(s.almacenamiento!, creadas, s.log);
    throw error;
  }
  return detalleDe(s, c, (await buscarFila(s.db, idPerro))!);
};

/** Only the publisher edits (RN-22): not even an administrator. */
export const editarPerro = async (s: Servicios, c: Contexto, idPerro: string, datos: FormularioPerro): Promise<Detalle> => {
  const actual = await exigirVisible(s.db, idPerro, c);
  if (actual.eliminado) throw noEncontrado(PERRO_NO_ENCONTRADO);
  if (actual.idPublicador !== c.identidad?.idUsuario) throw sinPermiso("No tienes permiso para editar este perro");
  await validarCatalogos(s.db, datos, actual);
  const previas = (await fotosDe(s.db, [idPerro])).map((f) => f.clave);
  const { finales, creadas } = await prepararFotos(s.almacenamiento, datos.fotos, previas, idPerro, s.log);
  try {
    await s.db.transaction(async (tx) => {
      await tx.update(perro).set(valoresPerro(datos)).where(eq(perro.idPerro, idPerro));
      await tx.delete(fotoPerro).where(eq(fotoPerro.idPerro, idPerro));
      await tx.insert(fotoPerro).values(filasFoto(idPerro, finales));
    });
  } catch (error) {
    if (creadas.length) await borrarFotos(s.almacenamiento!, creadas, s.log);
    throw error;
  }
  // Photos the publisher removed from the dog are not needed any more.
  const quitadas = previas.filter((k) => !finales.includes(k));
  if (quitadas.length && s.almacenamiento) await borrarFotos(s.almacenamiento, quitadas, s.log);
  return detalleDe(s, c, (await buscarFila(s.db, idPerro))!);
};

/** Checks that the caller may upload a photo for this dog (the publisher). */
export const exigirPublicador = async (s: Servicios, c: Contexto, idPerro: string) => {
  const f = await exigirVisible(s.db, idPerro, c);
  if (f.eliminado) throw noEncontrado(PERRO_NO_ENCONTRADO);
  if (f.idPublicador !== c.identidad?.idUsuario) throw sinPermiso("No tienes permiso para editar este perro");
};

// ---------- Delete and status (RF-21, RF-23, RF-29) ----------

/** Logical, irreversible delete by the publisher or an administrator; publishes `PerroEliminado` (flow F5). */
export const eliminarPerro = async (s: Servicios, c: Contexto, idPerro: string): Promise<void> => {
  const f = await exigirVisible(s.db, idPerro, c);
  if (f.eliminado) throw noEncontrado(PERRO_NO_ENCONTRADO);
  const propio = f.idPublicador === c.identidad?.idUsuario;
  if (!propio && !esAdmin(c)) throw sinPermiso("No tienes permiso para eliminar este perro");
  await s.db.transaction(async (tx) => {
    const cambiados = await tx
      .update(perro)
      .set({ eliminado: true, fechaEliminacion: new Date() })
      .where(and(eq(perro.idPerro, idPerro), eq(perro.eliminado, false)))
      .returning({ id: perro.idPerro });
    if (cambiados.length) await enqueue(tx, "PerroEliminado", { idPerro, motivo: propio ? "eliminado por el publicador" : "eliminado por un administrador" });
  });
};

/**
 * Marks a dog adopted. Idempotent: returns whether it changed. Publishes `PerroAdoptado` in the same
 * transaction unless the order comes from Requests, which already rejected its own pending requests.
 */
export const marcarAdoptado = async (db: Db, idPerro: string, motivo: string, publicar = true): Promise<{ estado: "adoptado"; cambio: boolean } | null> => {
  const [f] = await db.select({ estado: perro.estado, eliminado: perro.eliminado }).from(perro).where(eq(perro.idPerro, idPerro));
  if (!f || f.eliminado) return null;
  const cambio = await db.transaction(async (tx) => {
    const filas = await tx
      .update(perro)
      .set({ estado: "adoptado" })
      .where(and(eq(perro.idPerro, idPerro), eq(perro.estado, "disponible"), eq(perro.eliminado, false)))
      .returning({ id: perro.idPerro });
    if (filas.length && publicar) await enqueue(tx, "PerroAdoptado", { idPerro, motivo });
    return filas.length > 0;
  });
  return { estado: "adoptado", cambio };
};

/** Only the publisher changes the state (RN-22). Going back to available keeps the publication date (RN-24). */
export const cambiarEstado = async (s: Servicios, c: Contexto, idPerro: string, estado: "disponible" | "adoptado") => {
  const f = await exigirVisible(s.db, idPerro, c);
  if (f.eliminado) throw noEncontrado(PERRO_NO_ENCONTRADO);
  if (f.idPublicador !== c.identidad?.idUsuario) throw sinPermiso("No tienes permiso para modificar este perro");
  if (estado === "adoptado") await marcarAdoptado(s.db, idPerro, "marcado por el publicador");
  else await s.db.update(perro).set({ estado: "disponible" }).where(and(eq(perro.idPerro, idPerro), eq(perro.eliminado, false)));
  return { idPerro, estado };
};

// ---------- Favorites (RF-12) ----------

export const marcarFavorito = async (s: Servicios, c: Contexto, idPerro: string) => {
  const f = await exigirVisible(s.db, idPerro, { ...c, identidad: c.identidad && { ...c.identidad, rol: "MIEMBRO" } });
  await s.db.insert(favorito).values({ idUsuario: c.identidad!.idUsuario, idPerro: f.idPerro }).onConflictDoNothing();
};

export const quitarFavorito = async (s: Servicios, c: Contexto, idPerro: string) => {
  if (!idValido(idPerro)) return;
  await s.db.delete(favorito).where(and(eq(favorito.idUsuario, c.identidad!.idUsuario), eq(favorito.idPerro, idPerro)));
};



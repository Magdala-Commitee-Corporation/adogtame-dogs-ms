/**
 * Consumer of the events Dogs subscribes to (adog_MS.md §4.5, §7):
 * `AdopcionAceptada` marks the dog adopted; `CuentaEliminada` / `CuentaRestaurada` hide or show
 * the dogs of that account. Events are idempotent and out-of-order ones are ignored per account.
 */
import { type Logger, crearLogger } from "@adogtame/shared";
import { crearConsumidorEventos, type Idempotencia, type Manejadores, type OrdenPorFecha } from "@adogtame/shared/events";
import { eq } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { cuentaCambio, eventoProcesado, perro } from "./db/schema.js";
import { marcarAdoptado } from "./dogs.js";

export const idempotenciaPg = (db: Db): Idempotencia => ({
  yaProcesado: async (idEvento) => (await db.select({ id: eventoProcesado.idEvento }).from(eventoProcesado).where(eq(eventoProcesado.idEvento, idEvento))).length > 0,
  marcarProcesado: async (idEvento) => void (await db.insert(eventoProcesado).values({ idEvento }).onConflictDoNothing()),
});

/** Last change applied per account (`idUsuario`). */
export const ordenPg = (db: Db): OrdenPorFecha => ({
  ultimaFecha: async (clave) => (await db.select({ f: cuentaCambio.fechaCambio }).from(cuentaCambio).where(eq(cuentaCambio.idUsuario, clave)))[0]?.f.toISOString(),
  guardarFecha: async (clave, fecha) =>
    void (await db
      .insert(cuentaCambio)
      .values({ idUsuario: clave, fechaCambio: new Date(fecha) })
      .onConflictDoUpdate({ target: cuentaCambio.idUsuario, set: { fechaCambio: new Date(fecha) } })),
});

const ocultarPerrosDe = (db: Db, idUsuario: string, eliminado: boolean) =>
  db.update(perro).set({ publicadorEliminado: eliminado }).where(eq(perro.idPublicador, idUsuario));

export const manejadoresDogs = (db: Db, log: Logger): Manejadores => ({
  AdopcionAceptada: async ({ datos }) => {
    const r = await marcarAdoptado(db, datos.idPerro, "adopción aceptada");
    if (!r) log.warn("AdopcionAceptada de un perro que no existe o fue eliminado; se ignora", { idPerro: datos.idPerro });
  },
  CuentaEliminada: { entidad: (e) => e.datos.idUsuario, aplicar: async (e) => void (await ocultarPerrosDe(db, e.datos.idUsuario, true)) },
  CuentaRestaurada: { entidad: (e) => e.datos.idUsuario, aplicar: async (e) => void (await ocultarPerrosDe(db, e.datos.idUsuario, false)) },
});

export const crearConsumidorDogs = (db: Db, logger: Logger = crearLogger("dogs")) =>
  crearConsumidorEventos({ servicio: "dogs", idempotencia: idempotenciaPg(db), orden: ordenPg(db), manejadores: manejadoresDogs(db, logger), logger });

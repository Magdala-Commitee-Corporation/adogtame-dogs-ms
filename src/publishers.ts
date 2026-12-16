/** Publisher data comes from Auth, in batch; if Auth fails the dogs are still returned (adog_MS.md §4.5). */
import type { Logger } from "@adogtame/shared";
import type { Publicador } from "@adogtame/shared/contracts";
import { type ClienteInterno, crearClienteInterno } from "@adogtame/shared/internal";

export type ObtenerPublicadores = (ids: string[], conContacto: boolean, requestId?: string) => Promise<Publicador[]>;

/** The real implementation: the `obtenerPublicadores` internal operation of Auth. */
export const publicadoresDeAuth = (auth: ClienteInterno<"auth"> = crearClienteInterno("auth", { llamante: "dogs" })): ObtenerPublicadores => {
  return async (ids, conContacto, requestId) => (await auth.llamar("obtenerPublicadores", { ids, conContacto }, { requestId })).publicadores;
};

/** What the web shows of a publisher (`PublicadorPerro`), plus the verification badge. */
export interface PublicadorPerro {
  idUsuario: string;
  nombre: string;
  rol: Publicador["tipoCuenta"];
  fotoUrl: string | null;
  verificado: boolean;
  eliminado: boolean;
  telefono?: string;
  correo?: string;
}

export const publicadorPerro = (p: Publicador): PublicadorPerro => ({
  idUsuario: p.idUsuario,
  nombre: p.nombre,
  rol: p.tipoCuenta,
  fotoUrl: p.fotoPerfilUrl,
  verificado: p.verificado,
  eliminado: p.eliminado,
  ...(p.contacto ? { telefono: p.contacto.telefono, correo: p.contacto.correo } : {}),
});

/**
 * Publishers by id. Never throws: with no Auth (or an Auth failure) the map is empty and the callers
 * answer `publicador: null`. Contact data only when `conContacto` (a logged-in user, RN-15).
 */
export const cargarPublicadores = async (
  obtener: ObtenerPublicadores | undefined,
  ids: string[],
  conContacto: boolean,
  log: Logger,
  requestId?: string,
): Promise<Map<string, PublicadorPerro>> => {
  const unicos = [...new Set(ids)];
  if (!obtener || unicos.length === 0) return new Map();
  try {
    const lista = await obtener(unicos, conContacto, requestId);
    return new Map(lista.map((p) => [p.idUsuario, publicadorPerro(p)]));
  } catch (error) {
    log.warn("no se pudieron obtener los publicadores; se responde sin ellos", { error: String(error), requestId });
    return new Map();
  }
};

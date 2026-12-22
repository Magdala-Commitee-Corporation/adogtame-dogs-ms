/** Photo lifecycle (RF-19, RF-20, RNF-11, RNF-13): `tmp/` upload, promotion to the final key, cleanup. */
import { dependenciaNoDisponible, validacion } from "@adogtame/shared";
import { type AlmacenamientoImagenes, esClaveTemporal } from "@adogtame/shared/storage";
import type { Logger } from "@adogtame/shared";

const FOTO_INVALIDA = "Una de las fotos no es válida; súbela de nuevo.";

/** Deletes objects without failing: a leftover is harmless, hiding the original error is not. */
export const borrarFotos = async (almacen: AlmacenamientoImagenes, claves: string[], log?: Logger) => {
  await Promise.all(
    claves.map((clave) =>
      almacen.eliminar(clave).catch((error) => log?.warn("no se pudo borrar una foto", { clave, error: String(error) })),
    ),
  );
};

const traducir = (error: unknown) => {
  if ((error as { name?: string }).name === "NoSuchKey") return validacion(FOTO_INVALIDA, [{ campo: "fotos", mensaje: FOTO_INVALIDA }]);
  if (error instanceof Error && error.name === "ApiError") return error;
  return dependenciaNoDisponible(503, "No se pudieron guardar las fotos. Inténtalo de nuevo.");
};

export interface FotosPreparadas {
  /** Final keys in order (the first is the main photo). */
  finales: string[];
  /** Objects created by this call: delete them if the database write fails. */
  creadas: string[];
}

/**
 * Turns the keys sent by the client into final keys. A `tmp/` key is moved to `perros/<id>/`; a key the
 * dog already has is kept; anything else is rejected. If one move fails the ones already done are deleted,
 * so nothing incomplete remains (RNF-11).
 */
export const prepararFotos = async (
  almacen: AlmacenamientoImagenes | undefined,
  claves: string[],
  existentes: readonly string[],
  idPerro: string,
  log?: Logger,
): Promise<FotosPreparadas> => {
  const sonValidas = claves.every((k) => existentes.includes(k) || esClaveTemporal(k));
  if (!sonValidas) throw validacion(FOTO_INVALIDA, [{ campo: "fotos", mensaje: FOTO_INVALIDA }]);
  const nuevas = claves.some((k) => !existentes.includes(k));
  if (nuevas && !almacen) throw dependenciaNoDisponible();
  const creadas: string[] = [];
  const finales: string[] = [];
  try {
    for (const clave of claves) {
      if (existentes.includes(clave)) {
        finales.push(clave);
        continue;
      }
      const final = await almacen!.promover(clave, `perros/${idPerro}`);
      creadas.push(final);
      finales.push(final);
    }
  } catch (error) {
    await borrarFotos(almacen!, creadas, log);
    throw traducir(error);
  }
  return { finales, creadas };
};

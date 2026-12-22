/** Pure rules of the dog domain: validation schemas and age calculation. No I/O. */
import { sanitizarTexto, textoSeguroSchema } from "@adogtame/shared";
import { z } from "zod";
import { PELAJES, SEXOS, TAMANOS } from "./db/schema.js";

export const MAX_FOTOS = 5;
export const PESO_MIN = 0.5;
export const PESO_MAX = 90;
export const EDAD_MAXIMA_ANIOS = 20;

/** Today's date (`YYYY-MM-DD`) in Ecuador, where the users are (UTC-5, no daylight saving). */
export const hoyEnEcuador = (ahora = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guayaquil", year: "numeric", month: "2-digit", day: "2-digit" }).format(ahora);

/** `fecha` shifted by whole years (`YYYY-MM-DD`). */
export const restarAnios = (fecha: string, anios: number) => {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - anios);
  return d.toISOString().slice(0, 10);
};

/** Date of birth: real date, not in the future and not older than 20 years (RN-21, adog_MER.md). */
export const fechaNacimientoValida = (fecha: string, hoy: string) => fecha <= hoy && fecha >= restarAnios(hoy, EDAD_MAXIMA_ANIOS);

export const CATEGORIAS_EDAD = ["cachorro", "joven", "adulto", "senior"] as const;
export type CategoriaEdad = (typeof CATEGORIAS_EDAD)[number];

/**
 * Birth-date interval of an age category: cachorro < 1 year, joven 1 to 3, adulto 3 to 8, senior over 8.
 * `desde` is exclusive, `hasta` inclusive (`undefined` = no limit).
 */
export const rangoDeEdad = (categoria: CategoriaEdad, hoy: string): { desde?: string; hasta?: string } => {
  const h = (anios: number) => restarAnios(hoy, anios);
  switch (categoria) {
    case "cachorro":
      return { desde: h(1) };
    case "joven":
      return { desde: h(3), hasta: h(1) };
    case "adulto":
      return { desde: h(8), hasta: h(3) };
    case "senior":
      return { hasta: h(8) };
  }
};

/** Age category from the date of birth (the inverse of `rangoDeEdad`). */
export const categoriaDeEdad = (fechaNacimiento: string, hoy: string): CategoriaEdad =>
  fechaNacimiento > restarAnios(hoy, 1) ? "cachorro" : fechaNacimiento > restarAnios(hoy, 3) ? "joven" : fechaNacimiento > restarAnios(hoy, 8) ? "adulto" : "senior";

const MENSAJE_FECHA = `La fecha de nacimiento no puede ser futura ni de hace más de ${EDAD_MAXIMA_ANIOS} años.`;

const textoLargo = z
  .string()
  .max(1000, "El texto no puede superar los 1000 caracteres.")
  .nullish()
  .transform((v) => sanitizarTexto(v ?? "") || null);

/** Body of `POST /` and `PUT /{id}` (the web's `FormularioPerro`). */
export const formularioPerroSchema = z.object({
  nombre: textoSeguroSchema(100).pipe(z.string()),
  idRaza: z.coerce.number("Selecciona una raza y un color válidos.").int("Selecciona una raza y un color válidos."),
  idColor: z.coerce.number("Selecciona una raza y un color válidos.").int("Selecciona una raza y un color válidos."),
  fechaNacimiento: z.iso.date("Ingresa una fecha de nacimiento válida.").pipe(z.string().refine((f) => fechaNacimientoValida(f, hoyEnEcuador()), MENSAJE_FECHA)),
  tamano: z.enum(TAMANOS, "Selecciona el tamaño."),
  pesoKg: z.coerce
    .number("Ingresa el peso en kilogramos.")
    .min(PESO_MIN, "El peso debe estar entre 0,5 y 90 kg.")
    .max(PESO_MAX, "El peso debe estar entre 0,5 y 90 kg.")
    .transform((v) => Math.round(v * 100) / 100),
  pelaje: z.enum(PELAJES, "Selecciona el pelaje."),
  sexo: z.enum(SEXOS, "Selecciona el género."),
  ubicacion: textoSeguroSchema(255).pipe(z.string()),
  vacunasAlDia: z.boolean("Indica si tiene las vacunas al día."),
  esterilizado: z.boolean("Indica si está esterilizado."),
  descripcion: textoLargo,
  caracteristicas: textoLargo,
  necesidadesEspeciales: textoLargo,
  fotos: z
    .array(z.string().min(1).max(255), "Sube de 1 a 5 fotos.")
    .min(1, "Sube de 1 a 5 fotos.")
    .max(MAX_FOTOS, "Sube de 1 a 5 fotos.")
    .refine((l) => new Set(l).size === l.length, "No repitas la misma foto."),
});
export type FormularioPerro = z.infer<typeof formularioPerroSchema>;

export const estadoSchema = z.object({ estado: z.enum(["disponible", "adoptado"], "El estado debe ser disponible o adoptado.") });

const opcional = <T extends z.ZodType>(esquema: T) =>
  z.preprocess((v) => (v === "" || v === null ? undefined : v), esquema.optional());

/** Query string of `GET /`: the web sends every filter, empty when unused. */
export const filtrosSchema = z.object({
  q: opcional(z.string().trim().max(100)),
  raza: opcional(z.coerce.number().int().min(1)),
  color: opcional(z.coerce.number().int().min(1)),
  edad: opcional(z.enum(CATEGORIAS_EDAD)),
  tamano: opcional(z.enum(TAMANOS)),
  sexo: opcional(z.enum(SEXOS)),
  pelaje: opcional(z.enum(PELAJES)),
  esterilizado: opcional(z.enum(["true", "false"]).transform((v) => v === "true")),
  publicadoDesde: opcional(z.iso.date()),
  incluirEliminados: opcional(z.enum(["true", "false"]).transform((v) => v === "true")),
});
export type FiltrosPerros = z.infer<typeof filtrosSchema>;

export const paginaSchema = z.object({
  pagina: opcional(z.coerce.number().int().min(1)).transform((v) => v ?? 1),
  limite: opcional(z.coerce.number().int().min(1).max(100)).transform((v) => v ?? 100),
});
export type Pagina = z.infer<typeof paginaSchema>;

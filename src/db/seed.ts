import type { Db } from "./client.js";
import { color, raza } from "./schema.js";

/** Breeds common in Ecuador, "Mestizo" first (the usual rescue dog). */
export const RAZAS = [
  "Mestizo",
  "Criollo",
  "Labrador Retriever",
  "Golden Retriever",
  "Pastor Alemán",
  "Chihuahua",
  "Poodle",
  "Schnauzer",
  "Bulldog Francés",
  "Bulldog Inglés",
  "Husky Siberiano",
  "Pitbull",
  "Rottweiler",
  "Beagle",
  "Boxer",
  "Shih Tzu",
  "Pug",
  "Cocker Spaniel",
  "Yorkshire Terrier",
  "Dálmata",
  "Salchicha",
  "Border Collie",
  "Pomerania",
  "Maltés",
  "Doberman",
  "Samoyedo",
  "Pequinés",
  "Mastín",
  "Pastor Belga",
  "Jack Russell Terrier",
];

export const COLORES = [
  "Negro",
  "Blanco",
  "Café",
  "Dorado",
  "Crema",
  "Gris",
  "Canela",
  "Atigrado",
  "Manchado",
  "Tricolor",
  "Negro y fuego",
  "Blanco y negro",
  "Café y blanco",
];

/** Loads the catalogs. Idempotent: a name that already exists (any case) is left as is. */
export const seed = async (db: Db) => {
  await db.insert(raza).values(RAZAS.map((nombre) => ({ nombre }))).onConflictDoNothing();
  await db.insert(color).values(COLORES.map((nombre) => ({ nombre }))).onConflictDoNothing();
};

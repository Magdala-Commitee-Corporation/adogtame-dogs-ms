/**
 * Relational schema of the `dogs` database (adog_MER.md §4, adog_MS.md §4.2).
 * Foreign keys only point to tables of this same database: `id_publicador` and
 * `favorito.id_usuario` are logical references to Auth.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const TAMANOS = ["pequeno", "mediano", "grande"] as const;
export const PELAJES = ["corto", "mediano", "largo"] as const;
export const SEXOS = ["macho", "hembra"] as const;
export const ESTADOS = ["disponible", "adoptado"] as const;

// Not PostgreSQL ENUM types: the Aurora Data API sends text parameters, which an ENUM column refuses.
// A varchar with a CHECK keeps the same guarantee.
const lista = (valores: readonly string[]) => sql.raw(valores.map((v) => `'${v}'`).join(", "));

/**
 * NUMERIC(5,2) read and written as a JS number. The Data API sends numeric parameters as text, which
 * PostgreSQL refuses for a numeric column, so the value is cast explicitly.
 */
const decimal = customType<{ data: number; driverData: string; config: { precision: number; scale: number } }>({
  dataType: (config) => `numeric(${config?.precision ?? 5}, ${config?.scale ?? 2})`,
  toDriver: (valor) => sql`${valor}::numeric` as unknown as string,
  fromDriver: (valor) => Number(valor),
});

export const raza = pgTable(
  "raza",
  {
    idRaza: smallint("id_raza").primaryKey().generatedAlwaysAsIdentity(),
    nombre: varchar("nombre", { length: 60 }).notNull(),
    activo: boolean("activo").notNull().default(true),
  },
  // No repeated names, ignoring case (RN-27).
  (t) => [uniqueIndex("raza_nombre_uk").on(sql`lower(${t.nombre})`)],
);

export const color = pgTable(
  "color",
  {
    idColor: smallint("id_color").primaryKey().generatedAlwaysAsIdentity(),
    nombre: varchar("nombre", { length: 40 }).notNull(),
    activo: boolean("activo").notNull().default(true),
  },
  (t) => [uniqueIndex("color_nombre_uk").on(sql`lower(${t.nombre})`)],
);

export const perro = pgTable(
  "perro",
  {
    idPerro: uuid("id_perro").primaryKey().defaultRandom(),
    /** Logical reference to Auth (no foreign key). */
    idPublicador: uuid("id_publicador").notNull(),
    idRaza: smallint("id_raza")
      .notNull()
      .references(() => raza.idRaza),
    idColor: smallint("id_color")
      .notNull()
      .references(() => color.idColor),
    nombre: varchar("nombre", { length: 100 }).notNull(),
    fechaNacimiento: date("fecha_nacimiento", { mode: "string" }).notNull(),
    tamano: varchar("tamano", { length: 10, enum: TAMANOS }).notNull(),
    pesoKg: decimal("peso_kg", { precision: 5, scale: 2 }).notNull(),
    pelaje: varchar("pelaje", { length: 10, enum: PELAJES }).notNull(),
    sexo: varchar("sexo", { length: 10, enum: SEXOS }).notNull(),
    ubicacion: varchar("ubicacion", { length: 255 }).notNull(),
    vacunasAlDia: boolean("vacunas_al_dia").notNull(),
    esterilizado: boolean("esterilizado").notNull(),
    estado: varchar("estado", { length: 10, enum: ESTADOS }).notNull().default("disponible"),
    descripcion: text("descripcion"),
    caracteristicas: text("caracteristicas"),
    necesidadesEspeciales: text("necesidades_especiales"),
    fechaPublicacion: timestamp("fecha_publicacion", { withTimezone: true }).notNull().defaultNow(),
    eliminado: boolean("eliminado").notNull().default(false),
    fechaEliminacion: timestamp("fecha_eliminacion", { withTimezone: true }),
    /** Copy of the publisher's deletion, kept by the account events (adog_MER.md §3). */
    publicadorEliminado: boolean("publicador_eliminado").notNull().default(false),
  },
  (t) => [
    // "Not future, not older than 20 years" depends on today's date, so the service validates it
    // (a CHECK on current_date would fail later updates of an old dog); the database only keeps sane dates.
    check("perro_fecha_nacimiento_ck", sql`${t.fechaNacimiento} >= DATE '1900-01-01'`),
    check("perro_tamano_ck", sql`${t.tamano} IN (${lista(TAMANOS)})`),
    check("perro_pelaje_ck", sql`${t.pelaje} IN (${lista(PELAJES)})`),
    check("perro_sexo_ck", sql`${t.sexo} IN (${lista(SEXOS)})`),
    check("perro_estado_ck", sql`${t.estado} IN (${lista(ESTADOS)})`),
    check("perro_peso_ck", sql`${t.pesoKg} BETWEEN 0.5 AND 90`),
    check("perro_descripcion_ck", sql`char_length(${t.descripcion}) <= 1000`),
    check("perro_caracteristicas_ck", sql`char_length(${t.caracteristicas}) <= 1000`),
    check("perro_necesidades_ck", sql`char_length(${t.necesidadesEspeciales}) <= 1000`),
    // Listing filters (adog_MS.md §4.2).
    index("perro_visibles_idx")
      .on(t.estado, t.fechaPublicacion.desc())
      .where(sql`${t.eliminado} = false AND ${t.publicadorEliminado} = false`),
    index("perro_publicador_idx").on(t.idPublicador, t.fechaPublicacion.desc()),
    index("perro_raza_idx").on(t.idRaza),
    index("perro_color_idx").on(t.idColor),
    index("perro_tamano_idx").on(t.tamano),
    index("perro_sexo_idx").on(t.sexo),
    index("perro_pelaje_idx").on(t.pelaje),
    index("perro_nombre_idx").on(sql`lower(${t.nombre})`),
  ],
);

export const fotoPerro = pgTable(
  "foto_perro",
  {
    idFoto: uuid("id_foto").primaryKey().defaultRandom(),
    idPerro: uuid("id_perro")
      .notNull()
      .references(() => perro.idPerro),
    claveAlmacenamiento: varchar("clave_almacenamiento", { length: 255 }).notNull(),
    orden: smallint("orden").notNull(),
  },
  (t) => [
    check("foto_perro_orden_ck", sql`${t.orden} BETWEEN 1 AND 5`),
    uniqueIndex("foto_perro_orden_uk").on(t.idPerro, t.orden),
  ],
);

export const favorito = pgTable(
  "favorito",
  {
    /** Logical reference to Auth (no foreign key). */
    idUsuario: uuid("id_usuario").notNull(),
    idPerro: uuid("id_perro")
      .notNull()
      .references(() => perro.idPerro),
    /** Favorites are listed from the most recently added (RN-18). */
    fechaAgregado: timestamp("fecha_agregado", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.idUsuario, t.idPerro] }), index("favorito_usuario_idx").on(t.idUsuario, t.fechaAgregado.desc())],
);

/** Events from the queue already applied (idempotency, adog_MS.md §2.4). */
export const eventoProcesado = pgTable("evento_procesado", {
  idEvento: uuid("id_evento").primaryKey(),
  fechaProceso: timestamp("fecha_proceso", { withTimezone: true }).notNull().defaultNow(),
});

/** Date of the last account change applied per user, to ignore out-of-order events. */
export const cuentaCambio = pgTable("cuenta_cambio", {
  idUsuario: uuid("id_usuario").primaryKey(),
  fechaCambio: timestamp("fecha_cambio", { withTimezone: true }).notNull(),
});

export const outbox = pgTable(
  "outbox",
  {
    idEvento: uuid("id_evento").primaryKey().defaultRandom(),
    tipo: varchar("tipo", { length: 50 }).notNull(),
    datos: jsonb("datos").notNull(),
    fechaCambio: timestamp("fecha_cambio", { withTimezone: true }).notNull().defaultNow(),
    fechaEnvio: timestamp("fecha_envio", { withTimezone: true }),
  },
  (t) => [index("outbox_pendientes_idx").on(t.fechaCambio).where(sql`${t.fechaEnvio} IS NULL`)],
);

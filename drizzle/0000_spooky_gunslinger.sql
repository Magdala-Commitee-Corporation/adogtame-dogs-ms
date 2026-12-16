CREATE TYPE "public"."estado_perro" AS ENUM('disponible', 'adoptado');--> statement-breakpoint
CREATE TYPE "public"."pelaje" AS ENUM('corto', 'mediano', 'largo');--> statement-breakpoint
CREATE TYPE "public"."sexo" AS ENUM('macho', 'hembra');--> statement-breakpoint
CREATE TYPE "public"."tamano" AS ENUM('pequeno', 'mediano', 'grande');--> statement-breakpoint
CREATE TABLE "color" (
	"id_color" smallint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "color_id_color_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 32767 START WITH 1 CACHE 1),
	"nombre" varchar(40) NOT NULL,
	"activo" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cuenta_cambio" (
	"id_usuario" uuid PRIMARY KEY NOT NULL,
	"fecha_cambio" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evento_procesado" (
	"id_evento" uuid PRIMARY KEY NOT NULL,
	"fecha_proceso" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "favorito" (
	"id_usuario" uuid NOT NULL,
	"id_perro" uuid NOT NULL,
	"fecha_agregado" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorito_id_usuario_id_perro_pk" PRIMARY KEY("id_usuario","id_perro")
);
--> statement-breakpoint
CREATE TABLE "foto_perro" (
	"id_foto" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"id_perro" uuid NOT NULL,
	"clave_almacenamiento" varchar(255) NOT NULL,
	"orden" smallint NOT NULL,
	CONSTRAINT "foto_perro_orden_ck" CHECK ("foto_perro"."orden" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id_evento" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tipo" varchar(50) NOT NULL,
	"datos" jsonb NOT NULL,
	"fecha_cambio" timestamp with time zone DEFAULT now() NOT NULL,
	"fecha_envio" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "perro" (
	"id_perro" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"id_publicador" uuid NOT NULL,
	"id_raza" smallint NOT NULL,
	"id_color" smallint NOT NULL,
	"nombre" varchar(100) NOT NULL,
	"fecha_nacimiento" date NOT NULL,
	"tamano" "tamano" NOT NULL,
	"peso_kg" numeric(5, 2) NOT NULL,
	"pelaje" "pelaje" NOT NULL,
	"sexo" "sexo" NOT NULL,
	"ubicacion" varchar(255) NOT NULL,
	"vacunas_al_dia" boolean NOT NULL,
	"esterilizado" boolean NOT NULL,
	"estado" "estado_perro" DEFAULT 'disponible' NOT NULL,
	"descripcion" text,
	"caracteristicas" text,
	"necesidades_especiales" text,
	"fecha_publicacion" timestamp with time zone DEFAULT now() NOT NULL,
	"eliminado" boolean DEFAULT false NOT NULL,
	"fecha_eliminacion" timestamp with time zone,
	"publicador_eliminado" boolean DEFAULT false NOT NULL,
	CONSTRAINT "perro_fecha_nacimiento_ck" CHECK ("perro"."fecha_nacimiento" >= DATE '1900-01-01'),
	CONSTRAINT "perro_peso_ck" CHECK ("perro"."peso_kg" BETWEEN 0.5 AND 90),
	CONSTRAINT "perro_descripcion_ck" CHECK (char_length("perro"."descripcion") <= 1000),
	CONSTRAINT "perro_caracteristicas_ck" CHECK (char_length("perro"."caracteristicas") <= 1000),
	CONSTRAINT "perro_necesidades_ck" CHECK (char_length("perro"."necesidades_especiales") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "raza" (
	"id_raza" smallint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "raza_id_raza_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 32767 START WITH 1 CACHE 1),
	"nombre" varchar(60) NOT NULL,
	"activo" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "favorito" ADD CONSTRAINT "favorito_id_perro_perro_id_perro_fk" FOREIGN KEY ("id_perro") REFERENCES "public"."perro"("id_perro") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "foto_perro" ADD CONSTRAINT "foto_perro_id_perro_perro_id_perro_fk" FOREIGN KEY ("id_perro") REFERENCES "public"."perro"("id_perro") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perro" ADD CONSTRAINT "perro_id_raza_raza_id_raza_fk" FOREIGN KEY ("id_raza") REFERENCES "public"."raza"("id_raza") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perro" ADD CONSTRAINT "perro_id_color_color_id_color_fk" FOREIGN KEY ("id_color") REFERENCES "public"."color"("id_color") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "color_nombre_uk" ON "color" USING btree (lower("nombre"));--> statement-breakpoint
CREATE INDEX "favorito_usuario_idx" ON "favorito" USING btree ("id_usuario","fecha_agregado" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "foto_perro_orden_uk" ON "foto_perro" USING btree ("id_perro","orden");--> statement-breakpoint
CREATE INDEX "outbox_pendientes_idx" ON "outbox" USING btree ("fecha_cambio") WHERE "outbox"."fecha_envio" IS NULL;--> statement-breakpoint
CREATE INDEX "perro_visibles_idx" ON "perro" USING btree ("estado","fecha_publicacion" DESC NULLS LAST) WHERE "perro"."eliminado" = false AND "perro"."publicador_eliminado" = false;--> statement-breakpoint
CREATE INDEX "perro_publicador_idx" ON "perro" USING btree ("id_publicador","fecha_publicacion" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "perro_raza_idx" ON "perro" USING btree ("id_raza");--> statement-breakpoint
CREATE INDEX "perro_color_idx" ON "perro" USING btree ("id_color");--> statement-breakpoint
CREATE INDEX "perro_tamano_idx" ON "perro" USING btree ("tamano");--> statement-breakpoint
CREATE INDEX "perro_sexo_idx" ON "perro" USING btree ("sexo");--> statement-breakpoint
CREATE INDEX "perro_pelaje_idx" ON "perro" USING btree ("pelaje");--> statement-breakpoint
CREATE INDEX "perro_nombre_idx" ON "perro" USING btree (lower("nombre"));--> statement-breakpoint
CREATE UNIQUE INDEX "raza_nombre_uk" ON "raza" USING btree (lower("nombre"));
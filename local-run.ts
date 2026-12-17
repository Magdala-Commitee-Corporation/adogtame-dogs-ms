/**
 * Dogs en local, sin AWS ni Docker: PostgreSQL embebido (PGlite) con las migraciones y catálogos reales.
 * Ejecutar desde la raíz de adogtame-dogs-ms:  npx tsx local-dogs.ts
 * Sustituidos: Auth (datos de publicadores), S3 (fotos en memoria) y SNS (eventos en la consola).
 * La sesión se simula con la cabecera `x-demo-usuario: ana | luis | admin`; sin ella, visitante.
 * Los datos se pierden al cerrar.
 */
import { createServer } from "node:http";
import type { Identidad } from "@adogtame/shared";
import { entornoConIdentidad } from "@adogtame/shared/testing";
import { createApp } from "./src/app.js";
import { ADMIN, ANA, crearAlmacenFalso, createTestDb, ID_ANA, ID_LUIS, LUIS, publicadorDe } from "./test/helpers.js";

const PUERTO = Number(process.env.PORT ?? 3002);
const usuarios: Record<string, Identidad> = { ana: ANA, luis: LUIS, admin: ADMIN };
const publicadores = [publicadorDe(ID_ANA, "Ana Pérez"), publicadorDe(ID_LUIS, "Luis Mora")];

const app = createApp({
  db: await createTestDb(),
  stage: "local",
  almacenamiento: crearAlmacenFalso().almacen,
  publish: async (evento) => console.log("EVENTO", JSON.stringify(evento)),
  publicadores: async (ids, conContacto) =>
    publicadores
      .filter((p) => ids.includes(p.idUsuario))
      .map((p) => (conContacto ? { ...p, contacto: { correo: "demo@example.com", telefono: "0991234567" } } : p)),
});

/** Adapta node:http a la app de Hono, entregando la identidad como lo haría el autorizador de API Gateway. */
const servir = (identidadDe: (h: Headers) => Promise<Identidad | null>) =>
  createServer(async (req, res) => {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
    const trozos: Buffer[] = [];
    for await (const t of req) trozos.push(t as Buffer);
    const conCuerpo = req.method !== "GET" && req.method !== "HEAD" && trozos.length > 0;
    const peticion = new Request(`http://localhost:${PUERTO}${req.url}`, { method: req.method, headers, body: conCuerpo ? Buffer.concat(trozos) : undefined });
    const r = await app.fetch(peticion, entornoConIdentidad(await identidadDe(headers)));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
    console.log(`${req.method} ${req.url} -> ${r.status}`);
  }).listen(PUERTO, "127.0.0.1", () => console.log(`Listo en http://localhost:${PUERTO}`));

servir(async (h) => usuarios[h.get("x-demo-usuario") ?? ""] ?? null);
/**
 * Dogs en local, sin AWS ni Docker: PostgreSQL embebido (PGlite) con las migraciones y catálogos reales.
 *   npx tsx local-run.ts               aislado: Auth simulado; sesión con `x-demo-usuario: ana | luis | admin` (API client)
 *   npx tsx local-run.ts --conectado   con los otros tres servicios encendidos y la sesión real (web local)
 * Sustituidos: S3 (fotos en memoria) y SNS (eventos en la consola). Los datos se pierden al cerrar.
 */
import { createServer } from "node:http";
import type { Identidad } from "@adogtame/shared";
import { type Servicio, SERVICIOS } from "@adogtame/shared/contracts";
import type { EventoSalida } from "@adogtame/shared/events";
import { crearClienteInterno, type RespuestaInterna } from "@adogtame/shared/internal";
import { crearAlmacenamientoS3 } from "@adogtame/shared/storage";
import { entornoConIdentidad } from "@adogtame/shared/testing";
import type { SQSEvent } from "aws-lambda";
import { createApp } from "./src/app.js";
import { crearConsumidorDogs } from "./src/events.js";
import { crearInternal } from "./src/internal.js";
import { publishPending } from "./src/lib/outbox.js";
import { type ObtenerPublicadores, publicadoresDeAuth } from "./src/publishers.js";
import { ADMIN, ANA, createTestDb, ID_ANA, ID_LUIS, LUIS, publicadorDe } from "./test/helpers.js";

const PUERTO = Number(process.env.PORT ?? 3002);
const usuarios: Record<string, Identidad> = { ana: ANA, luis: LUIS, admin: ADMIN };
const publicadores = [publicadorDe(ID_ANA, "Ana Pérez"), publicadorDe(ID_LUIS, "Luis Mora")];
const publicadoresSimulados: ObtenerPublicadores = async (ids, conContacto) =>
  publicadores
    .filter((p) => ids.includes(p.idUsuario))
    .map((p) => (conContacto ? { ...p, contacto: { correo: "demo@example.com", telefono: "0991234567" } } : p));

// ---------- Conexión con los demás `local-run.ts` (solo con --conectado) ----------

const CONECTADO = process.argv.includes("--conectado");
const PUERTOS: Record<Servicio, number> = { auth: 3001, dogs: 3002, requests: 3003, recommendation: 3004 };
const enviar = async (servicio: Servicio, ruta: string, cuerpo: unknown, signal?: AbortSignal) => {
  const r = await fetch(`http://127.0.0.1:${PUERTOS[servicio]}${ruta}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(cuerpo),
    signal,
  });
  if (!r.ok) throw new Error(`${servicio} respondió ${r.status}`);
  return r.json();
};
/** El mismo cliente interno de producción; solo cambia la invocación de Lambda por HTTP local. */
const clienteDe = <S extends Servicio>(servicio: S) =>
  crearClienteInterno(servicio, {
    llamante: "dogs",
    funcion: () => servicio,
    invocar: (_, carga, signal) => enviar(servicio, "/_local/interno", carga, signal) as Promise<RespuestaInterna>,
  });
/** Hace de SNS: muestra cada evento y lo entrega a los demás servicios. Los correos solo se muestran. */
const publicar = async (evento: EventoSalida) => {
  console.log("EVENTO", JSON.stringify(evento));
  if (!CONECTADO || evento.tipo === "CorreoSolicitado") return;
  for (const s of SERVICIOS.filter((x) => x !== "dogs"))
    await enviar(s, "/_local/eventos", evento).catch((e) => console.log(`AVISO ${evento.tipo} no llegó a ${s}: ${e.message}`));
};
/** Con --conectado, la sesión real: la cookie se valida en Auth, como hace el autorizador. */
const identidadDe = async (h: Headers): Promise<Identidad | null> => {
  if (!CONECTADO) return usuarios[h.get("x-demo-usuario") ?? ""] ?? null;
  const token = h.get("cookie")?.match(/(?:^|;\s*)adog_sesion=([^;]+)/)?.[1];
  return token ? (await clienteDe("auth").llamar("validarSesion", { token })).identidad : null;
};

/** Hace de S3, en memoria. La validación y las claves son las del adaptador real. */
const fotos = new Map<string, Uint8Array>();
const almacenFotos = crearAlmacenamientoS3({
  bucket: "local",
  dominio: "localhost:5173",
  cliente: {
    send: async ({ input }: { input: { Key: string; Body?: Uint8Array; CopySource?: string } }) => {
      if (input.Body) return void fotos.set(input.Key, input.Body);
      if (!input.CopySource) return void fotos.delete(input.Key);
      const origen = fotos.get(input.CopySource.replace("local/", ""));
      if (!origen) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      fotos.set(input.Key, origen);
    },
  } as never,
});

// ---------- Servicio ----------

const db = await createTestDb();
const app = createApp({
  db,
  stage: "local",
  almacenamiento: almacenFotos,
  publish: publicar,
  publicadores: CONECTADO ? publicadoresDeAuth(clienteDe("auth")) : publicadoresSimulados,
});
const interno = crearInternal(db);
const consumidor = crearConsumidorDogs(db);
/** Aplica un evento con el consumidor real; si falla lanza, y quien lo publicó lo avisa. */
const recibir = async (cuerpo: string) => {
  const r = await consumidor({ Records: [{ messageId: "local", body: cuerpo }] } as SQSEvent);
  if (r.batchItemFailures.length) throw new Error("falló el evento");
  await publishPending(db, publicar); // el consumidor puede dejar `PerroAdoptado`, como en `handlers/events.ts`
  return {};
};

createServer(async (req, res) => {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  const trozos: Buffer[] = [];
  for await (const t of req) trozos.push(t as Buffer);
  const cuerpo = Buffer.concat(trozos);
  const ruta = req.url ?? "/";
  const responder = (estado: number, datos: unknown) => void res.writeHead(estado, { "content-type": "application/json" }).end(JSON.stringify(datos));
  try {
    if (ruta.startsWith("/fotos/")) {
      const foto = fotos.get(ruta.slice("/fotos/".length));
      return void (foto ? res.writeHead(200, { "content-type": `image/${ruta.split(".").pop()!.replace("jpg", "jpeg")}` }).end(foto) : responder(404, {}));
    }
    // Lo que en AWS son las funciones `Internal` y `Events`.
    if (CONECTADO && ruta === "/_local/interno") return responder(200, await interno(JSON.parse(cuerpo.toString())));
    if (CONECTADO && ruta === "/_local/eventos") return responder(200, await recibir(cuerpo.toString()));
    const conCuerpo = req.method !== "GET" && req.method !== "HEAD" && cuerpo.length > 0;
    const peticion = new Request(`http://localhost:${PUERTO}${ruta}`, { method: req.method, headers, body: conCuerpo ? cuerpo : undefined });
    const r = await app.fetch(peticion, entornoConIdentidad(await identidadDe(headers)));
    res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
    console.log(`${req.method} ${ruta} -> ${r.status}`);
  } catch (error) {
    console.error(`${req.method} ${ruta} -> 502`, error);
    responder(502, { codigo: "DEPENDENCIA_NO_DISPONIBLE", mensaje: "Un servicio local no responde. Revisa que los cuatro estén encendidos." });
  }
}).listen(PUERTO, "127.0.0.1", () => console.log(`Listo en http://localhost:${PUERTO}${CONECTADO ? " (conectado)" : ""}`));

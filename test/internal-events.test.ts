import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import type { SQSEvent } from "aws-lambda";
import { crearInternal } from "../src/internal.js";
import { crearConsumidorDogs } from "../src/events.js";
import { outbox, perro } from "../src/db/schema.js";
import { ANA, ID_ANA, ID_LUIS, LUIS, createTestApp } from "./helpers.js";

const llamar = async (t: Awaited<ReturnType<typeof createTestApp>>, op: string, args: unknown) =>
  (await crearInternal(t.db)({ op, args, caller: "requests", requestId: "r1" } as never)) as any;

const evento = (tipo: string, datos: unknown, fecha = new Date().toISOString(), idEvento = crypto.randomUUID()) => ({ idEvento, tipo, fecha, datos });
const sqs = (...eventos: ReturnType<typeof evento>[]): SQSEvent =>
  ({ Records: eventos.map((e, i) => ({ messageId: `m${i}-${e.idEvento}`, body: JSON.stringify({ Message: JSON.stringify(e), MessageAttributes: { tipo: { Value: e.tipo } } }) })) }) as never;

test("consultarPerros: lote, sin eliminados ni desconocidos, con el publicador y la foto principal", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro();
  const b = await t.crearPerro({}, LUIS);
  const c = await t.crearPerro();
  await t.call("DELETE", `/${c.idPerro}`, undefined, ANA);
  const r = await llamar(t, "consultarPerros", { ids: [a.idPerro, b.idPerro, c.idPerro, crypto.randomUUID()] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.perros.map((p: any) => p.idPerro).sort(), [a.idPerro, b.idPerro].sort());
  const x = r.data.perros.find((p: any) => p.idPerro === a.idPerro);
  assert.deepEqual([x.idPublicador, x.estado, x.publicadorEliminado, x.fotoPrincipal], [ID_ANA, "disponible", false, a.fotos[0].clave]);
  assert.match(x.fechaPublicacion, /Z$/);
  assert.deepEqual((await llamar(t, "consultarPerros", { ids: [] })).data.perros, []);
  assert.equal((await llamar(t, "consultarPerros", { ids: ["no-uuid"] })).error.codigo, "VALIDACION");
});

test("la operación interna rechaza a un llamante que no es un servicio", async () => {
  const t = await createTestApp();
  const r = (await crearInternal(t.db)({ op: "consultarPerros", args: { ids: [] }, caller: "web", requestId: "x" } as never)) as any;
  assert.equal(r.error.codigo, "SIN_PERMISO");
});

test("candidatos: disponibles, no propios, visibles y con los atributos de la fórmula", async () => {
  const t = await createTestApp();
  const hace = (anios: number) => new Date(Date.now() - anios * 365.25 * 86_400_000).toISOString().slice(0, 10);
  const propio = await t.crearPerro({ nombre: "Propio" });
  const cachorro = await t.crearPerro({ nombre: "Cachorro", fechaNacimiento: hace(0.4) }, LUIS);
  const especial = await t.crearPerro({ nombre: "Especial", necesidadesEspeciales: "Necesita medicación" }, LUIS);
  const normal = await t.crearPerro({ nombre: "Normal", fechaNacimiento: hace(3) }, LUIS);
  const adoptado = await t.crearPerro({ nombre: "Adoptado" }, LUIS);
  const eliminado = await t.crearPerro({ nombre: "Eliminado" }, LUIS);
  const oculto = await t.crearPerro({ nombre: "Oculto" }, LUIS);
  await t.call("PUT", `/${adoptado.idPerro}/status`, { estado: "adoptado" }, LUIS);
  await t.call("DELETE", `/${eliminado.idPerro}`, undefined, LUIS);
  await t.db.update(perro).set({ publicadorEliminado: true }).where(eq(perro.idPerro, oculto.idPerro));

  const nombres = async (args: object) => (await llamar(t, "candidatos", { excluirPublicador: ID_ANA, ...args })).data.perros.map((p: any) => p.nombre).sort();
  assert.deepEqual(await nombres({}), ["Cachorro", "Especial", "Normal"]);
  assert.deepEqual(await nombres({ excluirCachorros: true }), ["Especial", "Normal"]);
  assert.deepEqual(await nombres({ excluirNecesidadesEspeciales: true }), ["Cachorro", "Normal"]);
  assert.deepEqual(await nombres({ excluirCachorros: true, excluirNecesidadesEspeciales: true }), ["Normal"]);
  assert.equal((await nombres({ limite: 1 })).length, 1);

  const p = (await llamar(t, "candidatos", { excluirPublicador: ID_ANA })).data.perros.find((x: any) => x.nombre === "Especial");
  assert.deepEqual(
    [p.razaNombre, p.colorNombre, p.tamano, p.pesoKg, p.pelaje, p.sexo, p.vacunasAlDia, p.esterilizado, p.necesidadesEspeciales, p.fechaNacimiento],
    ["Mestizo", "Café", "mediano", 12.5, "corto", "macho", true, false, "Necesita medicación", "2022-03-10"],
  );
  const sin = (await llamar(t, "candidatos", { excluirPublicador: ID_ANA })).data.perros.find((x: any) => x.nombre === "Normal");
  assert.equal(sin.necesidadesEspeciales, null);
  assert.ok("descripcion" in sin, "candidatos incluye la descripción");
  assert.ok(propio && cachorro && normal);
});

test("marcarAdoptado es idempotente; desde Requests no publica y desde el publicador sí", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro();
  const primera = await llamar(t, "marcarAdoptado", { idPerro: a.idPerro });
  assert.deepEqual(primera.data, { idPerro: a.idPerro, estado: "adoptado", cambio: true });
  const segunda = await llamar(t, "marcarAdoptado", { idPerro: a.idPerro });
  assert.deepEqual(segunda.data, { idPerro: a.idPerro, estado: "adoptado", cambio: false });
  assert.equal((await t.db.select().from(outbox)).length, 0, "con origen Requests no vuelve a avisar");

  const b = await t.crearPerro();
  await llamar(t, "marcarAdoptado", { idPerro: b.idPerro, origen: "publicador" });
  assert.equal((await t.db.select().from(outbox)).length, 1);
  assert.equal((await llamar(t, "marcarAdoptado", { idPerro: crypto.randomUUID() })).error.codigo, "NO_ENCONTRADO");
  await t.call("DELETE", `/${a.idPerro}`, undefined, ANA);
  assert.equal((await llamar(t, "marcarAdoptado", { idPerro: a.idPerro })).error.codigo, "NO_ENCONTRADO");
});

test("listarPerrosDePublicador: disponibles y adoptados visibles, sin eliminados ni de cuentas dadas de baja", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro({ nombre: "Uno" });
  const b = await t.crearPerro({ nombre: "Dos" });
  const c = await t.crearPerro({ nombre: "Tres" });
  await t.crearPerro({ nombre: "Ajeno" }, LUIS);
  await t.call("PUT", `/${b.idPerro}/status`, { estado: "adoptado" }, ANA);
  await t.call("DELETE", `/${c.idPerro}`, undefined, ANA);
  const r = await llamar(t, "listarPerrosDePublicador", { idPublicador: ID_ANA });
  assert.deepEqual(r.data.perros.map((p: any) => p.nombre).sort(), ["Dos", "Uno"]);
  // Campos de la tarjeta de perro de la web (perfil público).
  const uno = r.data.perros.find((p: any) => p.nombre === "Uno");
  assert.deepEqual([uno.fechaNacimiento, uno.tamano, uno.sexo, uno.estado], ["2022-03-10", "mediano", "macho", "disponible"]);
  await t.db.update(perro).set({ publicadorEliminado: true }).where(eq(perro.idPublicador, ID_ANA));
  assert.deepEqual((await llamar(t, "listarPerrosDePublicador", { idPublicador: ID_ANA })).data.perros, []);
  assert.ok(a);
});

test("AdopcionAceptada marca el perro adoptado, publica PerroAdoptado y es idempotente", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro();
  const consumidor = crearConsumidorDogs(t.db);
  const e = evento("AdopcionAceptada", { idSolicitud: crypto.randomUUID(), idPerro: a.idPerro });
  assert.deepEqual((await consumidor(sqs(e))).batchItemFailures, []);
  assert.equal((await t.db.select().from(perro))[0].estado, "adoptado");
  assert.deepEqual((await t.db.select().from(outbox)).map((o) => o.tipo), ["PerroAdoptado"]);
  // El mismo evento otra vez y otro evento por la misma solicitud no duplican el aviso.
  await consumidor(sqs(e));
  await consumidor(sqs(evento("AdopcionAceptada", { idSolicitud: crypto.randomUUID(), idPerro: a.idPerro })));
  assert.equal((await t.db.select().from(outbox)).length, 1);
});

test("AdopcionAceptada de un perro eliminado o inexistente no hace fallar el lote", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro();
  await t.call("DELETE", `/${a.idPerro}`, undefined, ANA);
  const r = await crearConsumidorDogs(t.db)(sqs(evento("AdopcionAceptada", { idSolicitud: crypto.randomUUID(), idPerro: a.idPerro }), evento("AdopcionAceptada", { idSolicitud: crypto.randomUUID(), idPerro: crypto.randomUUID() })));
  assert.deepEqual(r.batchItemFailures, []);
});

test("CuentaEliminada oculta los perros y CuentaRestaurada los vuelve a mostrar", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro();
  const b = await t.crearPerro({}, LUIS);
  const consumidor = crearConsumidorDogs(t.db);
  const antes = new Date(Date.now() - 60_000).toISOString();
  const ahora = new Date().toISOString();
  await consumidor(sqs(evento("CuentaEliminada", { idUsuario: ID_ANA, fechaCambio: ahora }, ahora)));
  assert.equal((await t.call("GET", `/${a.idPerro}`, undefined, null)).status, 404);
  assert.equal((await t.call("GET", `/${b.idPerro}`, undefined, null)).status, 200, "los de otros siguen visibles");
  assert.equal(((await (await t.call("GET", "/", undefined, null)).json()) as any).total, 1);
  const despues = new Date(Date.now() + 60_000).toISOString();
  await consumidor(sqs(evento("CuentaRestaurada", { idUsuario: ID_ANA, fechaCambio: despues }, despues)));
  assert.equal((await t.call("GET", `/${a.idPerro}`, undefined, null)).status, 200);
  assert.ok(antes);
});

test("ignora un evento de cuenta más antiguo que el último aplicado", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro();
  const consumidor = crearConsumidorDogs(t.db);
  const t1 = new Date(Date.now() - 120_000).toISOString();
  const t2 = new Date(Date.now() - 60_000).toISOString();
  // Llegan al revés: primero la restauración (t2) y después la baja vieja (t1).
  await consumidor(sqs(evento("CuentaRestaurada", { idUsuario: ID_ANA, fechaCambio: t2 }, t2)));
  await consumidor(sqs(evento("CuentaEliminada", { idUsuario: ID_ANA, fechaCambio: t1 }, t1)));
  assert.equal((await t.call("GET", `/${a.idPerro}`, undefined, null)).status, 200, "la baja vieja no oculta nada");
  // Y al revés: baja reciente aplicada, restauración vieja ignorada.
  const t3 = new Date().toISOString();
  await consumidor(sqs(evento("CuentaEliminada", { idUsuario: ID_ANA, fechaCambio: t3 }, t3)));
  await consumidor(sqs(evento("CuentaRestaurada", { idUsuario: ID_ANA, fechaCambio: t2 }, t2)));
  assert.equal((await t.call("GET", `/${a.idPerro}`, undefined, null)).status, 404);
});

test("un evento con formato inválido o de otro tipo no tumba el lote", async () => {
  const t = await createTestApp();
  const r = await crearConsumidorDogs(t.db)(sqs(evento("AdopcionAceptada", { idPerro: "x" }), evento("CorreoSolicitado", {})));
  assert.deepEqual(r.batchItemFailures, []);
});

test("el consumidor acepta un evento de SNS directo (sin cola)", async () => {
  const t = await createTestApp();
  const a = await t.crearPerro();
  const consumidor = crearConsumidorDogs(t.db);
  const e = evento("AdopcionAceptada", { idSolicitud: crypto.randomUUID(), idPerro: a.idPerro });
  const sns = { Records: [{ Sns: { MessageId: "m1", Message: JSON.stringify(e), MessageAttributes: { tipo: { Type: "String", Value: "AdopcionAceptada" } } } }] } as never;
  assert.equal(await consumidor(sns), undefined);
  assert.equal((await t.db.select().from(perro))[0].estado, "adoptado");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { perro } from "../src/db/schema.js";
import { ADMIN, ANA, ID_ANA, ID_LUIS, LUIS, createTestApp } from "./helpers.js";

const lista = async (res: Response) => (await res.json()) as { items: any[]; total: number; pagina: number; limite: number };
const nombres = async (res: Response) => (await lista(res)).items.map((p) => p.nombre);

/** Four dogs published a few minutes apart so the order is deterministic. */
const sembrar = async (t: Awaited<ReturnType<typeof createTestApp>>) => {
  const { crearPerro, idCatalogo, db } = t;
  const labrador = await idCatalogo("breeds", "Labrador Retriever");
  const negro = await idCatalogo("colors", "Negro");
  const hoy = new Date();
  const hace = (anios: number) => new Date(hoy.getTime() - anios * 365.25 * 86_400_000).toISOString().slice(0, 10);
  const rex = await crearPerro({ nombre: "Rex", idRaza: labrador, idColor: negro, tamano: "grande", sexo: "macho", pelaje: "corto", esterilizado: true, fechaNacimiento: hace(5) });
  const luna = await crearPerro({ nombre: "Luna", tamano: "pequeno", sexo: "hembra", pelaje: "largo", esterilizado: false, fechaNacimiento: hace(0.3) }, LUIS);
  const toby = await crearPerro({ nombre: "Toby", tamano: "mediano", sexo: "macho", pelaje: "mediano", esterilizado: false, fechaNacimiento: hace(2) });
  const abuelo = await crearPerro({ nombre: "Abuelo", tamano: "mediano", sexo: "macho", pelaje: "corto", esterilizado: true, fechaNacimiento: hace(12) });
  for (const [i, p] of [rex, luna, toby, abuelo].entries()) {
    await db.update(perro).set({ fechaPublicacion: new Date(Date.now() - (4 - i) * 3_600_000) }).where(eq(perro.idPerro, p.idPerro));
  }
  return { rex, luna, toby, abuelo, labrador, negro };
};

test("el listado es público, del más reciente al más antiguo, con tarjetas", async () => {
  const t = await createTestApp();
  await sembrar(t);
  t.auth.llamadas.length = 0;
  const res = await t.call("GET", "/", undefined, null);
  assert.equal(res.status, 200);
  const body = await lista(res);
  assert.deepEqual(body.items.map((p) => p.nombre), ["Abuelo", "Toby", "Luna", "Rex"]);
  assert.equal(body.total, 4);
  const rex = body.items.find((p) => p.nombre === "Rex");
  assert.equal(rex.raza.nombre, "Labrador Retriever");
  assert.match(rex.fotoPrincipal, /^perros\//);
  assert.equal(rex.esFavorito, false);
  assert.equal(rex.publicador.nombre, "Ana Pérez");
  assert.equal(rex.publicador.correo, undefined, "sin contacto en los listados");
  assert.equal(t.auth.llamadas.length, 1, "los publicadores se piden en un solo lote");
  assert.deepEqual([...t.auth.llamadas[0].ids].sort(), [ID_ANA, ID_LUIS].sort());
});

test("filtros simples y combinados", async () => {
  const t = await createTestApp();
  const { labrador, negro } = await sembrar(t);
  const q = async (consulta: string) => nombres(await t.call("GET", `/?${consulta}`, undefined, null));
  assert.deepEqual(await q("q=lun"), ["Luna"]);
  assert.deepEqual(await q("q=LUNA"), ["Luna"], "sin distinguir mayúsculas");
  assert.deepEqual(await q(`raza=${labrador}`), ["Rex"]);
  assert.deepEqual(await q(`color=${negro}`), ["Rex"]);
  assert.deepEqual(await q("tamano=mediano"), ["Abuelo", "Toby"]);
  assert.deepEqual(await q("sexo=hembra"), ["Luna"]);
  assert.deepEqual(await q("pelaje=corto"), ["Abuelo", "Rex"]);
  assert.deepEqual(await q("esterilizado=true"), ["Abuelo", "Rex"]);
  assert.deepEqual(await q("esterilizado=false"), ["Toby", "Luna"]);
  assert.deepEqual(await q("edad=cachorro"), ["Luna"]);
  assert.deepEqual(await q("edad=joven"), ["Toby"]);
  assert.deepEqual(await q("edad=adulto"), ["Rex"]);
  assert.deepEqual(await q("edad=senior"), ["Abuelo"]);
  assert.deepEqual(await q("tamano=mediano&sexo=macho&esterilizado=true"), ["Abuelo"]);
  assert.deepEqual(await q("tamano=mediano&pelaje=largo"), [], "combinación sin resultados");
  const manana = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(await q(`publicadoDesde=${manana}`), []);
  assert.equal((await q("publicadoDesde=2020-01-01")).length, 4);
  // El navegador manda los filtros vacíos.
  assert.equal((await q("q=&raza=&color=&edad=&tamano=&sexo=&pelaje=&esterilizado=&publicadoDesde=")).length, 4);
  assert.deepEqual(await q("q=%25"), [], "el % no es comodín");
});

test("un filtro inválido es 400", async () => {
  const { call } = await createTestApp();
  assert.equal((await call("GET", "/?tamano=gigante", undefined, null)).status, 400);
  assert.equal((await call("GET", "/?edad=viejo", undefined, null)).status, 400);
  assert.equal((await call("GET", "/?limite=1000", undefined, null)).status, 400);
});

test("pagina el resultado", async () => {
  const t = await createTestApp();
  await sembrar(t);
  const p2 = await lista(await t.call("GET", "/?limite=3&pagina=2", undefined, null));
  assert.deepEqual(p2.items.map((p) => p.nombre), ["Rex"]);
  assert.equal(p2.total, 4);
});

test("el listado excluye adoptados, eliminados y perros de cuentas dadas de baja", async () => {
  const t = await createTestApp();
  const { rex, luna, toby, abuelo } = await sembrar(t);
  await t.call("PUT", `/${rex.idPerro}/status`, { estado: "adoptado" }, ANA);
  await t.call("DELETE", `/${toby.idPerro}`, undefined, ANA);
  await t.db.update(perro).set({ publicadorEliminado: true }).where(eq(perro.idPerro, luna.idPerro));
  assert.deepEqual(await nombres(await t.call("GET", "/", undefined, null)), ["Abuelo"]);
  // El administrador ve todo solo si lo pide.
  assert.deepEqual(await nombres(await t.call("GET", "/", undefined, ADMIN)), ["Abuelo"]);
  const todo = await lista(await t.call("GET", "/?incluirEliminados=true", undefined, ADMIN));
  assert.equal(todo.items.length, 4);
  assert.equal(todo.items.find((p) => p.nombre === "Toby").eliminado, true);
  assert.equal(todo.items.find((p) => p.nombre === "Luna").eliminado, true);
  assert.equal(todo.items.find((p) => p.nombre === "Abuelo").eliminado, false);
  // Un usuario común no puede pedir los eliminados.
  assert.deepEqual(await nombres(await t.call("GET", "/?incluirEliminados=true", undefined, ANA)), ["Abuelo"]);
  assert.ok(abuelo);
});

test("la ficha: adoptado se ve como Adoptado; eliminado y de cuenta dada de baja son 404 salvo para el administrador", async () => {
  const t = await createTestApp();
  const { rex, luna, toby } = await sembrar(t);
  await t.call("PUT", `/${rex.idPerro}/status`, { estado: "adoptado" }, ANA);
  const adoptado = await t.call("GET", `/${rex.idPerro}`, undefined, null);
  assert.equal(adoptado.status, 200);
  assert.equal(((await adoptado.json()) as any).estado, "adoptado");

  await t.call("DELETE", `/${toby.idPerro}`, undefined, ANA);
  await t.db.update(perro).set({ publicadorEliminado: true }).where(eq(perro.idPerro, luna.idPerro));
  const inexistente = await t.call("GET", `/${crypto.randomUUID()}`, undefined, null);
  for (const id of [toby.idPerro, luna.idPerro]) {
    for (const quien of [null, ANA, LUIS]) {
      const res = await t.call("GET", `/${id}`, undefined, quien);
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), await inexistente.clone().json(), "misma respuesta que un perro inexistente (RNF-07)");
    }
    const admin = await t.call("GET", `/${id}?incluirEliminados=true`, undefined, ADMIN);
    assert.equal(admin.status, 200);
    assert.equal(((await admin.json()) as any).eliminado, true);
  }
});

test("mis perros: disponibles y adoptados, del más reciente al más antiguo, sin los eliminados", async () => {
  const t = await createTestApp();
  const { rex, toby } = await sembrar(t);
  await t.call("PUT", `/${rex.idPerro}/status`, { estado: "adoptado" }, ANA);
  assert.deepEqual(await nombres(await t.call("GET", "/mine", undefined, ANA)), ["Abuelo", "Toby", "Rex"]);
  await t.call("DELETE", `/${toby.idPerro}`, undefined, ANA);
  assert.deepEqual(await nombres(await t.call("GET", "/mine", undefined, ANA)), ["Abuelo", "Rex"]);
  assert.deepEqual(await nombres(await t.call("GET", "/mine", undefined, LUIS)), ["Luna"]);
  assert.equal((await t.call("GET", "/mine", undefined, null)).status, 401, "/mine no lo captura /{id}");
});

test("favoritos: del último agregado al primero, con adoptados y sin eliminados", async () => {
  const t = await createTestApp();
  const { rex, luna, toby, abuelo } = await sembrar(t);
  for (const p of [rex, luna, toby, abuelo]) {
    assert.equal((await t.call("PUT", `/${p.idPerro}/favorite`, undefined, LUIS)).status, 204);
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal((await t.call("PUT", `/${rex.idPerro}/favorite`, undefined, LUIS)).status, 204, "repetir es idempotente");
  assert.deepEqual(await nombres(await t.call("GET", "/favorites", undefined, LUIS)), ["Abuelo", "Toby", "Luna", "Rex"]);
  assert.equal((await (await lista(await t.call("GET", "/favorites", undefined, LUIS))).items[0]).esFavorito, true);

  await t.call("PUT", `/${rex.idPerro}/status`, { estado: "adoptado" }, ANA);
  await t.call("DELETE", `/${toby.idPerro}`, undefined, ANA);
  assert.deepEqual(await nombres(await t.call("GET", "/favorites", undefined, LUIS)), ["Abuelo", "Luna", "Rex"]);

  assert.equal((await t.call("DELETE", `/${luna.idPerro}/favorite`, undefined, LUIS)).status, 204);
  assert.equal((await t.call("DELETE", `/${luna.idPerro}/favorite`, undefined, LUIS)).status, 204);
  assert.deepEqual(await nombres(await t.call("GET", "/favorites", undefined, LUIS)), ["Abuelo", "Rex"]);
  assert.deepEqual(await nombres(await t.call("GET", "/favorites", undefined, ANA)), [], "cada usuario ve los suyos");
});

test("no se marca favorito un perro eliminado, ajeno a la vista o sin sesión; el administrador también puede (RN-19)", async () => {
  const t = await createTestApp();
  const { toby, rex } = await sembrar(t);
  await t.call("DELETE", `/${toby.idPerro}`, undefined, ANA);
  assert.equal((await t.call("PUT", `/${toby.idPerro}/favorite`, undefined, LUIS)).status, 404);
  assert.equal((await t.call("PUT", `/${toby.idPerro}/favorite`, undefined, ADMIN)).status, 404);
  assert.equal((await t.call("PUT", `/${rex.idPerro}/favorite`, undefined, null)).status, 401);
  assert.equal((await t.call("PUT", `/${rex.idPerro}/favorite`, undefined, ADMIN)).status, 204);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { fotoPerro, outbox, perro } from "../src/db/schema.js";
import { ADMIN, ANA, LUIS, createTestApp } from "./helpers.js";

const eventos = async (t: Awaited<ReturnType<typeof createTestApp>>) => (await t.db.select().from(outbox)).map((e) => ({ tipo: e.tipo, datos: e.datos as any }));

test("solo el publicador edita; el administrador y otros usuarios no", async () => {
  const t = await createTestApp();
  const p = await t.crearPerro();
  const cambio = async (quien: any) => t.call("PUT", `/${p.idPerro}`, await t.formulario({ nombre: "Otro", fotos: p.fotos.map((f: any) => f.clave) }), quien);
  for (const quien of [ADMIN, LUIS]) {
    const res = await cambio(quien);
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as any).mensaje, "No tienes permiso para editar este perro");
  }
  assert.equal((await cambio(null)).status, 401);
  const ok = await cambio(ANA);
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as any).nombre, "Otro");
});

test("editar conserva la fecha de publicación y las fotos que se mantienen, y reemplaza el resto", async () => {
  const t = await createTestApp();
  const p = await t.crearPerro({ fotos: [await t.fotoTemporal(), await t.fotoTemporal()] });
  const [f1, f2] = p.fotos.map((f: any) => f.clave) as string[];
  const nueva = await t.fotoTemporal();
  const res = await t.call("PUT", `/${p.idPerro}`, await t.formulario({ pesoKg: 20, fotos: [nueva, f1] }), ANA);
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  assert.equal(body.pesoKg, 20);
  assert.equal(body.fechaPublicacion, p.fechaPublicacion);
  assert.equal(body.fotos.length, 2);
  assert.equal(body.fotos[1].clave, f1, "la foto conservada mantiene su clave");
  assert.match(body.fotos[0].clave, new RegExp(`^perros/${p.idPerro}/`));
  assert.ok(!t.objetos.has(f2), "la foto quitada se borra del almacenamiento");
  // No se pueden usar fotos de otro perro.
  const otro = await t.crearPerro({}, LUIS);
  const robo = await t.call("PUT", `/${p.idPerro}`, await t.formulario({ fotos: [otro.fotos[0].clave] }), ANA);
  assert.equal(robo.status, 400);
});

test("editar valida igual que crear y conserva una raza o color desactivados que ya usa (RN-26)", async () => {
  const t = await createTestApp();
  const p = await t.crearPerro();
  const fotos = p.fotos.map((f: any) => f.clave);
  assert.equal((await t.call("PUT", `/${p.idPerro}`, await t.formulario({ pesoKg: 100, fotos }), ANA)).status, 400);
  assert.equal((await t.call("PUT", `/${p.idPerro}`, await t.formulario({ fotos: [] }), ANA)).status, 400);
  await t.call("PUT", `/catalogs/breeds/${p.raza.id}`, { activo: false });
  assert.equal((await t.call("PUT", `/${p.idPerro}`, await t.formulario({ nombre: "Sigue", fotos }), ANA)).status, 200, "conserva la raza inactiva");
  const otraInactiva = await t.idCatalogo("breeds", "Pug");
  await t.call("PUT", `/catalogs/breeds/${otraInactiva}`, { activo: false });
  assert.equal((await t.call("PUT", `/${p.idPerro}`, await t.formulario({ idRaza: otraInactiva, fotos }), ANA)).status, 400, "no puede pasar a una inactiva");
  assert.equal((await t.call("POST", "/", await t.formulario({ idRaza: p.raza.id }), ANA)).status, 400, "al publicar no se ofrece");
});

test("el valor de catálogo en uso no se elimina, solo se desactiva", async () => {
  const t = await createTestApp();
  const p = await t.crearPerro();
  const res = await t.call("DELETE", `/catalogs/breeds/${p.raza.id}`);
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as any).mensaje, "El valor está en uso; solo puede desactivarse");
  assert.equal((await t.call("DELETE", `/catalogs/colors/${p.color.id}`)).status, 409);
  const lista = (await (await t.call("GET", "/catalogs/breeds")).json()) as any[];
  assert.equal(lista.find((r) => r.id === p.raza.id).enUso, true);
  // Renombrar cambia cómo se muestra en todos los perros que lo usan.
  await t.call("PUT", `/catalogs/breeds/${p.raza.id}`, { nombre: "Mestizo grande" });
  assert.equal(((await (await t.call("GET", `/${p.idPerro}`, undefined, null)).json()) as any).raza.nombre, "Mestizo grande");
  // Un perro eliminado sigue contando como uso: los registros no se borran (RNF-10).
  await t.call("DELETE", `/${p.idPerro}`, undefined, ANA);
  assert.equal((await t.call("DELETE", `/catalogs/breeds/${p.raza.id}`)).status, 409);
});

test("el publicador y el administrador eliminan; otros no; la eliminación es lógica y publica PerroEliminado", async () => {
  const t = await createTestApp();
  const propio = await t.crearPerro();
  const ajeno = await t.crearPerro();
  const sinPermiso = await t.call("DELETE", `/${propio.idPerro}`, undefined, LUIS);
  assert.equal(sinPermiso.status, 403);
  assert.equal(((await sinPermiso.json()) as any).mensaje, "No tienes permiso para eliminar este perro");
  assert.equal((await t.call("DELETE", `/${propio.idPerro}`, undefined, null)).status, 401);

  assert.equal((await t.call("DELETE", `/${propio.idPerro}`, undefined, ANA)).status, 204);
  assert.equal((await t.call("DELETE", `/${ajeno.idPerro}`, undefined, ADMIN)).status, 204);
  assert.equal((await t.call("DELETE", `/${propio.idPerro}`, undefined, ANA)).status, 404, "ya no existe");
  assert.equal((await t.call("GET", `/${propio.idPerro}`, undefined, null)).status, 404);

  const filas = await t.db.select().from(perro);
  assert.equal(filas.length, 2, "no se borra ninguna fila (RNF-10)");
  assert.ok(filas.every((f) => f.eliminado && f.fechaEliminacion));
  assert.equal((await t.db.select().from(fotoPerro)).length, 2, "las fotos se conservan (RN-23)");
  assert.ok(t.objetos.has(propio.fotos[0].clave));
  assert.deepEqual(
    (await eventos(t)).map((e) => [e.tipo, e.datos.idPerro, e.datos.motivo]).sort(),
    [
      ["PerroEliminado", ajeno.idPerro, "eliminado por un administrador"],
      ["PerroEliminado", propio.idPerro, "eliminado por el publicador"],
    ].sort(),
  );
  assert.equal(t.published.filter((e) => e.tipo === "PerroEliminado").length, 2, "el outbox se publica tras la petición");
  // Un eliminado no se edita ni se cambia de estado.
  assert.equal((await t.call("PUT", `/${propio.idPerro}/status`, { estado: "adoptado" }, ANA)).status, 404);
});

test("solo el publicador cambia el estado; marcar adoptado publica PerroAdoptado y volver a disponible conserva la fecha", async () => {
  const t = await createTestApp();
  const p = await t.crearPerro();
  for (const quien of [ADMIN, LUIS]) {
    const res = await t.call("PUT", `/${p.idPerro}/status`, { estado: "adoptado" }, quien);
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as any).mensaje, "No tienes permiso para modificar este perro");
  }
  assert.equal((await t.call("PUT", `/${p.idPerro}/status`, { estado: "vendido" }, ANA)).status, 400);
  assert.equal((await t.call("PUT", `/${p.idPerro}/status`, { estado: "adoptado" }, ANA)).status, 200);
  assert.equal((await t.call("PUT", `/${p.idPerro}/status`, { estado: "adoptado" }, ANA)).status, 200, "repetir no falla");
  assert.deepEqual((await eventos(t)).map((e) => e.tipo), ["PerroAdoptado"], "un solo evento");
  assert.equal(t.published.length, 1);
  assert.deepEqual((await t.db.select().from(perro))[0].estado, "adoptado");

  await t.call("PUT", `/${p.idPerro}/status`, { estado: "disponible" }, ANA);
  const ficha = (await (await t.call("GET", `/${p.idPerro}`, undefined, null)).json()) as any;
  assert.equal(ficha.estado, "disponible");
  assert.equal(ficha.fechaPublicacion, p.fechaPublicacion, "conserva la fecha de publicación (RN-24)");
  assert.equal((await eventos(t)).length, 1, "volver a disponible no publica nada");
});

test("el perro adoptado no aparece en el listado pero sí en mis perros", async () => {
  const t = await createTestApp();
  const p = await t.crearPerro();
  await t.call("PUT", `/${p.idPerro}/status`, { estado: "adoptado" }, ANA);
  assert.equal(((await (await t.call("GET", "/", undefined, null)).json()) as any).total, 0);
  assert.equal(((await (await t.call("GET", "/mine", undefined, ANA)).json()) as any).total, 1);
});

test("subir una foto suelta de un perro solo lo hace su publicador", async () => {
  const t = await createTestApp();
  const p = await t.crearPerro();
  const { jpegConExif } = await import("./helpers.js");
  assert.equal((await t.subir(jpegConExif(), ANA, `/${p.idPerro}/photos`)).status, 201);
  assert.equal((await t.subir(jpegConExif(), ADMIN, `/${p.idPerro}/photos`)).status, 403);
  assert.equal((await t.subir(jpegConExif(), LUIS, `/${crypto.randomUUID()}/photos`)).status, 404);
});

test("las rutas fijas no las captura /{id}", async () => {
  const t = await createTestApp();
  for (const ruta of ["/mine", "/favorites"]) assert.equal((await t.call("GET", ruta, undefined, ANA)).status, 200);
  assert.equal((await t.call("GET", "/catalogs/breeds", undefined, null)).status, 200);
  assert.equal((await t.call("POST", "/photos", {}, ANA)).status, 400);
  assert.equal((await t.call("GET", "/health", undefined, null)).status, 200);
});

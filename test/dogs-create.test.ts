import assert from "node:assert/strict";
import { test } from "node:test";
import { ANA, ID_ANA, createTestApp, jpegConExif } from "./helpers.js";

const cuerpo = async (res: Response) => (await res.json()) as any;

test("sube una foto: la deja en tmp/ sin metadatos", async () => {
  const { subir, objetos } = await createTestApp();
  const res = await subir(jpegConExif());
  assert.equal(res.status, 201);
  const { clave } = await cuerpo(res);
  assert.match(clave, /^tmp\/[0-9a-f-]{36}\.jpg$/);
  const guardado = objetos.get(clave)!;
  assert.ok(!Buffer.from(guardado).includes("Exif"), "el EXIF se quitó");
});

test("rechaza archivos falsos, vacíos, grandes y sin sesión", async () => {
  const { subir } = await createTestApp();
  const falso = new TextEncoder().encode("<?php echo 1; ?>");
  assert.equal((await subir(falso, ANA, "/photos", "foto.jpg")).status, 400, "extensión jpg pero contenido de texto");
  assert.equal((await subir(new Uint8Array(0))).status, 400);
  const grande = new Uint8Array(2 * 1024 * 1024 + 1);
  grande.set([0xff, 0xd8, 0xff]);
  assert.equal((await subir(grande)).status, 400);
  assert.equal((await subir(jpegConExif(), null)).status, 401);
});

test("una petición sin archivo es un error de validación", async () => {
  const { call } = await createTestApp();
  const res = await call("POST", "/photos", {});
  assert.equal(res.status, 400);
  assert.equal((await cuerpo(res)).codigo, "VALIDACION");
});

test("si el almacenamiento falla al subir responde 503 comprensible", async () => {
  const { subir, almacenEstado } = await createTestApp();
  almacenEstado.fallarSubida = true;
  const res = await subir(jpegConExif());
  assert.equal(res.status, 503);
  assert.equal((await cuerpo(res)).codigo, "DEPENDENCIA_NO_DISPONIBLE");
});

test("registra un perro con una foto: queda disponible, con la foto en su clave final", async () => {
  const { call, crearPerro, objetos } = await createTestApp();
  const perro = await crearPerro();
  assert.equal(perro.estado, "disponible");
  assert.equal(perro.idPublicador, ID_ANA);
  assert.equal(perro.fotos.length, 1);
  assert.match(perro.fotos[0].clave, new RegExp(`^perros/${perro.idPerro}/`));
  assert.equal(perro.fotoPrincipal, perro.fotos[0].clave);
  assert.equal(perro.raza.nombre, "Mestizo");
  assert.equal(perro.color.nombre, "Café");
  assert.equal(perro.descripcion, "Muy cariñoso");
  assert.equal(perro.caracteristicas, null, "el texto vacío se guarda como nulo");
  assert.ok(objetos.has(perro.fotos[0].clave));
  assert.ok(![...objetos.keys()].some((k) => k.startsWith("tmp/")), "la temporal se movió");
  const ficha = await call("GET", `/${perro.idPerro}`, undefined, null);
  assert.equal(ficha.status, 200);
});

test("acepta de 1 a 5 fotos y las ordena (la primera es la principal)", async () => {
  const { formulario, call, fotoTemporal } = await createTestApp();
  const tmp = [await fotoTemporal(), await fotoTemporal(), await fotoTemporal(), await fotoTemporal(), await fotoTemporal()];
  const res = await call("POST", "/", await formulario({ fotos: tmp }), ANA);
  assert.equal(res.status, 201);
  const perro = await cuerpo(res);
  assert.deepEqual(perro.fotos.map((f: any) => f.orden), [1, 2, 3, 4, 5]);
});

test("rechaza 0 fotos, más de 5, repetidas y claves que no son temporales", async () => {
  const { formulario, call, fotoTemporal, objetos } = await createTestApp();
  const seis = await Promise.all(Array.from({ length: 6 }, () => fotoTemporal()));
  assert.equal((await call("POST", "/", await formulario({ fotos: [] }), ANA)).status, 400);
  assert.equal((await call("POST", "/", await formulario({ fotos: seis }), ANA)).status, 400);
  assert.equal((await call("POST", "/", await formulario({ fotos: [seis[0], seis[0]] }), ANA)).status, 400);
  assert.equal((await call("POST", "/", await formulario({ fotos: ["perros/otro/x.jpg"] }), ANA)).status, 400);
  assert.equal((await call("POST", "/", await formulario({ fotos: ["../../etc/passwd"] }), ANA)).status, 400);
  assert.equal((await call("POST", "/", await formulario({ fotos: [`tmp/${crypto.randomUUID()}.jpg`] }), ANA)).status, 400, "una temporal que no existe");
  assert.ok(![...objetos.keys()].some((k) => k.startsWith("perros/")), "no se movió ninguna foto");
});

test("si falla el almacenamiento a mitad de camino no queda nada incompleto (RNF-11)", async () => {
  const { formulario, call, fotoTemporal, db, objetos, almacenEstado } = await createTestApp();
  const tmp = [await fotoTemporal(), await fotoTemporal(), await fotoTemporal()];
  almacenEstado.fallarPromoverEn = 3;
  const res = await call("POST", "/", await formulario({ fotos: tmp }), ANA);
  assert.equal(res.status, 503);
  const { perro } = await import("../src/db/schema.js");
  assert.equal((await db.select().from(perro)).length, 0, "ningún perro a medias");
  assert.ok(![...objetos.keys()].some((k) => k.startsWith("perros/")), "se borraron las fotos ya movidas");
});

test("valida peso, fecha de nacimiento y campos obligatorios", async () => {
  const { formulario, call } = await createTestApp();
  const probar = async (extra: Record<string, unknown>) => {
    const res = await call("POST", "/", await formulario(extra), ANA);
    assert.equal(res.status, 400, JSON.stringify(extra));
    return cuerpo(res);
  };
  const campos = async (extra: Record<string, unknown>) => (await probar(extra)).detalles.map((d: any) => d.campo);
  assert.deepEqual(await campos({ pesoKg: 0.49 }), ["pesoKg"]);
  assert.deepEqual(await campos({ pesoKg: 90.01 }), ["pesoKg"]);
  assert.deepEqual(await campos({ pesoKg: 0 }), ["pesoKg"]);
  const manana = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(await campos({ fechaNacimiento: manana }), ["fechaNacimiento"]);
  assert.deepEqual(await campos({ fechaNacimiento: "2000-01-01" }), ["fechaNacimiento"], "de más de 20 años");
  assert.deepEqual(await campos({ fechaNacimiento: "no-es-fecha" }), ["fechaNacimiento"]);
  assert.deepEqual(await campos({ nombre: "   " }), ["nombre"]);
  assert.deepEqual(await campos({ tamano: "enorme" }), ["tamano"]);
  assert.deepEqual(await campos({ descripcion: "x".repeat(1001) }), ["descripcion"]);
  for (const peso of [0.5, 90]) assert.equal((await call("POST", "/", await formulario({ pesoKg: peso }), ANA)).status, 201);
});

test("rechaza una raza o un color inexistente o inactivo", async () => {
  const { formulario, call, idCatalogo } = await createTestApp();
  const sinRaza = await call("POST", "/", await formulario({ idRaza: 9999 }), ANA);
  assert.equal(sinRaza.status, 400);
  const body = await cuerpo(sinRaza);
  assert.equal(body.mensaje, "Selecciona una raza y un color válidos.");
  assert.equal(body.detalles[0].campo, "idRaza");
  await call("PUT", `/catalogs/colors/${await idCatalogo("colors", "Negro")}`, { activo: false });
  const inactivo = await call("POST", "/", await formulario({ idColor: await idCatalogo("colors", "Negro") }), ANA);
  assert.equal(inactivo.status, 400);
  assert.equal((await cuerpo(inactivo)).detalles[0].campo, "idColor");
});

test("exige sesión y no confía en el publicador del cuerpo", async () => {
  const { formulario, call, crearPerro } = await createTestApp();
  assert.equal((await call("POST", "/", await formulario(), null)).status, 401);
  const perro = await crearPerro({ idPublicador: "00000000-0000-4000-8000-0000000000ff" });
  assert.equal(perro.idPublicador, ID_ANA);
});

test("un refugio también puede publicar (RN-20)", async () => {
  const { crearPerro } = await createTestApp();
  const refugio = { idUsuario: "00000000-0000-4000-8000-0000000000bb", rol: "REFUGIO" as const, idPersona: null, idRefugio: "00000000-0000-4000-8000-0000000000bc" };
  assert.equal((await crearPerro({}, refugio)).estado, "disponible");
});

test("la ficha incluye al publicador y el contacto solo con sesión (RN-15)", async () => {
  const { call, crearPerro, auth } = await createTestApp();
  const perro = await crearPerro();
  const visitante = await cuerpo(await call("GET", `/${perro.idPerro}`, undefined, null));
  assert.equal(visitante.publicador.nombre, "Ana Pérez");
  assert.equal(visitante.publicador.correo, undefined);
  const conSesion = await cuerpo(await call("GET", `/${perro.idPerro}`, undefined, ANA));
  assert.equal(conSesion.publicador.telefono, "0991234567");
  assert.equal(auth.llamadas.at(-1)!.conContacto, true);
});

test("si Auth falla la ficha responde igual, con publicador nulo", async () => {
  const { call, crearPerro, auth } = await createTestApp();
  const perro = await crearPerro();
  auth.falla = true;
  const res = await call("GET", `/${perro.idPerro}`, undefined, null);
  assert.equal(res.status, 200);
  assert.equal((await cuerpo(res)).publicador, null);
});

test("una ficha con id mal formado o inexistente es 404", async () => {
  const { call } = await createTestApp();
  assert.equal((await call("GET", "/abc", undefined, null)).status, 404);
  assert.equal((await call("GET", `/${crypto.randomUUID()}`, undefined, null)).status, 404);
});

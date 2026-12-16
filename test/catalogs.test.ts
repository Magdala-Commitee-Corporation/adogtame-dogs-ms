import assert from "node:assert/strict";
import { test } from "node:test";
import { ANA, createTestApp } from "./helpers.js";

test("el catálogo trae el seed con Mestizo y es público", async () => {
  const { call } = await createTestApp();
  const res = await call("GET", "/catalogs/breeds", undefined, null);
  assert.equal(res.status, 200);
  const razas = (await res.json()) as { nombre: string; activo: boolean; enUso: boolean }[];
  assert.ok(razas.some((r) => r.nombre === "Mestizo" && r.activo && !r.enUso));
  const colores = (await (await call("GET", "/catalogs/colors", undefined, null)).json()) as unknown[];
  assert.ok(colores.length >= 10);
});

test("solo el administrador escribe en los catálogos", async () => {
  const { call } = await createTestApp();
  assert.equal((await call("POST", "/catalogs/breeds", { nombre: "Nueva" }, null)).status, 401);
  assert.equal((await call("POST", "/catalogs/breeds", { nombre: "Nueva" }, ANA)).status, 403);
  assert.equal((await call("PUT", "/catalogs/colors/1", { activo: false }, ANA)).status, 403);
  assert.equal((await call("DELETE", "/catalogs/colors/1", undefined, ANA)).status, 403);
});

test("no admite nombres repetidos sin importar mayúsculas", async () => {
  const { call } = await createTestApp();
  const creada = await call("POST", "/catalogs/breeds", { nombre: "Raza Rara" });
  assert.equal(creada.status, 201);
  const repetida = await call("POST", "/catalogs/breeds", { nombre: "  raza rara " });
  assert.equal(repetida.status, 409);
  assert.equal(((await repetida.json()) as { mensaje: string }).mensaje, "El valor ya existe");
  const { id } = (await creada.json()) as { id: number };
  const otra = (await (await call("POST", "/catalogs/breeds", { nombre: "Otra" })).json()) as { id: number };
  assert.equal((await call("PUT", `/catalogs/breeds/${otra.id}`, { nombre: "RAZA RARA" })).status, 409);
  assert.equal((await call("PUT", `/catalogs/breeds/${id}`, { nombre: "RAZA RARA" })).status, 200, "renombrar a sí misma cambia las mayúsculas");
});

test("un valor desactivado no se ofrece al público pero el administrador lo ve", async () => {
  const { call } = await createTestApp();
  const { id } = (await (await call("POST", "/catalogs/colors", { nombre: "Violeta" })).json()) as { id: number };
  const res = await call("PUT", `/catalogs/colors/${id}`, { activo: false });
  assert.equal(((await res.json()) as { activo: boolean }).activo, false);
  const publico = (await (await call("GET", "/catalogs/colors", undefined, null)).json()) as { nombre: string }[];
  assert.ok(!publico.some((c) => c.nombre === "Violeta"));
  const admin = (await (await call("GET", "/catalogs/colors")).json()) as { nombre: string }[];
  assert.ok(admin.some((c) => c.nombre === "Violeta"));
});

test("valida el cuerpo y los ids", async () => {
  const { call } = await createTestApp();
  assert.equal((await call("POST", "/catalogs/breeds", { nombre: "" })).status, 400);
  assert.equal((await call("PUT", "/catalogs/breeds/1", {})).status, 400);
  assert.equal((await call("PUT", "/catalogs/breeds/999", { activo: true })).status, 404);
  assert.equal((await call("PUT", "/catalogs/breeds/abc", { activo: true })).status, 404);
  assert.equal((await call("DELETE", "/catalogs/breeds/999")).status, 404);
});

test("un valor sin uso se elimina", async () => {
  const { call } = await createTestApp();
  const { id } = (await (await call("POST", "/catalogs/breeds", { nombre: "Temporal" })).json()) as { id: number };
  assert.equal((await call("DELETE", `/catalogs/breeds/${id}`)).status, 204);
  assert.equal((await call("DELETE", `/catalogs/breeds/${id}`)).status, 404);
});

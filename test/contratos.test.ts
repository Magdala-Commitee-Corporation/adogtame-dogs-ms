/**
 * Pruebas de contrato Auth <-> Dogs (ADO-27), contra los esquemas de `@adogtame/shared/contracts`:
 * - Dogs como **servidor**: cada operación interna responde datos que cumplen el esquema de resultado;
 *   los argumentos fuera del contrato se rechazan con `VALIDACION`; un perro desconocido es `NO_ENCONTRADO`.
 * - Dogs como **llamante** de `Auth.obtenerPublicadores`: envía argumentos válidos, lee la respuesta
 *   documentada y, si Auth falla, la ficha sale con `publicador: null` en vez de fallar.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { contratos } from "@adogtame/shared/contracts";
import { type RespuestaInterna, crearClienteInterno } from "@adogtame/shared/internal";
import { crearInternal } from "../src/internal.js";
import { publicadoresDeAuth } from "../src/publishers.js";
import { ID_ANA, LUIS, createTestApp } from "./helpers.js";

type Op = { args: { safeParse: (v: unknown) => { success: boolean } }; resultado: { safeParse: (v: unknown) => { success: boolean; error?: unknown } } };
const contrato = (servicio: "dogs" | "auth", op: string) => (contratos[servicio] as unknown as Record<string, Op>)[op];
const cumple = (servicio: "dogs" | "auth", op: string, tipo: "args" | "resultado", valor: unknown) => {
  const r = contrato(servicio, op)[tipo].safeParse(valor);
  assert.ok(r.success, `${servicio}.${op}.${tipo} no cumple el contrato: ${JSON.stringify((r as { error?: unknown }).error)}`);
};

const servidor = async () => {
  const t = await createTestApp();
  const llamar = async (op: string, args: unknown, caller = "requests") => {
    cumple("dogs", op, "args", args);
    return (await crearInternal(t.db)({ op, args, caller, requestId: "r" } as never)) as any;
  };
  return { t, llamar };
};

test("contrato servidor: consultarPerros, candidatos y listarPerrosDePublicador cumplen su esquema de resultado", async () => {
  const { t, llamar } = await servidor();
  const a = await t.crearPerro({ nombre: "Uno", descripcion: "Muy cariñoso" });
  await t.crearPerro({ nombre: "Dos", necesidadesEspeciales: "Medicación" }, LUIS);
  const lote = await llamar("consultarPerros", { ids: [a.idPerro, crypto.randomUUID()] });
  assert.equal(lote.ok, true);
  cumple("dogs", "consultarPerros", "resultado", lote.data);

  const cands = await llamar("candidatos", { excluirPublicador: crypto.randomUUID() }, "recommendation");
  cumple("dogs", "candidatos", "resultado", cands.data);
  assert.equal(cands.data.perros.length, 2);
  assert.equal(cands.data.perros.find((p: any) => p.nombre === "Uno").descripcion, "Muy cariñoso");

  const tarjetas = await llamar("listarPerrosDePublicador", { idPublicador: ID_ANA }, "auth");
  cumple("dogs", "listarPerrosDePublicador", "resultado", tarjetas.data);
  assert.equal(tarjetas.data.perros[0].tamano, "mediano");
});

test("contrato servidor: marcarAdoptado cumple el esquema y un perro desconocido es NO_ENCONTRADO", async () => {
  const { t, llamar } = await servidor();
  const a = await t.crearPerro();
  const r = await llamar("marcarAdoptado", { idPerro: a.idPerro });
  assert.equal(r.ok, true);
  cumple("dogs", "marcarAdoptado", "resultado", r.data);
  const nada = await llamar("marcarAdoptado", { idPerro: crypto.randomUUID() });
  assert.equal(nada.ok, false);
  assert.equal(nada.error.codigo, "NO_ENCONTRADO");
});

test("contrato servidor: argumentos fuera del contrato son VALIDACION", async () => {
  const { t } = await servidor();
  const h = crearInternal(t.db);
  for (const [op, args] of [
    ["consultarPerros", { ids: ["x"] }],
    ["consultarPerros", { ids: Array.from({ length: 101 }, () => crypto.randomUUID()) }],
    ["candidatos", {}],
    ["candidatos", { excluirPublicador: crypto.randomUUID(), limite: 1000 }],
    ["listarPerrosDePublicador", { idPublicador: "x" }],
    ["marcarAdoptado", { idPerro: crypto.randomUUID(), origen: "otro" }],
  ] as const) {
    const r = (await h({ op, args, caller: "auth", requestId: "r" } as never)) as any;
    assert.equal(r.error?.codigo, "VALIDACION", `${op} ${JSON.stringify(args)}`);
  }
});

const publicador = (extra = {}) => ({ idUsuario: ID_ANA, nombre: "Ana Pérez", fotoPerfilUrl: null, tipoCuenta: "MIEMBRO", verificado: false, eliminado: false, ...extra });

const clienteAuth = (responder: (args: any) => RespuestaInterna | Promise<RespuestaInterna>) => {
  const args: unknown[] = [];
  const cliente = crearClienteInterno("auth", {
    llamante: "dogs",
    funcion: () => "auth-internal",
    invocar: async (_f, carga) => {
      assert.equal(carga.caller, "dogs");
      cumple("auth", carga.op, "args", carga.args);
      args.push(carga.args);
      return responder(carga.args);
    },
  });
  return { cliente, args };
};

test("contrato llamante: obtenerPublicadores se pide con ids válidos y conContacto, y se entiende la respuesta", async () => {
  cumple("auth", "obtenerPublicadores", "resultado", { publicadores: [publicador(), publicador({ contacto: { correo: "a@example.com", telefono: "0991234567" } })] });
  const { cliente, args } = clienteAuth(() => ({ ok: true, data: { publicadores: [publicador({ contacto: { correo: "a@example.com", telefono: "0991234567" } })] } }));
  const lista = await publicadoresDeAuth(cliente)([ID_ANA], true, "req-1");
  assert.deepEqual(args[0], { ids: [ID_ANA], conContacto: true });
  assert.equal(lista[0].contacto?.telefono, "0991234567");
});

test("contrato llamante: si Auth falla, la ficha y el listado salen con publicador null", async () => {
  for (const respuesta of [
    () => ({ ok: false, error: { codigo: "ERROR_INTERNO", mensaje: "x" } }) as RespuestaInterna,
    () => {
      throw new Error("Lambda caída");
    },
  ]) {
    const t = await createTestApp();
    const a = await t.crearPerro();
    t.auth.falla = true; // el doble del servicio falla igual que un Auth caído
    const ficha = await (await t.call("GET", `/${a.idPerro}`, undefined, null)).json();
    assert.equal((ficha as any).publicador, null);
    // Con el cliente real de Auth y la misma respuesta de error.
    const { cliente } = clienteAuth(respuesta);
    await assert.rejects(publicadoresDeAuth(cliente)([ID_ANA], false));
  }
});

import { createDataApiDb, dataApiConfigFromEnv } from "../db/client.js";
import { crearInternal } from "../internal.js";

const config = dataApiConfigFromEnv();
const sinBase = async () => ({
  ok: false as const,
  error: { codigo: "DEPENDENCIA_NO_DISPONIBLE", mensaje: "La base de datos no está disponible en este ambiente." },
});

export const handler = config ? crearInternal(createDataApiDb(config)) : sinBase;

import { crearPublicadorSns } from "@adogtame/shared/events";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { createDataApiDb, dataApiConfigFromEnv } from "../db/client.js";
import { crearConsumidorDogs } from "../events.js";
import { publishPending } from "../lib/outbox.js";

const config = dataApiConfigFromEnv();
const topicArn = process.env.DOGS_EVENTS_TOPIC_ARN;
const db = config ? createDataApiDb(config) : undefined;
const consumidor = db ? crearConsumidorDogs(db) : undefined;
const publicar = topicArn ? crearPublicadorSns(topicArn) : undefined;

/** SQS handler. Without a database every record goes back to the queue (and to the DLQ after 5 attempts). */
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  if (!db || !consumidor) return { batchItemFailures: event.Records.map((r) => ({ itemIdentifier: r.messageId })) };
  const respuesta = await consumidor(event);
  // The consumer may have queued `PerroAdoptado`: send it now (no relay cron, adog_ARCH.md §4.2).
  if (publicar) await publishPending(db, publicar).catch((e) => console.error(JSON.stringify({ servicio: "dogs", outbox: "flush-failed", error: String(e) })));
  return respuesta;
};

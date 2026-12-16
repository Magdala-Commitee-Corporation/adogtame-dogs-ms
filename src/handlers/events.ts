import { crearPublicadorSns } from "@adogtame/shared/events";
import type { SNSEvent } from "aws-lambda";
import { createDataApiDb, dataApiConfigFromEnv } from "../db/client.js";
import { crearConsumidorDogs } from "../events.js";
import { publishPending } from "../lib/outbox.js";

const config = dataApiConfigFromEnv();
const topicArn = process.env.DOGS_EVENTS_TOPIC_ARN;
const db = config ? createDataApiDb(config) : undefined;
const consumidor = db ? crearConsumidorDogs(db) : undefined;
const publicar = topicArn ? crearPublicadorSns(topicArn) : undefined;

/**
 * SNS handler (the Lambda is subscribed directly to the topics). A failure throws so that Lambda retries the
 * invocation and, after the retries, sends it to the DLQ. Without a database every invocation fails.
 */
export const handler = async (event: SNSEvent): Promise<void> => {
  if (!db || !consumidor) throw new Error("Dogs no tiene base de datos configurada.");
  try {
    await consumidor(event);
  } finally {
    // The consumer may have queued `PerroAdoptado`: send it now (no relay cron, adog_ARCH.md §4.2).
    if (publicar) await publishPending(db, publicar).catch((e) => console.error(JSON.stringify({ servicio: "dogs", outbox: "flush-failed", error: String(e) })));
  }
};

import { crearPublicadorSns } from "@adogtame/shared/events";
import { handle } from "hono/aws-lambda";
import { createApp } from "../app.js";
import { createDataApiDb, dataApiConfigFromEnv } from "../db/client.js";

const dbConfig = dataApiConfigFromEnv();
const topicArn = process.env.DOGS_EVENTS_TOPIC_ARN;

export const handler = handle(
  createApp({
    db: dbConfig ? createDataApiDb(dbConfig) : undefined,
    publish: topicArn ? crearPublicadorSns(topicArn) : undefined,
    stage: process.env.STAGE,
  }),
);

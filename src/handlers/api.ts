import { crearAlmacenamientoS3 } from "@adogtame/shared/storage";
import { crearPublicadorSns } from "@adogtame/shared/events";
import { handle } from "hono/aws-lambda";
import { createApp } from "../app.js";
import { createDataApiDb, dataApiConfigFromEnv } from "../db/client.js";
import { publicadoresDeAuth } from "../publishers.js";

const dbConfig = dataApiConfigFromEnv();
const topicArn = process.env.DOGS_EVENTS_TOPIC_ARN;
const { PHOTOS_BUCKET, PHOTOS_DOMAIN, INTERNAL_FN_AUTH } = process.env;

const app = createApp({
    db: dbConfig ? createDataApiDb(dbConfig) : undefined,
    publish: topicArn ? crearPublicadorSns(topicArn) : undefined,
    almacenamiento: PHOTOS_BUCKET && PHOTOS_DOMAIN ? crearAlmacenamientoS3({ bucket: PHOTOS_BUCKET, dominio: PHOTOS_DOMAIN }) : undefined,
    publicadores: INTERNAL_FN_AUTH ? publicadoresDeAuth() : undefined,
    stage: process.env.STAGE,
  });

export const handler = handle(app);

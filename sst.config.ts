/// <reference path="./.sst/platform/config.d.ts" />

const ROOT_DOMAIN = "vieerr.xyz";
const SERVICE = "dogs";

export default $config({
  app(input) {
    return {
      name: "adogtame-dogs",
      removal: input?.stage === "prod" ? "retain" : "remove",
      protect: input?.stage === "prod",
      home: "aws",
      providers: {
        aws: { profile: process.env.CI ? undefined : "bier-personal", region: "us-east-1" },
      },
    };
  },
  async run() {
    const isProd = $app.stage === "prod";
    const base = isProd ? `adogtame.${ROOT_DOMAIN}` : `${$app.stage}.adogtame.${ROOT_DOMAIN}`;

    const api = new sst.aws.ApiGatewayV2("Api", {
      domain: { name: `${SERVICE}-api.${base}`, dns: sst.aws.dns() },
      transform: {
        // RNF-23: 50 requests/s with bursts of 100; API Gateway answers 429 above that.
        stage: (args) => {
          args.defaultRouteSettings = {
            ...args.defaultRouteSettings,
            throttlingRateLimit: 50,
            throttlingBurstLimit: 100,
          };
        },
      },
    });

    const topicArn = (publisher: string) =>
      aws.ssm.getParameterOutput({
        name: `/adogtame/${$app.stage}/topics/${publisher}-events-arn`,
      }).value;

    // Aurora cluster from adogtame-infra, only in the stages that have it
    // (adog_ARCH.md §3.6). Without it the API answers DEPENDENCIA_NO_DISPONIBLE.
    const dbParams = await aws.ssm.getParametersByPath({ path: `/adogtame/${$app.stage}/db`, withDecryption: false });
    const dbParam = (name: string) => dbParams.values[dbParams.names.indexOf(`/adogtame/${$app.stage}/db/${name}`)];
    const db = dbParams.names.length ? { clusterArn: dbParam("cluster-arn"), secretArn: dbParam("secret-arn") } : undefined;
    const dbPermissions = db
      ? [
          {
            actions: [
              "rds-data:ExecuteStatement",
              "rds-data:BatchExecuteStatement",
              "rds-data:BeginTransaction",
              "rds-data:CommitTransaction",
              "rds-data:RollbackTransaction",
            ],
            resources: [db.clusterArn],
          },
          { actions: ["secretsmanager:GetSecretValue"], resources: [db.secretArn] },
        ]
      : [];
    const dbEnvironment = {
      DB_NAME: "dogs",
      DB_RESOURCE_ARN: db?.clusterArn ?? "",
      DB_SECRET_ARN: db?.secretArn ?? "",
    };

    const dogsEventsTopicArn = topicArn("dogs");

    // Photos bucket from adogtame-infra; served at https://<domain>/fotos/<key>.
    const photosBucket = aws.ssm.getParameterOutput({ name: `/adogtame/${$app.stage}/photos-bucket-name` }).value;
    const photosPermissions = [
      { actions: ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"], resources: [$interpolate`arn:aws:s3:::${photosBucket}/*`] },
    ];

    // Auth's internal function, if Auth is deployed (otherwise publishers come back as null).
    const authParams = await aws.ssm.getParametersByPath({ path: `/adogtame/${$app.stage}/auth`, withDecryption: false });
    const authParam = (name: string) => authParams.values[authParams.names.indexOf(`/adogtame/${$app.stage}/auth/${name}`)];
    const authFn = authParams.names.includes(`/adogtame/${$app.stage}/auth/internal-fn`) ? authParam("internal-fn") : undefined;
    const authFnArn = authFn ? authParam("internal-fn-arn") : undefined;
    const authEnvironment = authFn ? { INTERNAL_FN_AUTH: authFn } : {};
    const authPermissions = authFnArn ? [{ actions: ["lambda:InvokeFunction"], resources: [authFnArn] }] : [];

    // Session authorizer from Auth (ADO-18); it always authorizes and hands over the identity.
    const authorizerArn = aws.ssm.getParameterOutput({ name: `/adogtame/${$app.stage}/auth/authorizer-arn` }).value;
    const sessionAuthorizer = api.addAuthorizer({
      name: "Session",
      lambda: { function: authorizerArn, identitySources: [], ttl: "0 seconds", payload: "2.0", response: "simple" },
    });

    // One function for the whole HTTP API (Hono). Public functions: 30 s (adog_ARCH.md §4.4).
    api.route(
      "$default",
      {
        handler: "src/handlers/api.handler",
        timeout: "30 seconds",
        environment: {
          STAGE: $app.stage,
          DOGS_EVENTS_TOPIC_ARN: dogsEventsTopicArn,
          PHOTOS_BUCKET: photosBucket,
          PHOTOS_DOMAIN: base,
          ...authEnvironment,
          ...dbEnvironment,
        },
        permissions: [{ actions: ["sns:Publish"], resources: [dogsEventsTopicArn] }, ...photosPermissions, ...authPermissions, ...dbPermissions],
      },
      { auth: { lambda: sessionAuthorizer.id } },
    );

    // Internal operations (adog_MS.md §4.4): invoked by Requests, Recommendation and Auth, not behind API Gateway.
    const internalFn = new sst.aws.Function("Internal", {
      handler: "src/handlers/internal.handler",
      timeout: "30 seconds",
      environment: { STAGE: $app.stage, ...dbEnvironment },
      permissions: dbPermissions,
    });
    new aws.ssm.Parameter("InternalFunctionName", {
      name: `/adogtame/${$app.stage}/dogs/internal-fn`,
      type: "String",
      value: internalFn.name,
    });
    new aws.ssm.Parameter("InternalFunctionArn", {
      name: `/adogtame/${$app.stage}/dogs/internal-fn-arn`,
      type: "String",
      value: internalFn.arn,
    });

    // Events (adog_ARCH.md §4.2): one queue per consumer, DLQ after 5 attempts.
    // Consumers time out at 60 s; SQS hides a message for 6x that time.
    const eventsDlq = new sst.aws.Queue("EventsDlq");
    const events = new sst.aws.Queue("Events", {
      visibilityTimeout: "6 minutes",
      dlq: { queue: eventsDlq.arn, retry: 5 },
    });
    events.subscribe({
      handler: "src/handlers/events.handler",
      timeout: "60 seconds",
      environment: { STAGE: $app.stage, DOGS_EVENTS_TOPIC_ARN: dogsEventsTopicArn, ...dbEnvironment },
      permissions: [{ actions: ["sns:Publish"], resources: [dogsEventsTopicArn] }, ...dbPermissions],
    }, { batch: { size: 10, window: "2 seconds", partialResponses: true } });
    sst.aws.SnsTopic.get("RequestsEvents", topicArn("requests")).subscribeQueue("RequestsEventsToQueue", events, {
      filter: { tipo: ["AdopcionAceptada"] },
    });
    sst.aws.SnsTopic.get("AuthEvents", topicArn("auth")).subscribeQueue("AuthEventsToQueue", events, {
      filter: { tipo: ["CuentaEliminada", "CuentaRestaurada"] },
    });

    // No scheduled outbox relay: it would wake the paused Aurora cluster every
    // hour. Pending events are re-sent by the next request (adog_ARCH.md §4.2).

    return { api: api.url, internalFn: internalFn.name, database: db ? "dogs" : "none", eventsQueue: events.url, eventsDlq: eventsDlq.url };
  },
});

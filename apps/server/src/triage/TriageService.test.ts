import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as TriageService from "./TriageService.ts";

const TestLayer = ServerConfig.layerTest(process.cwd(), { prefix: "loom-triage-service-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.effect("starts triage offline, leaving the clone to the agent and the user", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const triage = yield* Layer.build(TriageService.layer).pipe(
      Effect.map(Context.get(TriageService.TriageService)),
    );

    const { prompt } = yield* triage.prepare({ client: {} });

    assert.include(prompt, "triage-playbook.md");
    const sessions = `${config.stateDir}/triage`;
    const [session] = yield* fs.readDirectory(sessions);
    const context = yield* fs.readFileString(`${sessions}/${session}/context.md`);
    assert.include(context, "clone the repo here, with the user's approval");
    assert.isFalse(yield* fs.exists(`${config.baseDir}/source`));
  }).pipe(Effect.scoped, Effect.provide(TestLayer)),
);

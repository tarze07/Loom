import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ModelManifest from "./ModelManifest.ts";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@loom/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as CodexInstallation from "./CodexInstallation.ts";

const MISSING_LOCAL_CODEX =
  "Install Codex on this machine so the `codex` command is on PATH, then try again.";

/** A runtime an earlier Loom version downloaded into tools/codex. */
const writeManagedRuntime = Effect.fn("test.writeManagedRuntime")(function* (
  baseDir: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const managed = `${baseDir}/tools/codex`;
  const directory = `${managed}/${version}`;
  const target = "aarch64-apple-darwin";
  yield* fs.makeDirectory(`${directory}/bin`, { recursive: true });
  yield* fs.makeDirectory(`${directory}/codex-path`, { recursive: true });
  yield* fs.writeFileString(
    `${directory}/bin/codex`,
    `#!/bin/sh\nprintf '%s\\n' 'codex-cli ${version}'\n`,
    { mode: 0o755 },
  );
  yield* fs.writeFileString(`${directory}/bin/codex-code-mode-host`, "host", { mode: 0o755 });
  yield* fs.writeFileString(`${directory}/codex-path/rg`, "rg", { mode: 0o755 });
  yield* fs.writeFileString(
    `${directory}/codex-package.json`,
    JSON.stringify({ layoutVersion: 1, version, target, entrypoint: "bin/codex" }),
  );
  yield* fs.writeFileString(
    `${directory}/.install-complete.json`,
    JSON.stringify({ version, target, sha256: "0".repeat(64) }),
  );
  yield* fs.writeFileString(`${managed}/active.json`, JSON.stringify({ version }));
  return directory;
});

const makeHarness = Effect.fn("test.makeCodexInstallation")(function* (
  input: {
    manifestCurrent?: Effect.Effect<ModelManifest.ModelManifestData>;
    baseDir?: string;
    local?: { version: string; appServerFails?: boolean; versionFails?: boolean };
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir =
    input.baseDir ?? (yield* fs.makeTempDirectoryScoped({ prefix: "loomx-install-test-" }));
  const localDirectory = `${baseDir}/local`;
  const localBinaryPath = `${localDirectory}/codex`;
  const probeLog = `${baseDir}/local-probes.txt`;
  if (input.local) {
    yield* fs.makeDirectory(localDirectory, { recursive: true });
    yield* fs.writeFileString(
      localBinaryPath,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${probeLog}'\ncase "$1" in\n--version) ${input.local.versionFails ? "exit 1" : `printf '%s\\n' 'codex-cli ${input.local.version}'`};;\napp-server) exit ${input.local.appServerFails ? "1" : "0"};;\nesac\n`,
      { mode: 0o755 },
    );
  }
  const installation = yield* CodexInstallation.makeCodexInstallation({ baseDir }).pipe(
    Effect.provideService(ModelManifest.ModelManifest, {
      current: input.manifestCurrent ?? Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
    }),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Environment, {
      PATH: input.local ? localDirectory : "",
      SystemRoot: "C:\\Windows",
    }),
  );
  return { installation, fs, baseDir, localBinaryPath, probeLog };
});

it.effect.each(["0.156.0", "0.156.1", "0.156.2", "0.157.0"])(
  "reuses installed Codex %s without taking ownership of it",
  (version) =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ local: { version } });
      expect(yield* h.installation.start).toMatchObject({
        source: "local",
        phase: "succeeded",
        installedVersion: version,
        executablePath: h.localBinaryPath,
        canRemove: false,
      });
      expect(yield* h.installation.resolve()).toMatchObject({
        source: "local",
        executablePath: h.localBinaryPath,
        managedVersionDirectory: null,
        version,
      });
      yield* h.installation.acquire().pipe(Effect.scoped);
      expect(yield* h.fs.exists(h.installation.managedDirectory)).toBe(false);
      expect((yield* h.fs.readFileString(h.probeLog)).trim().split("\n")).toEqual([
        "--version",
        "app-server --help",
      ]);
      yield* h.installation.remove();
      expect(yield* h.fs.exists(h.localBinaryPath)).toBe(true);
      expect((yield* h.installation.state).source).toBe("local");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.effect.each([
  { version: "0.128.9" },
  { version: "0.145.0" },
  { version: "0.155.1" },
  { version: "0.155.9" },
  { version: "0.156.1-alpha.1" },
  { version: "unknown" },
  { version: "0.156.1", appServerFails: true },
  { version: "0.156.1", versionFails: true },
])("asks for a supported local Codex when the local CLI is unsupported or broken: %j", (local) =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ local });
    expect((yield* h.installation.state).installedVersion).toBeNull();
    expect((yield* Effect.flip(h.installation.start)).detail).toBe(MISSING_LOCAL_CODEX);
    expect(yield* h.fs.exists(h.installation.managedDirectory)).toBe(false);
    expect(yield* h.fs.exists(h.localBinaryPath)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const compileNative = Effect.fn("test.compileNative")(function* (
  executablePath: string,
  source: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const compiler = yield* spawner.spawn(
    ChildProcess.make("cc", ["-x", "c", "-", "-o", executablePath], {
      stdin: Stream.make(new TextEncoder().encode(source)),
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  expect(yield* compiler.exitCode).toBe(0);
}, Effect.scoped);

it.effect("rechecks compatibility after the local executable is replaced", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ local: { version: "0.156.1" } });
    expect((yield* h.installation.resolve()).source).toBe("local");
    yield* h.fs.remove(h.localBinaryPath);
    yield* h.fs.writeFileString(h.localBinaryPath, "#!/bin/sh\nprintf 'codex-cli 0.128.9\\n'\n", {
      mode: 0o755,
    });
    expect((yield* Effect.flip(h.installation.start)).detail).toBe(MISSING_LOCAL_CODEX);
    expect((yield* Effect.flip(h.installation.resolve())).detail).toBe(MISSING_LOCAL_CODEX);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("rechecks a cached local executable when the manifest policy changes", () =>
  Effect.gen(function* () {
    let manifest = ModelManifest.BUNDLED_MODEL_MANIFEST;
    const h = yield* makeHarness({
      local: { version: "0.156.0" },
      manifestCurrent: Effect.sync(() => manifest),
    });
    expect((yield* h.installation.resolve()).source).toBe("local");
    manifest = {
      ...manifest,
      compatibility: [
        {
          driver: "codex",
          loomRange: ">=0.0.42",
          ranges: [
            { range: ">=0.156.1", status: "supported" },
            { range: "<0.156.1", status: "broken" },
          ],
        },
      ],
    };
    expect((yield* Effect.flip(h.installation.start)).detail).toBe(MISSING_LOCAL_CODEX);
    expect((yield* h.fs.readFileString(h.probeLog)).trim().split("\n")).toEqual([
      "--version",
      "app-server --help",
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("uses bundled Codex compatibility when the manifest omits its policy", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({
      local: { version: "0.156.0" },
      manifestCurrent: Effect.succeed({
        ...ModelManifest.BUNDLED_MODEL_MANIFEST,
        compatibility: [],
      }),
    });
    expect((yield* h.installation.start).source).toBe("local");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { kind: "script", name: "volta-shim" },
  { kind: "native", name: "volta-shim" },
  { kind: "native", name: "mise" },
  { kind: "native", name: "aqua-proxy" },
])("preserves the invoked name of $kind $name launcher symlinks", ({ kind, name }) =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ local: { version: "0.156.1" } });
    const launcher = `${h.baseDir}/${name}`;
    if (kind === "native") {
      const payload = `${h.baseDir}/codex.js`;
      yield* h.fs.rename(h.localBinaryPath, payload);
      yield* compileNative(
        launcher,
        `#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  const char *name = strrchr(argv[0], '/');
  if (strcmp(name ? name + 1 : argv[0], "codex") != 0) return 1;
  execv(${JSON.stringify(payload)}, argv);
  return 1;
}
`,
      );
    } else {
      yield* h.fs.writeFileString(
        launcher,
        '#!/bin/sh\ncase "$0" in */codex) ;; *) exit 1;; esac\ncase "$1" in --version) printf "codex-cli 0.156.1\\n";; app-server) exit 0;; esac\n',
        { mode: 0o755 },
      );
      yield* h.fs.remove(h.localBinaryPath);
    }
    yield* h.fs.symlink(launcher, h.localBinaryPath);
    expect(yield* h.installation.start).toMatchObject({ source: "local", phase: "succeeded" });
    expect((yield* h.installation.resolve()).executablePath).toBe(h.localBinaryPath);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps using a runtime an earlier Loom downloaded, across restarts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "loomx-install-test-" });
    const directory = yield* writeManagedRuntime(baseDir, "0.156.1");
    for (const attempt of [1, 2]) {
      const h = yield* makeHarness({ baseDir });
      expect(yield* h.installation.resolve(), `attempt ${attempt}`).toMatchObject({
        source: "managed",
        version: "0.156.1",
        executablePath: `${directory}/bin/codex`,
        managedVersionDirectory: directory,
      });
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("rejects an older managed runtime instead of downloading a newer one", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "loomx-install-test-" });
    yield* writeManagedRuntime(baseDir, "0.155.1");
    const h = yield* makeHarness({ baseDir });
    expect((yield* Effect.flip(h.installation.resolve())).detail).toContain(
      "outside the supported range",
    );
    expect((yield* Effect.flip(h.installation.start)).detail).toBe(MISSING_LOCAL_CODEX);
    expect(yield* fs.readDirectory(h.installation.managedDirectory)).toEqual(
      expect.arrayContaining(["0.155.1", "active.json"]),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("does not update an older supported managed runtime on startup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "loomx-install-test-" });
    yield* writeManagedRuntime(baseDir, "0.156.0");
    const h = yield* makeHarness({ baseDir });
    expect(yield* h.installation.state).toMatchObject({ operationId: null });
    expect((yield* h.installation.resolve()).version).toBe("0.156.0");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("protects active process leases and removes the runtime after release", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "loomx-install-test-" });
    yield* writeManagedRuntime(baseDir, "0.156.1");
    const { installation } = yield* makeHarness({ baseDir });
    const leaseScope = yield* Scope.make();
    yield* installation.acquire().pipe(Effect.provideService(Scope.Scope, leaseScope));
    expect((yield* Effect.flip(installation.remove())).detail).toContain("Stop Codex sessions");
    yield* Scope.close(leaseScope, Exit.void);
    yield* installation.remove();
    expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
    expect((yield* installation.state).installedVersion).toBeNull();
    expect((yield* installation.state).executablePath).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

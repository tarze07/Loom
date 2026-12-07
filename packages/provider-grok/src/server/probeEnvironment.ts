import { providerProbeEnvironment } from "@loom/provider-core/server/snapshotProbe";

/** Grok otherwise downloads new versions of itself; users update it themselves. */
export const GROK_NO_SELF_UPDATE = { GROK_DISABLE_AUTOUPDATER: "1" };

export function grokProbeEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...providerProbeEnvironment(environment), ...GROK_NO_SELF_UPDATE };
}

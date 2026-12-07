# Diagnostics export

Loom does not send any product usage data, crash reports, or connection traces to Loom
Code's servers.

The server keeps a local trace log for debugging (`server.trace.ndjson` in its logs
directory). Settings → Diagnostics can additionally export those spans to an OpenTelemetry
endpoint you configure yourself, such as your own Grafana or Honeycomb collector; nothing is
sent anywhere until you set an endpoint. See [Observability](../operations/observability.md).

## Requests Loom makes on its own

Model lists, provider compatibility rules, and model prices ship with Loom; the server does not
download them. Loom does not download Codex or its own releases from GitHub: install Codex yourself,
and point `LOOM_RELEASE_BASE_URL` at a mirror if the background service should fetch new versions.
With **Provider update checks** on in **Settings → Maintenance**, the server asks the npm registry
for newer provider CLI versions. Loom turns off the self-updaters of Claude Code, OpenCode, and Grok
in the sessions it starts; update those CLIs yourself. Agents and provider CLIs make their own
requests.

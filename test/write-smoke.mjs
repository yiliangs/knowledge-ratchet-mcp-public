import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = await mkdtemp(join(tmpdir(), "ratchet-write-smoke-"));
const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "..", "dist", "src", "server.js");
const home = join(root, "home");
const repos = join(home, "source", "repos");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: {
    ...process.env,
    KNOWLEDGE_RATCHET_STORE_ROOT: join(repos, "knowledge-ratchet-mcp", "knowledge"),
    KNOWLEDGE_RATCHET_AUTO_PUBLISH: "false",
    KNOWLEDGE_RATCHET_PUBLICATION_MODE: "automatic",
  },
});
const client = new Client({ name: "knowledge-ratchet-write-smoke", version: "0.1.0" });

try {
  await client.connect(transport);
  const recorded = await client.callTool({
    name: "ratchet_record",
    arguments: {
      title: "Use the registered plugin launcher",
      scope: "project",
      project: "smoke-project",
      trigger: "An agent needs to launch the application with its registered plugin loaded.",
      procedure: "Invoke the registered launcher instead of probing executable paths repeatedly.",
      verification: "The isolated MCP write call recorded and immediately retrieved the extracted ratchet.",
      retirementCondition: "The host exposes a stable launch interface that loads the plugin directly.",
      tags: ["ratchet", "mcp"],
    },
  });
  if (recorded.isError) {
    throw new Error(`ratchet_record failed: ${JSON.stringify(recorded)}`);
  }

  const found = await client.callTool({
    name: "ratchet_find",
    arguments: { query: "registered plugin launcher", project: "smoke-project", limit: 1 },
  });
  if (found.isError || !JSON.stringify(found).includes("Use the registered plugin launcher")) {
    throw new Error(`Immediate retrieval failed: ${JSON.stringify(found)}`);
  }
  console.log(
    JSON.stringify({
      recorded: true,
      immediatelyRetrievable: true,
    }),
  );
} finally {
  await client.close();
  await rm(root, { recursive: true, force: true });
}

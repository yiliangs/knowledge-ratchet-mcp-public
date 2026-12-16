import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "..", "dist", "src", "server.js");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: process.env,
});
const client = new Client({ name: "knowledge-ratchet-smoke", version: "0.1.0" });

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const expected = new Set([
    "ratchet_find",
    "ratchet_get",
    "ratchet_record",
    "ratchet_list_drafts",
    "ratchet_get_draft",
    "ratchet_review_draft",
    "ratchet_list_stale",
    "ratchet_find_conflicts",
    "ratchet_catalog_status",
  ]);
  for (const name of expected) {
    if (!tools.tools.some((tool) => tool.name === name)) {
      throw new Error(`Missing MCP tool: ${name}`);
    }
  }

  const result = await client.callTool({
    name: "ratchet_find",
    arguments: { query: "ratchet monitor transient agent execution", limit: 3 },
  });
  if (result.isError) {
    throw new Error(`ratchet_find failed: ${JSON.stringify(result)}`);
  }
  const status = await client.callTool({
    name: "ratchet_catalog_status",
    arguments: { refresh: true },
  });
  if (
    status.isError ||
    !status.structuredContent?.result?.canonical ||
    "migrationQueue" in status.structuredContent.result
  ) {
    throw new Error(`Catalog status failed: ${JSON.stringify(status)}`);
  }
  console.log(
    JSON.stringify(
      { tools: tools.tools.map((tool) => tool.name), search: result, status: status.structuredContent },
      null,
      2,
    ),
  );
} finally {
  await client.close();
}

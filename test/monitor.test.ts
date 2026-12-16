import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CatalogConfig } from "../src/config.js";
import { createMonitorServer } from "../src/monitor.js";
import { KnowledgeRatchetRuntime } from "../src/runtime.js";
import { ManagedRatchetStore } from "../src/store.js";

test("serves live status, ratchet summaries, details, and the monitor UI", async (context) => {
  const root = await fs.mkdtemp(join(tmpdir(), "ratchet-monitor-"));
  const config = testConfig(root);
  const store = new ManagedRatchetStore(config);
  const recorded = await store.record({
    title: "Keep status checks on the canonical runtime",
    scope: "project",
    project: "knowledge-ratchet-mcp",
    trigger: "A second monitoring surface needs the same live catalog state.",
    procedure: "Share the catalog runtime and expose a read-only HTTP status projection.",
    verification: "The monitor API returned the recorded ratchet and runtime revision.",
    retirementCondition: "The MCP transport natively exposes a browser monitoring surface.",
    environment: "Node test runner",
    evidencePaths: ["test/monitor.test.ts"],
    tags: ["monitor", "runtime"],
  });

  const server = createMonitorServer(new KnowledgeRatchetRuntime(config));
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  context.after(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await fs.rm(root, { recursive: true, force: true });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const status = await getJson(`${baseUrl}/api/status`);
  const list = await getJson(`${baseUrl}/api/ratchets`);
  const detail = await getJson(`${baseUrl}/api/ratchets/${recorded.record.id}`);
  const page = await fetch(baseUrl).then((response) => response.text());
  const scriptResponse = await fetch(`${baseUrl}/app.js`);
  const dateFormatResponse = await fetch(`${baseUrl}/date-format.js`);
  const selectionStateResponse = await fetch(`${baseUrl}/selection-state.js`);

  assert.equal(status.state, "ready");
  assert.equal(status.server.transport, "stdio");
  assert.equal(status.catalog.ratchets, 1);
  assert.equal(status.store.publicationMode, "automatic");
  assert.equal(status.drafts.total, 0);
  assert.equal("migrationQueue" in status, false);
  assert.equal(list.ratchets.length, 1);
  assert.equal(list.ratchets[0].id, recorded.record.id);
  assert.equal(list.ratchets[0].scope, "project");
  assert.deepEqual(detail.ratchet.tags, ["monitor", "runtime"]);
  assert.deepEqual(detail.ratchet.evidencePaths, ["test/monitor.test.ts"]);
  assert.match(page, /What the system knows now/);
  assert.match(page, /<option value="project">Project<\/option>/);
  assert.doesNotMatch(page, /<option value="repository">/);
  assert.match(page, /app\.js\?v=0\.3\.0/);
  assert.equal(scriptResponse.headers.get("cache-control"), "no-cache");
  assert.equal(dateFormatResponse.status, 200);
  assert.equal(selectionStateResponse.status, 200);
});

test("keeps the portal available when managed record files are incomplete", async (context) => {
  const root = await fs.mkdtemp(join(tmpdir(), "ratchet-monitor-invalid-records-"));
  const config = testConfig(root);
  const entriesRoot = join(config.storeRoot, "entries");
  await fs.mkdir(entriesRoot, { recursive: true });
  const incompleteRecord = (id: string): string => [
    "schema_version: 1",
    `id: ${id}`,
    "title: Incomplete managed record",
    "status: active",
    "scope:",
    "  level: global",
    "trigger: A managed record is missing required schema fields.",
    "procedure: Exclude the incomplete record from the runtime catalog.",
    "verification:",
    "  evidence: The portal remains available when invalid records are present.",
    "  verified_at: 2026-08-09",
    "retirement_condition: The managed record schema no longer requires complete records.",
    "",
  ].join("\n");
  await Promise.all([
    fs.writeFile(join(entriesRoot, "kr-incomplete-a.yaml"), incompleteRecord("kr-incomplete-a")),
    fs.writeFile(join(entriesRoot, "kr-incomplete-b.yaml"), incompleteRecord("kr-incomplete-b")),
  ]);

  const server = createMonitorServer(new KnowledgeRatchetRuntime(config));
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  context.after(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await fs.rm(root, { recursive: true, force: true });
  });

  const address = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${address.port}/api/ratchets`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ratchets: [] });
});

test("excludes managed records with impossible calendar dates", async (context) => {
  const root = await fs.mkdtemp(join(tmpdir(), "ratchet-monitor-invalid-dates-"));
  const config = testConfig(root);
  const entriesRoot = join(config.storeRoot, "entries");
  await fs.mkdir(entriesRoot, { recursive: true });
  const record = (id: string, verifiedAt: string, createdAt: string): string => [
    "schema_version: 1",
    `id: ${id}`,
    "title: Invalid managed record date",
    "status: active",
    "scope:",
    "  level: global",
    "trigger: A managed record contains an impossible calendar date.",
    "procedure: Exclude records whose dates cannot exist on the calendar.",
    "verification:",
    "  evidence: The invalid date is exercised through the portal API.",
    `  verified_at: ${verifiedAt}`,
    "evidence_paths: []",
    "retirement_condition: The schema no longer contains calendar dates.",
    "tags: []",
    `created_at: ${createdAt}`,
    `updated_at: ${createdAt}`,
    "",
  ].join("\n");
  await Promise.all([
    fs.writeFile(
      join(entriesRoot, "kr-aaaaaaaaaaaaaaaa.yaml"),
      record("kr-aaaaaaaaaaaaaaaa", "2026-02-31", "2026-02-28T00:00:00.000Z"),
    ),
    fs.writeFile(
      join(entriesRoot, "kr-bbbbbbbbbbbbbbbb.yaml"),
      record("kr-bbbbbbbbbbbbbbbb", "2026-02-28", "2026-02-31T00:00:00.000Z"),
    ),
  ]);

  const server = createMonitorServer(new KnowledgeRatchetRuntime(config));
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  context.after(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await fs.rm(root, { recursive: true, force: true });
  });

  const address = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${address.port}/api/ratchets`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ratchets: [] });
});

const getJson = async (url: string): Promise<any> => {
  const response = await fetch(url);
  assert.equal(response.status, 200);
  return response.json();
};

const testConfig = (root: string): CatalogConfig => {
  return {
    storeRoot: join(root, "knowledge"),
    autoPublish: false,
    publicationMode: "automatic",
    publishBranch: "main",
    maxFileBytes: 100_000,
  };
};

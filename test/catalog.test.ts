import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Catalog } from "../src/catalog.js";
import { defaultConfig, type CatalogConfig } from "../src/config.js";
import { ManagedRatchetStore } from "../src/store.js";

test("the default catalog stays local and Git sync requires explicit opt-in", (context) => {
  const original = process.env;
  const env = { ...original };
  delete env.KNOWLEDGE_RATCHET_STORE_ROOT;
  delete env.KNOWLEDGE_RATCHET_AUTO_PUBLISH;
  process.env = env;
  context.after(() => { process.env = original; });
  assert.equal(defaultConfig().storeRoot, join(homedir(), ".knowledge-ratchet", "knowledge"));
  assert.equal(defaultConfig().autoPublish, false);
  env.KNOWLEDGE_RATCHET_AUTO_PUBLISH = "true";
  assert.equal(defaultConfig().autoPublish, true);
});

test("indexes only managed ratchets", async (context) => {
  const root = await fs.mkdtemp(join(tmpdir(), "ratchet-catalog-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = testConfig(root);
  const homeDir = join(root, "home");
  const reposRoot = join(homeDir, "source", "repos");
  const fieldnotesRoot = join(reposRoot, "sample-notes");

  await fs.mkdir(join(homeDir, ".claude", "rules"), { recursive: true });
  await fs.mkdir(join(reposRoot, "sample-plugin"), { recursive: true });
  await fs.mkdir(join(fieldnotesRoot, "project_cards"), { recursive: true });
  await fs.writeFile(join(homeDir, ".claude", "rules", "npm.md"), "# Legacy npm rule\n");
  await fs.writeFile(join(reposRoot, "sample-plugin", "CONTEXT.md"), "# Solver\n\nProject context.\n");
  await fs.writeFile(
    join(fieldnotesRoot, "project_cards", "sample-plugin.yaml"),
    "project: sample-plugin\nbinding_rules:\n  - Never call RhinoCommon from worker threads\n",
  );

  const store = new ManagedRatchetStore(config);
  const saved = await store.record({
    title: "Launch Rhino through the registered helper",
    scope: "project",
    project: "sample-plugin",
    trigger: "An agent needs to launch Rhino for plug-in automation.",
    procedure: "Invoke the registered Rhino helper instead of probing executable paths.",
    verification: "The helper launched Rhino and reached the expected plugin state.",
    retirementCondition: "Rhino exposes a stable headless launch interface for the plugin.",
  });

  const catalog = await Catalog.build(config);

  assert.equal(catalog.ratchets.length, 1);
  assert.equal(catalog.ratchets[0]?.id, saved.record.id);
  assert.equal(catalog.ratchets[0]?.title, saved.record.title);
  assert.equal(catalog.stats.ratchets, 1);
  assert.deepEqual(catalog.stats.byScope, { project: 1 });
});

const testConfig = (root: string): CatalogConfig => {
  return {
    storeRoot: join(root, "knowledge"),
    autoPublish: false,
    publicationMode: "automatic",
    publishBranch: "main",
    maxFileBytes: 100_000,
  };
};

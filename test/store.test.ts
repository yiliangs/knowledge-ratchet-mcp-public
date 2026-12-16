import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Catalog } from "../src/catalog.js";
import type { CatalogConfig } from "../src/config.js";
import { ManagedRatchetStore } from "../src/store.js";

test("records one managed ratchet idempotently and makes it catalog-searchable", async (context) => {
  const root = await fs.mkdtemp(join(tmpdir(), "ratchet-store-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = testConfig(root);
  const store = new ManagedRatchetStore(config);
  const input = {
    title: "Publish npm from the package directory",
    scope: "global" as const,
    trigger: "An npm publish command references a relative tarball.",
    procedure: "Change into the package directory, publish the tarball, then verify npm view.",
    verification: "Published a prepared tarball and confirmed its live registry version.",
    retirementCondition: "npm resolves relative publish artifacts independently of cwd.",
    environment: "Windows 11, npm 11",
    evidencePaths: ["publish.log"],
    tags: ["npm", "release"],
  };

  const first = await store.record(input);
  const second = await store.record(input);
  const catalog = await Catalog.build(config);
  const managed = catalog.ratchets[0];

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(first.record.id, second.record.id);
  assert.equal(managed?.id, first.record.id);
  assert.equal(managed?.uri, `ratchet://record/${first.record.id}`);
  assert.equal(managed?.title, input.title);
  assert.equal(managed?.procedure, input.procedure);
  assert.equal(managed?.source.path, first.path);
});

test("requires project and subsystem identifiers for narrowed scopes", async (context) => {
  const root = await fs.mkdtemp(join(tmpdir(), "ratchet-store-validation-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new ManagedRatchetStore(testConfig(root));

  await assert.rejects(
    store.record({
      title: "Scoped procedure",
      scope: "subsystem",
      trigger: "A scoped issue occurs.",
      procedure: "Use the scoped procedure.",
      verification: "The scoped procedure was run successfully.",
      retirementCondition: "The subsystem is removed.",
    }),
    /requires a project slug/,
  );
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

import assert from "node:assert/strict";
import test from "node:test";
import type { Ratchet } from "../src/model.js";
import { findConflictCandidates, listStaleRatchets, searchRatchets } from "../src/search.js";

test("project-scoped search prefers the relevant verified procedure", () => {
  const ratchets = [
    ratchet("global", "Publish npm package", "Change into the package directory before npm publish."),
    ratchet("other", "Unrelated Rhino rule", "Launch Rhino from its registered plugin worktree.", "other"),
  ];

  const results = searchRatchets(ratchets, {
    query: "npm publish relative tarball",
    project: "sample-plugin",
  });

  assert.equal(results.length, 1);
  assert.equal(results[0]!.ratchet.title, "Publish npm package");
});

test("multi-term search rejects a ratchet matching only one generic term", () => {
  const ratchets = [
    ratchet(
      "monitor",
      "Launch the monitor persistently",
      "Run npm monitor:start so the process survives the initiating agent turn.",
    ),
  ];

  const results = searchRatchets(ratchets, {
    query: "npm publish relative tarball",
  });

  assert.deepEqual(results, []);
});

test("stale listing reports expired verification", () => {
  const expired = { ...ratchet("expired", "Expired", "Old rule."), lastVerified: "2020-01-01" };
  const stale = listStaleRatchets([expired], 180);

  assert.equal(stale.length, 1);
  assert.equal(stale[0]?.reason, "verification_expired");
});

test("stale listing accepts a verification date followed by environment text", () => {
  const current = {
    ...ratchet("current", "Current", "Recently verified rule."),
    lastVerified: new Date().toISOString().slice(0, 10) + " on Windows 11",
  };

  assert.deepEqual(listStaleRatchets([current], 180), []);
});

test("conflict finder labels similar opposite-polarity ratchets for review", () => {
  const left = ratchet(
    "left",
    "Rhino threading",
    "Never call RhinoCommon geometry allocators from Parallel.ForEach on worker threads.",
  );
  const right = ratchet(
    "right",
    "Rhino threading alternative",
    "Always call RhinoCommon geometry allocators from Parallel.ForEach on worker threads.",
  );

  const conflicts = findConflictCandidates([left, right], undefined, 0.2);

  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]!.relation, "possible_conflict");
});

const ratchet = (id: string, title: string, content: string, project?: string): Ratchet => ({
  id,
  uri: `ratchet://record/${id}`,
  title,
  description: content,
  status: "active",
  scope: project ? "project" : "global",
  ...(project ? { project } : {}),
  content,
  trigger: content,
  procedure: content,
  verification: "Verified by test.",
  lastVerified: new Date().toISOString().slice(0, 10),
  evidencePaths: [],
  retirementCondition: "The mechanism no longer applies.",
  tags: [],
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  source: {
    path: `C:\\ratchets\\${id}.yaml`,
    relativePath: `${id}.yaml`,
    startLine: 1,
    endLine: 1,
    modifiedAt: new Date(0).toISOString(),
  },
});

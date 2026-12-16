import { statSync } from "node:fs";
import { promises as fs } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import type { CatalogConfig } from "./config.js";
import type { CatalogStats, Ratchet } from "./model.js";
import { isManagedRecord, managedRecordToMarkdown } from "./store.js";

export class Catalog {
  private readonly byId: Map<string, Ratchet>;

  private constructor(
    readonly ratchets: Ratchet[],
    readonly stats: CatalogStats,
  ) {
    this.byId = new Map(ratchets.map((ratchet) => [ratchet.id, ratchet]));
  }

  static async build(config: CatalogConfig): Promise<Catalog> {
    const entriesRoot = join(config.storeRoot, "entries");
    const ratchets: Ratchet[] = [];

    for (const path of await managedEntryPaths(entriesRoot)) {
      const raw = await readText(path, config.maxFileBytes);
      if (!raw) continue;

      let value: unknown;
      try {
        value = parseYaml(raw);
      } catch {
        continue;
      }
      if (!isManagedRecord(value)) continue;

      ratchets.push({
        id: value.id,
        uri: `ratchet://record/${value.id}`,
        title: value.title,
        description: value.trigger,
        status: value.status,
        scope: value.scope.level,
        ...(value.scope.project ? { project: value.scope.project } : {}),
        ...(value.scope.subsystem ? { subsystem: value.scope.subsystem } : {}),
        content: managedRecordToMarkdown(value),
        source: {
          path: resolve(path),
          relativePath: relative(config.storeRoot, path),
          startLine: 1,
          endLine: raw.replace(/\r\n/g, "\n").split("\n").length,
          modifiedAt: fileModifiedAt(path),
        },
        trigger: value.trigger,
        procedure: value.procedure,
        ...(value.known_failure ? { knownFailure: value.known_failure } : {}),
        verification: value.verification.evidence,
        lastVerified: value.verification.verified_at,
        ...(value.verification.environment ? { environment: value.verification.environment } : {}),
        evidencePaths: value.evidence_paths,
        retirementCondition: value.retirement_condition,
        tags: value.tags,
        createdAt: value.created_at,
        updatedAt: value.updated_at,
      });
    }

    ratchets.sort((left, right) => left.source.path.localeCompare(right.source.path));
    return new Catalog(ratchets, buildStats(ratchets));
  }

  get(id: string): Ratchet | undefined {
    return this.byId.get(id);
  }
}

const managedEntryPaths = async (root: string): Promise<string[]> => {
  try {
    return (await fs.readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".yaml"))
      .map((entry) => join(root, entry.name));
  } catch {
    return [];
  }
};

const readText = async (path: string, maxBytes: number): Promise<string | undefined> => {
  try {
    const stat = await fs.stat(path);
    if (stat.size > maxBytes) return undefined;
    return await fs.readFile(path, "utf8");
  } catch {
    return undefined;
  }
};

const fileModifiedAt = (path: string): string => {
  try {
    return statSync(path).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
};

const buildStats = (ratchets: Ratchet[]): CatalogStats => {
  const byScope: Record<string, number> = {};
  const byProject: Record<string, number> = {};
  for (const ratchet of ratchets) {
    byScope[ratchet.scope] = (byScope[ratchet.scope] ?? 0) + 1;
    if (ratchet.project) {
      byProject[ratchet.project] = (byProject[ratchet.project] ?? 0) + 1;
    }
  }
  return { ratchets: ratchets.length, byScope, byProject, scannedAt: new Date().toISOString() };
};

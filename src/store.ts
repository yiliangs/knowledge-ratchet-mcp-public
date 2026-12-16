import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { CatalogConfig } from "./config.js";

const execFileAsync = promisify(execFile);
const SCHEMA_VERSION = 1;
const DRAFT_SCHEMA_VERSION = 1;
const LOCK_STALE_MS = 120_000;
const PENDING_PUBLICATION_REF = "refs/knowledge-ratchet/pending-publication";

export type ManagedScope = "global" | "project" | "subsystem" | "machine";

export interface ManagedRatchetInput {
  title: string;
  scope: ManagedScope;
  trigger: string;
  procedure: string;
  verification: string;
  retirementCondition: string;
  project?: string;
  subsystem?: string;
  knownFailure?: string;
  environment?: string;
  evidencePaths?: string[];
  tags?: string[];
}

export interface ManagedRatchetRecord {
  schema_version: number;
  id: string;
  title: string;
  status: "active";
  scope: {
    level: ManagedScope;
    project?: string;
    subsystem?: string;
  };
  trigger: string;
  procedure: string;
  known_failure?: string;
  verification: {
    evidence: string;
    verified_at: string;
    environment?: string;
  };
  evidence_paths: string[];
  retirement_condition: string;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface RecordResult {
  record: ManagedRatchetRecord;
  path: string;
  created: boolean;
  published: boolean;
  publicationError?: string;
}

export type RatchetDraftStatus = "pending" | "approved" | "dismissed";

export interface ManagedRatchetDraftRecord {
  schema_version: number;
  id: string;
  status: RatchetDraftStatus;
  title: string;
  scope: {
    level: ManagedScope;
    project?: string;
    subsystem?: string;
  };
  trigger: string;
  procedure: string;
  known_failure?: string;
  verification: {
    evidence: string;
    environment?: string;
  };
  evidence_paths: string[];
  retirement_condition: string;
  tags: string[];
  canonical_ratchet_id?: string;
  review_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface DraftResult {
  draft: ManagedRatchetDraftRecord;
  path: string;
  created: boolean;
  published: boolean;
  publicationError?: string;
}

export interface DraftReviewResult {
  draft: ManagedRatchetDraftRecord;
  path: string;
  ratchet?: ManagedRatchetRecord;
  ratchetPath?: string;
  published: boolean;
  publicationError?: string;
}

export class ManagedRatchetStore {
  private readonly entriesRoot: string;
  private readonly draftsRoot: string;
  private readonly lockPath: string;
  private readonly repositoryRoot: string;

  constructor(private readonly config: CatalogConfig) {
    this.entriesRoot = join(config.storeRoot, "entries");
    this.draftsRoot = join(config.storeRoot, "drafts");
    this.lockPath = join(config.storeRoot, ".write.lock");
    this.repositoryRoot = dirname(config.storeRoot);
  }

  idFor(input: ManagedRatchetInput): string {
    validateInput(input);
    return recordId(normalizeInput(input));
  }

  async draft(input: ManagedRatchetInput): Promise<DraftResult> {
    validateInput(input);
    const normalized = normalizeInput(input);
    const id = draftId(normalized);
    const path = join(this.draftsRoot, `${id}.yaml`);

    return this.withWriteLock(async () => {
      if (this.config.autoPublish) {
        await assertSafePublishBase(
          this.repositoryRoot,
          this.config.storeRoot,
          this.config.publishBranch,
        );
      }
      const now = new Date().toISOString();
      const existing = await this.readDraft(path);
      const draft = existing ?? toDraft(id, normalized, now);
      const created = !existing;
      if (created) await this.writeDraftRecord(path, draft);

      if (!this.config.autoPublish) {
        return { draft, path, created, published: false };
      }

      try {
        await publishEntries(
          this.repositoryRoot,
          this.config.publishBranch,
          [path],
          `stage ratchet draft: ${draft.title.replace(/[\r\n]+/g, " ").slice(0, 48)}`,
        );
        return { draft, path, created, published: true };
      } catch (error) {
        return {
          draft,
          path,
          created,
          published: false,
          publicationError: errorMessage(error),
        };
      }
    });
  }

  async drafts(status?: RatchetDraftStatus): Promise<ManagedRatchetDraftRecord[]> {
    let entries;
    try {
      entries = await fs.readdir(this.draftsRoot, { withFileTypes: true });
    } catch {
      return [];
    }

    const drafts: ManagedRatchetDraftRecord[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".yaml")) continue;
      const draft = await this.readDraft(join(this.draftsRoot, entry.name));
      if (draft && (!status || draft.status === status)) drafts.push(draft);
    }
    return drafts.sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  }

  async getDraft(id: string): Promise<ManagedRatchetDraftRecord | undefined> {
    validateDraftId(id);
    return this.readDraft(join(this.draftsRoot, `${id}.yaml`));
  }

  async reviewDraft(
    id: string,
    action: "approve" | "dismiss" | "reopen",
    reason?: string,
  ): Promise<DraftReviewResult> {
    validateDraftId(id);
    if (action === "dismiss" && !reason?.trim()) {
      throw new Error("Dismissing a ratchet draft requires a reason.");
    }

    return this.withWriteLock(async () => {
      if (this.config.autoPublish) {
        await assertSafePublishBase(
          this.repositoryRoot,
          this.config.storeRoot,
          this.config.publishBranch,
        );
      }
      const path = join(this.draftsRoot, `${id}.yaml`);
      const existing = await this.readDraft(path);
      if (!existing) throw new Error(`Unknown ratchet draft: ${id}`);

      const now = new Date().toISOString();
      let draft: ManagedRatchetDraftRecord;
      let ratchet: ManagedRatchetRecord | undefined;
      let ratchetPath: string | undefined;
      const publicationPaths = [path];

      if (action === "approve") {
        if (existing.status === "dismissed") {
          throw new Error(`Ratchet draft ${id} is dismissed; reopen it before approval.`);
        }
        const input = draftToInput(existing);
        const canonicalId = recordId(input);
        ratchetPath = join(this.entriesRoot, `${canonicalId}.yaml`);
        ratchet = await this.read(ratchetPath) ?? toRecord(canonicalId, input, now);
        await fs.mkdir(this.entriesRoot, { recursive: true });
        await writeAtomic(ratchetPath, stringifyYaml(ratchet, { lineWidth: 0 }));
        publicationPaths.push(ratchetPath);
        draft = {
          ...existing,
          status: "approved",
          canonical_ratchet_id: ratchet.id,
          updated_at: now,
        };
      } else if (action === "dismiss") {
        if (existing.status === "approved") {
          throw new Error(`Ratchet draft ${id} is already approved and cannot be dismissed.`);
        }
        draft = {
          ...existing,
          status: "dismissed",
          review_reason: reason!.trim(),
          updated_at: now,
        };
      } else {
        if (existing.status !== "dismissed") {
          throw new Error(`Only a dismissed ratchet draft can be reopened.`);
        }
        const { review_reason: _reviewReason, ...reopened } = existing;
        draft = { ...reopened, status: "pending", updated_at: now };
      }

      await this.writeDraftRecord(path, draft);
      if (!this.config.autoPublish) {
        return {
          draft,
          path,
          ...(ratchet ? { ratchet } : {}),
          ...(ratchetPath ? { ratchetPath } : {}),
          published: false,
        };
      }

      try {
        await publishEntries(
          this.repositoryRoot,
          this.config.publishBranch,
          publicationPaths,
          `${action} ratchet draft: ${draft.title.replace(/[\r\n]+/g, " ").slice(0, 48)}`,
        );
        return {
          draft,
          path,
          ...(ratchet ? { ratchet } : {}),
          ...(ratchetPath ? { ratchetPath } : {}),
          published: true,
        };
      } catch (error) {
        return {
          draft,
          path,
          ...(ratchet ? { ratchet } : {}),
          ...(ratchetPath ? { ratchetPath } : {}),
          published: false,
          publicationError: errorMessage(error),
        };
      }
    });
  }

  async record(input: ManagedRatchetInput): Promise<RecordResult> {
    validateInput(input);
    const normalized = normalizeInput(input);
    const id = recordId(normalized);
    const path = join(this.entriesRoot, `${id}.yaml`);

    return this.withWriteLock(async () => {
      if (this.config.autoPublish) {
        await assertSafePublishBase(
          this.repositoryRoot,
          this.config.storeRoot,
          this.config.publishBranch,
        );
      }
      const now = new Date().toISOString();
      const existing = await this.read(path);
      const record = existing ?? toRecord(id, normalized, now);
      const created = !existing;
      if (created) {
        await fs.mkdir(this.entriesRoot, { recursive: true });
        await writeAtomic(path, stringifyYaml(record, { lineWidth: 0 }));
      }

      if (!this.config.autoPublish) {
        return { record, path, created, published: false };
      }

      try {
        await publishEntries(
          this.repositoryRoot,
          this.config.publishBranch,
          [path],
          `record ratchet: ${record.title.replace(/[\r\n]+/g, " ").slice(0, 52)}`,
        );
        return { record, path, created, published: true };
      } catch (error) {
        return {
          record,
          path,
          created,
          published: false,
          publicationError: errorMessage(error),
        };
      }
    });
  }

  async revision(): Promise<string> {
    let latest = 0;
    let count = 0;
    for (const root of [this.entriesRoot, this.draftsRoot]) {
      let entries;
      try {
        entries = await fs.readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".yaml")) continue;
        count += 1;
        try {
          const stat = await fs.stat(join(root, entry.name));
          latest = Math.max(latest, stat.mtimeMs);
        } catch {
          // A concurrent atomic rename can briefly invalidate an entry.
        }
      }
    }
    return `${count}:${latest}`;
  }

  private async read(path: string): Promise<ManagedRatchetRecord | undefined> {
    try {
      const value = parseYaml(await fs.readFile(path, "utf8"));
      return isManagedRecord(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private async readDraft(path: string): Promise<ManagedRatchetDraftRecord | undefined> {
    try {
      const value = parseYaml(await fs.readFile(path, "utf8"));
      return isManagedDraft(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeDraftRecord(path: string, draft: ManagedRatchetDraftRecord): Promise<void> {
    await fs.mkdir(this.draftsRoot, { recursive: true });
    await writeAtomic(path, stringifyYaml(draft, { lineWidth: 0 }));
  }

  private async withWriteLock<T>(action: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.config.storeRoot, { recursive: true });
    let handle;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      try {
        handle = await fs.open(this.lockPath, "wx");
        break;
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
        await removeStaleLock(this.lockPath);
        await delay(50);
      }
    }
    if (!handle) {
      throw new Error("Timed out waiting for the managed ratchet write lock.");
    }

    try {
      return await action();
    } finally {
      await handle.close();
      await fs.unlink(this.lockPath).catch(() => undefined);
    }
  }
}

export const isManagedRecord = (value: unknown): value is ManagedRatchetRecord => {
  if (!isObject(value)) return false;
  const record = value as Record<string, unknown>;
  const scope = isObject(record.scope) ? record.scope : undefined;
  const verification = isObject(record.verification) ? record.verification : undefined;
  const scopeLevel = scope?.level;
  return (
    record.schema_version === SCHEMA_VERSION &&
    isMatchingString(record.id, /^kr-[a-f0-9]{16}$/) &&
    isNonEmptyString(record.title) &&
    record.status === "active" &&
    isManagedScope(scopeLevel) &&
    hasRequiredScopeContext(scopeLevel, scope) &&
    hasOptionalString(scope, "project") &&
    hasOptionalString(scope, "subsystem") &&
    isNonEmptyString(record.trigger) &&
    isNonEmptyString(record.procedure) &&
    hasOptionalString(record, "known_failure") &&
    isNonEmptyString(verification?.evidence) &&
    isCalendarDate(verification?.verified_at) &&
    hasOptionalString(verification, "environment") &&
    isStringArray(record.evidence_paths) &&
    isNonEmptyString(record.retirement_condition) &&
    isStringArray(record.tags) &&
    isIsoTimestamp(record.created_at) &&
    isIsoTimestamp(record.updated_at)
  );
};

export const isManagedDraft = (value: unknown): value is ManagedRatchetDraftRecord => {
  if (!isObject(value)) return false;
  const record = value as Record<string, unknown>;
  const scope = isObject(record.scope) ? record.scope : undefined;
  const verification = isObject(record.verification) ? record.verification : undefined;
  const scopeLevel = scope?.level;
  return (
    record.schema_version === DRAFT_SCHEMA_VERSION &&
    isMatchingString(record.id, /^rd-[a-f0-9]{16}$/) &&
    new Set(["pending", "approved", "dismissed"]).has(String(record.status)) &&
    isNonEmptyString(record.title) &&
    isManagedScope(scopeLevel) &&
    hasRequiredScopeContext(scopeLevel, scope) &&
    hasOptionalString(scope, "project") &&
    hasOptionalString(scope, "subsystem") &&
    isNonEmptyString(record.trigger) &&
    isNonEmptyString(record.procedure) &&
    hasOptionalString(record, "known_failure") &&
    isNonEmptyString(verification?.evidence) &&
    hasOptionalString(verification, "environment") &&
    isStringArray(record.evidence_paths) &&
    isNonEmptyString(record.retirement_condition) &&
    isStringArray(record.tags) &&
    hasOptionalMatchingString(record, "canonical_ratchet_id", /^kr-[a-f0-9]{16}$/) &&
    hasOptionalString(record, "review_reason") &&
    isIsoTimestamp(record.created_at) &&
    isIsoTimestamp(record.updated_at)
  );
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isMatchingString = (value: unknown, pattern: RegExp): value is string =>
  typeof value === "string" && pattern.test(value);

const isManagedScope = (value: unknown): value is ManagedScope =>
  value === "global" || value === "project" || value === "subsystem" || value === "machine";

const hasRequiredScopeContext = (
  scope: ManagedScope,
  value: Record<string, unknown> | undefined,
): boolean =>
  value !== undefined &&
  (scope !== "project" && scope !== "subsystem" || isNonEmptyString(value.project)) &&
  (scope !== "subsystem" || isNonEmptyString(value.subsystem));

const hasOptionalString = (value: Record<string, unknown> | undefined, key: string): boolean =>
  value !== undefined && (value[key] === undefined || isNonEmptyString(value[key]));

const hasOptionalMatchingString = (
  value: Record<string, unknown>,
  key: string,
  pattern: RegExp,
): boolean => value[key] === undefined || isMatchingString(value[key], pattern);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isNonEmptyString);

const isCalendarDate = (value: unknown): value is string => {
  if (!isMatchingString(value, /^\d{4}-\d{2}-\d{2}$/)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
};

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(Date.parse(value)).toISOString() === value;

export const managedRecordToMarkdown = (record: ManagedRatchetRecord): string =>
  [
    `# ${record.title}`,
    "",
    "## Trigger",
    record.trigger,
    "",
    "## Procedure",
    record.procedure,
    ...(record.known_failure ? ["", "## Known failure mode", record.known_failure] : []),
    "",
    "## Verification",
    record.verification.evidence,
    ...(record.verification.environment
      ? [`Environment: ${record.verification.environment}`]
      : []),
    "",
    `**Last verified:** ${record.verification.verified_at}`,
    `**Retirement condition:** ${record.retirement_condition}`,
  ].join("\n");

const validateInput = (input: ManagedRatchetInput): void => {
  if (
    (input.scope === "project" || input.scope === "subsystem") &&
    !input.project?.trim()
  ) {
    throw new Error(`Scope ${input.scope} requires a project slug.`);
  }
  if (input.scope === "subsystem" && !input.subsystem?.trim()) {
    throw new Error("Subsystem scope requires a subsystem name or path.");
  }
};

const validateDraftId = (id: string): void => {
  if (!/^rd-[a-f0-9]{16}$/.test(id)) {
    throw new Error(`Invalid ratchet draft id: ${id}`);
  }
};

const normalizeInput = (input: ManagedRatchetInput): ManagedRatchetInput => ({
  title: input.title.trim(),
  scope: input.scope,
  trigger: input.trigger.trim(),
  procedure: input.procedure.trim(),
  verification: input.verification.trim(),
  retirementCondition: input.retirementCondition.trim(),
  ...(input.project?.trim() ? { project: input.project.trim() } : {}),
  ...(input.subsystem?.trim() ? { subsystem: input.subsystem.trim() } : {}),
  ...(input.knownFailure?.trim() ? { knownFailure: input.knownFailure.trim() } : {}),
  ...(input.environment?.trim() ? { environment: input.environment.trim() } : {}),
  evidencePaths: [...new Set((input.evidencePaths ?? []).map((item) => item.trim()).filter(Boolean))],
  tags: [...new Set((input.tags ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean))],
});

const toRecord = (
  id: string,
  input: ManagedRatchetInput,
  now: string,
): ManagedRatchetRecord => ({
  schema_version: SCHEMA_VERSION,
  id,
  title: input.title,
  status: "active",
  scope: {
    level: input.scope,
    ...(input.project ? { project: input.project } : {}),
    ...(input.subsystem ? { subsystem: input.subsystem } : {}),
  },
  trigger: input.trigger,
  procedure: input.procedure,
  ...(input.knownFailure ? { known_failure: input.knownFailure } : {}),
  verification: {
    evidence: input.verification,
    verified_at: now.slice(0, 10),
    ...(input.environment ? { environment: input.environment } : {}),
  },
  evidence_paths: input.evidencePaths ?? [],
  retirement_condition: input.retirementCondition,
  tags: input.tags ?? [],
  created_at: now,
  updated_at: now,
});

const toDraft = (
  id: string,
  input: ManagedRatchetInput,
  now: string,
): ManagedRatchetDraftRecord => ({
  schema_version: DRAFT_SCHEMA_VERSION,
  id,
  status: "pending",
  title: input.title,
  scope: {
    level: input.scope,
    ...(input.project ? { project: input.project } : {}),
    ...(input.subsystem ? { subsystem: input.subsystem } : {}),
  },
  trigger: input.trigger,
  procedure: input.procedure,
  ...(input.knownFailure ? { known_failure: input.knownFailure } : {}),
  verification: {
    evidence: input.verification,
    ...(input.environment ? { environment: input.environment } : {}),
  },
  evidence_paths: input.evidencePaths ?? [],
  retirement_condition: input.retirementCondition,
  tags: input.tags ?? [],
  created_at: now,
  updated_at: now,
});

const draftToInput = (draft: ManagedRatchetDraftRecord): ManagedRatchetInput => ({
  title: draft.title,
  scope: draft.scope.level,
  trigger: draft.trigger,
  procedure: draft.procedure,
  verification: draft.verification.evidence,
  retirementCondition: draft.retirement_condition,
  ...(draft.scope.project ? { project: draft.scope.project } : {}),
  ...(draft.scope.subsystem ? { subsystem: draft.scope.subsystem } : {}),
  ...(draft.known_failure ? { knownFailure: draft.known_failure } : {}),
  ...(draft.verification.environment ? { environment: draft.verification.environment } : {}),
  evidencePaths: draft.evidence_paths,
  tags: draft.tags,
});

const recordId = (input: ManagedRatchetInput): string => {
  const identity = [
    input.scope,
    input.project ?? "",
    input.subsystem ?? "",
    input.trigger,
    input.procedure,
  ]
    .join("\n")
    .toLowerCase();
  return `kr-${createHash("sha256").update(identity).digest("hex").slice(0, 16)}`;
};

const draftId = (input: ManagedRatchetInput): string =>
  recordId(input).replace(/^kr-/, "rd-");

const writeAtomic = async (path: string, content: string): Promise<void> => {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, content, { encoding: "utf8", flag: "wx" });
  try {
    await fs.rename(temporary, path);
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
};

const publishEntries = async (
  repositoryRoot: string,
  publishBranch: string,
  paths: string[],
  subject: string,
): Promise<void> => {
  await runGit(repositoryRoot, ["rev-parse", "--is-inside-work-tree"]);
  const relativePaths = paths.map((path) => relative(repositoryRoot, path));
  await runGit(repositoryRoot, ["add", "--", ...relativePaths]);
  const staged = await runGit(repositoryRoot, ["diff", "--cached", "--name-only", "--", ...relativePaths]);
  if (staged.stdout.trim()) {
    await runGit(repositoryRoot, ["commit", "-m", subject, "--", ...relativePaths]);
    const committedHead = (await runGit(repositoryRoot, ["rev-parse", "HEAD"])).stdout.trim();
    await runGit(repositoryRoot, ["update-ref", PENDING_PUBLICATION_REF, committedHead]);
  }
  await runGit(repositoryRoot, ["push", "origin", `HEAD:${publishBranch}`]);
  await runGit(repositoryRoot, ["update-ref", "-d", PENDING_PUBLICATION_REF]).catch(() => undefined);
};

const assertSafePublishBase = async (
  repositoryRoot: string,
  storeRoot: string,
  publishBranch: string,
): Promise<void> => {
  await runGit(repositoryRoot, ["rev-parse", "--is-inside-work-tree"]);
  const branch = (await runGit(repositoryRoot, ["branch", "--show-current"])).stdout.trim();
  if (branch !== publishBranch) {
    throw new Error(
      `Managed ratchet publication requires branch ${publishBranch}; current branch is ${branch || "detached"}.`,
    );
  }

  await runGit(repositoryRoot, ["fetch", "origin", publishBranch]);
  const localHead = (await runGit(repositoryRoot, ["rev-parse", "HEAD"])).stdout.trim();
  let remoteHead: string;
  try {
    remoteHead = (
      await runGit(repositoryRoot, ["rev-parse", `refs/remotes/origin/${publishBranch}`])
    ).stdout.trim();
  } catch {
    throw new Error(
      `Missing local origin/${publishBranch} tracking ref; fetch it before recording a ratchet.`,
    );
  }
  if (localHead === remoteHead) return;

  if (
    await pendingPublicationHead(repositoryRoot) !== localHead ||
    !(await isAncestor(repositoryRoot, remoteHead, localHead)) ||
    !(await containsOnlyPendingManagedPublications(
      repositoryRoot,
      storeRoot,
      remoteHead,
      localHead,
    ))
  ) {
    throw new Error(
      `Managed ratchet publication requires HEAD to equal origin/${publishBranch}; synchronize the store repository first.`,
    );
  }
};

const pendingPublicationHead = async (repositoryRoot: string): Promise<string | undefined> => {
  try {
    return (await runGit(repositoryRoot, ["rev-parse", "--verify", PENDING_PUBLICATION_REF]))
      .stdout.trim();
  } catch {
    return undefined;
  }
};

const isAncestor = async (
  repositoryRoot: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> => {
  try {
    await runGit(repositoryRoot, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
};

const containsOnlyPendingManagedPublications = async (
  repositoryRoot: string,
  storeRoot: string,
  remoteHead: string,
  localHead: string,
): Promise<boolean> => {
  const range = `${remoteHead}..${localHead}`;
  const subjects = (await runGit(repositoryRoot, ["log", "--format=%s", range])).stdout
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  if (
    subjects.length === 0 ||
    subjects.some(
      (subject) => !/^(?:stage|record|approve|dismiss|reopen) ratchet(?: draft)?: /.test(subject),
    )
  ) {
    return false;
  }

  const managedRoots = ["entries", "drafts"].map((name) =>
    normalizeGitPath(relative(repositoryRoot, join(storeRoot, name))),
  );
  const changedPaths = (await runGit(repositoryRoot, ["log", "--format=", "--name-only", range]))
    .stdout.split(/\r?\n/)
    .map((value) => normalizeGitPath(value.trim()))
    .filter(Boolean);
  return changedPaths.length > 0 && changedPaths.every((path) =>
    managedRoots.some((root) => path.startsWith(`${root}/`) && path.toLowerCase().endsWith(".yaml")),
  );
};

const normalizeGitPath = (path: string): string => path.replace(/\\/g, "/");

const runGit = async (repositoryRoot: string, args: string[]) =>
  execFileAsync("git", ["-C", repositoryRoot, ...args], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });

const removeStaleLock = async (path: string): Promise<void> => {
  try {
    const stat = await fs.stat(path);
    if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
      await fs.unlink(path);
    }
  } catch {
    // The lock owner may have completed between the open and stat calls.
  }
};

const isAlreadyExists = (error: unknown): boolean =>
  error !== null && typeof error === "object" && "code" in error && error.code === "EEXIST";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

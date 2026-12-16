#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { Catalog } from "./catalog.js";
import { KnowledgeRatchetRuntime, SERVER_NAME, SERVER_TITLE, SERVER_VERSION } from "./runtime.js";
import type { Ratchet } from "./model.js";
import {
  findConflictCandidates,
  listStaleRatchets,
  searchRatchets,
  tokenize,
} from "./search.js";
import type { ManagedRatchetDraftRecord, ManagedRatchetInput, RatchetDraftStatus } from "./store.js";

const SERVER_INSTRUCTIONS =
  "Use ratchet_find before repeating a failed approach, doing broad environment probing, or inventing infrastructure for a problem that may already be solved. ratchet_find searches only verified managed ratchets. At task completion, call ratchet_record only when repeated friction, research, probing, correction, or new test infrastructure established a non-obvious reusable procedure with verification evidence. In review mode ratchet_record stages an atomic draft for user judgment; in automatic mode it activates the ratchet and returns a publication receipt. Do not record session synthesis, capabilities, project context, legacy project lessons, or behavior already owned by code, tests, automation, or canonical documentation. Pass the current project when known.";

const runtime = new KnowledgeRatchetRuntime();

const server = new McpServer(
  {
    name: SERVER_NAME,
    title: SERVER_TITLE,
    version: SERVER_VERSION,
    description: "Managed operational knowledge that prevents repeated discovery.",
  },
  { instructions: SERVER_INSTRUCTIONS },
);

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

server.registerTool(
  "ratchet_find",
  {
    title: "Find verified operational ratchets",
    description:
      "Search only managed, verified operational recovery knowledge before repeating costly discovery work.",
    inputSchema: {
      query: z.string().min(1).describe("Problem, error, task, tool, or procedure to find."),
      project: z.string().min(1).optional().describe("Current repository or project slug, such as sample-plugin."),
      limit: z.number().int().min(1).max(25).default(8),
    },
    annotations: readOnlyAnnotations,
  },
  async ({ query, project, limit }) => {
    const catalog = await getCatalog();
    const results = searchRatchets(catalog.ratchets, {
      query,
      ...(project ? { project } : {}),
      limit,
    });
    return resultPayload(
      results.map((result) => ({
        score: result.score,
        matchedTerms: result.matchedTerms,
        snippet: result.snippet,
        ratchet: compactRatchet(result.ratchet),
      })),
      results.length === 0
        ? "No matching verified operational ratchet was found."
        : results.map((result, index) => formatSearchResult(result, index)).join("\n\n"),
    );
  },
);

server.registerTool(
  "ratchet_get",
  {
    title: "Read one verified ratchet",
    description: "Read the complete canonical content and provenance of a ratchet returned by ratchet_find.",
    inputSchema: {
      id: z.string().min(1).describe("Ratchet id or ratchet://record/{id} URI."),
    },
    annotations: readOnlyAnnotations,
  },
  async ({ id }) => {
    const catalog = await getCatalog();
    const normalizedId = id.replace(/^ratchet:\/\/record\//, "");
    const ratchet = catalog.get(normalizedId);
    if (!ratchet) return toolError(`Unknown ratchet: ${id}`);
    return resultPayload(ratchet, formatFullRatchet(ratchet));
  },
);

server.registerTool(
  "ratchet_record",
  {
    title: "Record verified operational knowledge",
    description:
      "Validate and submit one atomic verified ratchet. Review mode stages a draft; automatic mode activates it immediately.",
    inputSchema: {
      title: z.string().min(5).max(120).describe("Short mechanism-level title."),
      scope: z.enum(["global", "project", "subsystem", "machine"]),
      project: z.string().min(1).max(100).optional(),
      subsystem: z.string().min(1).max(200).optional(),
      trigger: z.string().min(12).max(2000).describe("Observable condition that makes the ratchet relevant."),
      procedure: z.string().min(12).max(8000).describe("Minimum proven action future agents should take."),
      knownFailure: z.string().min(12).max(4000).optional(),
      verification: z.string().min(12).max(4000).describe("What was actually run or checked."),
      environment: z.string().min(2).max(500).optional(),
      evidencePaths: z.array(z.string().min(1).max(1000)).max(20).optional(),
      retirementCondition: z
        .string()
        .min(12)
        .max(2000)
        .describe("Observable condition under which this ratchet can be removed."),
      tags: z.array(z.string().min(1).max(60)).max(20).optional(),
    },
    annotations: writeAnnotations,
  },
  async ({
    title,
    scope,
    project,
    subsystem,
    trigger,
    procedure,
    knownFailure,
    verification,
    environment,
    evidencePaths,
    retirementCondition,
    tags,
  }) => {
    const input: ManagedRatchetInput = {
      title,
      scope,
      trigger,
      procedure,
      verification,
      retirementCondition,
      ...(project ? { project } : {}),
      ...(subsystem ? { subsystem } : {}),
      ...(knownFailure ? { knownFailure } : {}),
      ...(environment ? { environment } : {}),
      ...(evidencePaths ? { evidencePaths } : {}),
      ...(tags ? { tags } : {}),
    };

    let proposedId: string;
    try {
      proposedId = runtime.store.idFor(input);
    } catch (error) {
      return toolError(errorMessage(error));
    }

    const catalog = await getCatalog();
    const duplicates = potentialDuplicates(catalog.ratchets, input).filter(
      (ratchet) => !ratchet.source.path.toLowerCase().endsWith(`${proposedId}.yaml`),
    );
    if (duplicates.length > 0) {
      return {
        content: [
          {
            type: "text" as const,
            text: [
              "Ratchet was not recorded because an overlapping canonical ratchet already exists.",
              "Verify the overlap, then revise the proposed mechanism if it is materially distinct.",
              ...duplicates.map(
                (ratchet) => `${ratchet.id} | ${ratchet.title} | ${ratchet.source.path}:${ratchet.source.startLine}`,
              ),
            ].join("\n"),
          },
        ],
        structuredContent: {
          result: {
            recorded: false,
            duplicateCandidates: duplicates.map(compactRatchet),
          },
        },
        isError: true,
      };
    }

    if (runtime.config.publicationMode === "review") {
      let staged;
      try {
        staged = await runtime.store.draft(input);
      } catch (error) {
        return toolError(errorMessage(error));
      }
      if (staged.draft.status === "dismissed") {
        return {
          ...resultPayload(
            {
              recorded: false,
              staged: false,
              publicationMode: "review",
              draft: compactDraft(staged.draft),
            },
            `Ratchet draft ${staged.draft.id} is dismissed; reopen it before resubmitting.`,
          ),
          isError: true,
        };
      }
      if (staged.draft.status === "approved" && staged.draft.canonical_ratchet_id) {
        const ratchet = (await getCatalog()).get(staged.draft.canonical_ratchet_id);
        if (!ratchet) {
          return toolError(
            `Approved draft ${staged.draft.id} references a missing canonical ratchet: ${staged.draft.canonical_ratchet_id}`,
          );
        }
        return resultPayload(
          {
            recorded: true,
            staged: false,
            created: false,
            published: staged.published,
            publicationMode: "review",
            draft: compactDraft(staged.draft),
            ratchet: compactRatchet(ratchet),
          },
          [
            "RATCHET DRAFT ALREADY APPROVED",
            `Draft: ${staged.draft.id}`,
            `Canonical ratchet: ${ratchet.id}`,
            "Search visibility: immediate",
          ].join("\n"),
        );
      }
      const message = [
        staged.created ? "RATCHET DRAFT STAGED" : "RATCHET DRAFT ALREADY STAGED",
        `ID: ${staged.draft.id}`,
        `Artifact: ${staged.path}`,
        "Publication mode: review",
        "Search visibility: pending approval",
        `Published: ${staged.published}`,
        ...(staged.publicationError ? [`Publication warning: ${staged.publicationError}`] : []),
      ].join("\n");
      return {
        ...resultPayload(
          {
            recorded: false,
            staged: true,
            created: staged.created,
            published: staged.published,
            publicationMode: "review",
            ...(staged.publicationError ? { publicationError: staged.publicationError } : {}),
            draft: compactDraft(staged.draft),
          },
          message,
        ),
        ...(staged.publicationError ? { isError: true } : {}),
      };
    }

    let saved;
    try {
      saved = await runtime.store.record(input);
    } catch (error) {
      return toolError(errorMessage(error));
    }
    const refreshed = await getCatalog(true);
    const indexed = refreshed.get(saved.record.id);
    if (!indexed) {
      return toolError(`Ratchet was written but failed immediate indexing: ${saved.path}`);
    }

    const message = [
      saved.created ? "RATCHET RECORDED" : "RATCHET ALREADY RECORDED",
      `ID: ${saved.record.id}`,
      `Artifact: ${saved.path}`,
      "Publication mode: automatic",
      `Published: ${saved.published}`,
      "Search visibility: immediate",
      ...(saved.publicationError ? [`Publication warning: ${saved.publicationError}`] : []),
    ].join("\n");
    return {
      ...resultPayload(
        {
          recorded: true,
          created: saved.created,
          published: saved.published,
          publicationMode: "automatic",
          ...(saved.publicationError ? { publicationError: saved.publicationError } : {}),
          ratchet: compactRatchet(indexed),
        },
        message,
      ),
      ...(saved.publicationError ? { isError: true } : {}),
    };
  },
);

server.registerTool(
  "ratchet_list_drafts",
  {
    title: "List ratchet drafts",
    description: "List atomic ratchet drafts awaiting or carrying a user review decision.",
    inputSchema: {
      status: z.enum(["pending", "approved", "dismissed"]).default("pending"),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(100).default(25),
    },
    annotations: readOnlyAnnotations,
  },
  async ({ status, offset, limit }) => {
    const matching = await runtime.store.drafts(status as RatchetDraftStatus);
    const drafts = matching.slice(offset, offset + limit);
    return resultPayload(
      {
        status,
        total: matching.length,
        offset,
        returned: drafts.length,
        drafts: drafts.map(compactDraft),
      },
      drafts.length === 0
        ? "No matching ratchet drafts were found."
        : drafts.map(formatDraft).join("\n\n"),
    );
  },
);

server.registerTool(
  "ratchet_get_draft",
  {
    title: "Read one ratchet draft",
    description: "Read the complete proposed ratchet content and its current review state.",
    inputSchema: {
      id: z.string().regex(/^rd-[a-f0-9]{16}$/),
    },
    annotations: readOnlyAnnotations,
  },
  async ({ id }) => {
    let draft;
    try {
      draft = await runtime.store.getDraft(id);
    } catch (error) {
      return toolError(errorMessage(error));
    }
    if (!draft) return toolError(`Unknown ratchet draft: ${id}`);
    return resultPayload(draft, formatFullDraft(draft));
  },
);

server.registerTool(
  "ratchet_review_draft",
  {
    title: "Review one ratchet draft",
    description: "Approve a pending draft as canonical, dismiss it with a reason, or reopen a dismissed draft.",
    inputSchema: {
      id: z.string().regex(/^rd-[a-f0-9]{16}$/),
      action: z.enum(["approve", "dismiss", "reopen"]),
      reason: z.string().min(5).max(2000).optional(),
    },
    annotations: writeAnnotations,
  },
  async ({ id, action, reason }) => {
    if (action === "approve") {
      let pending;
      try {
        pending = await runtime.store.getDraft(id);
      } catch (error) {
        return toolError(errorMessage(error));
      }
      if (!pending) return toolError(`Unknown ratchet draft: ${id}`);
      const input = draftInput(pending);
      const proposedId = runtime.store.idFor(input);
      const duplicates = potentialDuplicates((await getCatalog()).ratchets, input).filter(
        (ratchet) => ratchet.id !== proposedId,
      );
      if (duplicates.length > 0) {
        return toolError(
          [
            "Draft was not approved because an overlapping canonical ratchet now exists.",
            ...duplicates.map((ratchet) => `${ratchet.id} | ${ratchet.title}`),
          ].join("\n"),
        );
      }
    }

    let reviewed;
    try {
      reviewed = await runtime.store.reviewDraft(id, action, reason);
    } catch (error) {
      return toolError(errorMessage(error));
    }

    let ratchet: Ratchet | undefined;
    if (reviewed.ratchet) {
      ratchet = (await getCatalog(true)).get(reviewed.ratchet.id);
      if (!ratchet) {
        return toolError(`Draft was approved but its ratchet failed immediate indexing: ${reviewed.ratchetPath}`);
      }
    }

    const message = [
      `RATCHET DRAFT ${reviewed.draft.status.toUpperCase()}`,
      `ID: ${reviewed.draft.id}`,
      ...(ratchet ? [`Canonical ratchet: ${ratchet.id}`, "Search visibility: immediate"] : []),
      `Published: ${reviewed.published}`,
      ...(reviewed.publicationError ? [`Publication warning: ${reviewed.publicationError}`] : []),
    ].join("\n");
    return {
      ...resultPayload(
        {
          reviewed: true,
          published: reviewed.published,
          draft: compactDraft(reviewed.draft),
          ...(ratchet ? { ratchet: compactRatchet(ratchet) } : {}),
          ...(reviewed.publicationError ? { publicationError: reviewed.publicationError } : {}),
        },
        message,
      ),
      ...(reviewed.publicationError ? { isError: true } : {}),
    };
  },
);

server.registerTool(
  "ratchet_list_stale",
  {
    title: "List stale ratchets",
    description: "List managed ratchets whose verification is older than the requested age.",
    inputSchema: {
      maxAgeDays: z.number().int().min(1).max(3650).default(180),
      project: z.string().min(1).optional(),
    },
    annotations: readOnlyAnnotations,
  },
  async ({ maxAgeDays, project }) => {
    const catalog = await getCatalog();
    const stale = listStaleRatchets(catalog.ratchets, maxAgeDays, project);
    return resultPayload(
      stale.map((item) => ({
        reason: item.reason,
        ...(item.ageDays === undefined ? {} : { ageDays: item.ageDays }),
        ratchet: compactRatchet(item.ratchet),
      })),
      stale.length === 0
        ? "No stale ratchets were found."
        : stale
            .map(
              (item) =>
                `${item.ratchet.id} | ${item.reason} (${item.ageDays} days) | ${item.ratchet.source.path}`,
            )
            .join("\n"),
    );
  },
);

server.registerTool(
  "ratchet_find_conflicts",
  {
    title: "Find duplicate or conflicting ratchets",
    description:
      "Find lexical near-duplicates and possible polarity conflicts among managed ratchets. Results require review.",
    inputSchema: {
      project: z.string().min(1).optional(),
      similarityThreshold: z.number().min(0.2).max(1).default(0.42),
    },
    annotations: readOnlyAnnotations,
  },
  async ({ project, similarityThreshold }) => {
    const catalog = await getCatalog();
    const conflicts = findConflictCandidates(catalog.ratchets, project, similarityThreshold);
    return resultPayload(
      conflicts.map((item) => ({
        relation: item.relation,
        similarity: item.similarity,
        sharedTerms: item.sharedTerms,
        left: compactRatchet(item.left),
        right: compactRatchet(item.right),
      })),
      conflicts.length === 0
        ? "No duplicate or conflicting ratchet candidates were found."
        : conflicts
            .map(
              (item) =>
                `${item.relation} ${item.similarity}: ${item.left.id} (${item.left.title}) <> ${item.right.id} (${item.right.title})`,
            )
            .join("\n"),
    );
  },
);

server.registerTool(
  "ratchet_catalog_status",
  {
    title: "Inspect the ratchet catalog",
    description: "Report canonical ratchet and draft counts and optionally refresh the catalog.",
    inputSchema: {
      refresh: z.boolean().default(false),
    },
    annotations: readOnlyAnnotations,
  },
  async ({ refresh }) => {
    const runtimeStatus = await runtime.status(refresh);
    const status = {
      canonical: runtimeStatus.catalog,
      drafts: runtimeStatus.drafts,
      publicationMode: runtimeStatus.store.publicationMode,
    };
    return resultPayload(status, JSON.stringify(status, null, 2));
  },
);

const compactRatchet = (ratchet: Ratchet) => ({
  id: ratchet.id,
  uri: ratchet.uri,
  title: ratchet.title,
  description: ratchet.description,
  scope: ratchet.scope,
  ...(ratchet.project ? { project: ratchet.project } : {}),
  source: ratchet.source,
  lastVerified: ratchet.lastVerified,
  retirementCondition: ratchet.retirementCondition,
});

const compactDraft = (draft: ManagedRatchetDraftRecord) => ({
  id: draft.id,
  status: draft.status,
  title: draft.title,
  scope: draft.scope.level,
  ...(draft.scope.project ? { project: draft.scope.project } : {}),
  trigger: draft.trigger,
  ...(draft.canonical_ratchet_id ? { canonicalRatchetId: draft.canonical_ratchet_id } : {}),
  ...(draft.review_reason ? { reviewReason: draft.review_reason } : {}),
  createdAt: draft.created_at,
  updatedAt: draft.updated_at,
});

const draftInput = (draft: ManagedRatchetDraftRecord): ManagedRatchetInput => ({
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

const getCatalog = async (force = false): Promise<Catalog> => {
  return runtime.getCatalog(force);
};

const potentialDuplicates = (
  ratchets: Ratchet[],
  input: ManagedRatchetInput,
): Ratchet[] => {
  const proposedTerms = new Set(tokenize(`${input.title}\n${input.trigger}\n${input.procedure}`));
  if (proposedTerms.size < 4) return [];
  return ratchets
    .filter((ratchet) => {
      if (input.scope === "global" || input.scope === "machine") {
        return ratchet.scope === input.scope || ratchet.scope === "global";
      }
      return ratchet.scope === "global" || ratchet.project?.toLowerCase() === input.project?.toLowerCase();
    })
    .map((ratchet) => {
      const terms = new Set(tokenize(`${ratchet.title}\n${ratchet.description}\n${ratchet.content}`));
      const shared = [...proposedTerms].filter((term) => terms.has(term)).length;
      return { ratchet, overlap: shared / proposedTerms.size, shared };
    })
    .filter((candidate) => candidate.shared >= 5 && candidate.overlap >= 0.72)
    .sort((left, right) => right.overlap - left.overlap)
    .slice(0, 5)
    .map((candidate) => candidate.ratchet);
};

const toolError = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const formatSearchResult = (
  result: ReturnType<typeof searchRatchets>[number],
  index: number,
): string => {
  const ratchet = result.ratchet;
  return [
    index === 0 ? "TOP RESULT" : `RESULT ${index + 1}`,
    `${ratchet.id} | ${ratchet.title} | score ${result.score}`,
    `${ratchet.source.path}:${ratchet.source.startLine}`,
    result.snippet,
  ].join("\n");
};

const formatFullRatchet = (ratchet: Ratchet): string =>
  [
    `# ${ratchet.title}`,
    `ID: ${ratchet.id}`,
    `Scope: ${ratchet.scope}${ratchet.project ? ` (${ratchet.project})` : ""}`,
    `Source: ${ratchet.source.path}:${ratchet.source.startLine}`,
    "",
    ratchet.content,
  ].join("\n");

const formatDraft = (draft: ManagedRatchetDraftRecord): string =>
  [
    `${draft.id} | ${draft.status} | ${draft.title}`,
    `${draft.scope.level}${draft.scope.project ? ` | ${draft.scope.project}` : ""}`,
    draft.trigger.replace(/\s+/g, " ").trim().slice(0, 420),
  ].join("\n");

const formatFullDraft = (draft: ManagedRatchetDraftRecord): string =>
  [
    `# ${draft.title}`,
    `ID: ${draft.id}`,
    `Status: ${draft.status}`,
    `Scope: ${draft.scope.level}${draft.scope.project ? ` (${draft.scope.project})` : ""}`,
    ...(draft.canonical_ratchet_id ? [`Canonical ratchet: ${draft.canonical_ratchet_id}`] : []),
    ...(draft.review_reason ? [`Review reason: ${draft.review_reason}`] : []),
    "",
    "## Trigger",
    draft.trigger,
    "",
    "## Procedure",
    draft.procedure,
    ...(draft.known_failure ? ["", "## Known failure mode", draft.known_failure] : []),
    "",
    "## Verification",
    draft.verification.evidence,
    "",
    `Retirement condition: ${draft.retirement_condition}`,
  ].join("\n");

const resultPayload = (structuredContent: unknown, text: string) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: { result: structuredContent },
});

const main = async (): Promise<void> => {
  const transport = new StdioServerTransport();
  await server.connect(transport);
};

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

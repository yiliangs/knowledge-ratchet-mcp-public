#!/usr/bin/env node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { promises as fs } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { Ratchet } from "./model.js";
import { KnowledgeRatchetRuntime } from "./runtime.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4747;

const staticRoutes = new Map<string, { url: URL; contentType: string }>([
  ["/", { url: new URL("../../monitor/index.html", import.meta.url), contentType: "text/html; charset=utf-8" }],
  ["/app.js", { url: new URL("../../monitor/app.js", import.meta.url), contentType: "text/javascript; charset=utf-8" }],
  ["/date-format.js", { url: new URL("../../monitor/date-format.js", import.meta.url), contentType: "text/javascript; charset=utf-8" }],
  ["/selection-state.js", { url: new URL("../../monitor/selection-state.js", import.meta.url), contentType: "text/javascript; charset=utf-8" }],
  ["/styles.css", { url: new URL("../../monitor/styles.css", import.meta.url), contentType: "text/css; charset=utf-8" }],
  ["/favicon.png", { url: new URL("../../assets/icon/light/rounded/kr-icon-light-rounded-32.png", import.meta.url), contentType: "image/png" }],
  ["/brand-mark.png", { url: new URL("../../assets/mark-transparent/kr-mark-dark-256.png", import.meta.url), contentType: "image/png" }],
]);

export const createMonitorServer = (
  runtime = new KnowledgeRatchetRuntime(),
): Server => createServer((request, response) => {
  void handleRequest(runtime, request, response);
});

const handleRequest = async (
  runtime: KnowledgeRatchetRuntime,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> => {
  try {
    const url = new URL(request.url ?? "/", "http://localhost");

    if (request.method === "GET" && url.pathname === "/api/status") {
      json(response, 200, await runtime.status(url.searchParams.get("refresh") === "true"));
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/ratchets") {
      const catalog = await runtime.getCatalog();
      const ratchets = catalog.ratchets
        .sort((left, right) => activityAt(right).localeCompare(activityAt(left)))
        .map(ratchetSummary);
      json(response, 200, { ratchets });
      return;
    }

    const ratchetMatch = url.pathname.match(/^\/api\/ratchets\/([^/]+)$/);
    if (request.method === "GET" && ratchetMatch?.[1]) {
      const id = decodeURIComponent(ratchetMatch[1]);
      const ratchet = (await runtime.getCatalog()).get(id);
      if (!ratchet) {
        json(response, 404, { error: "Ratchet not found." });
        return;
      }
      json(response, 200, { ratchet: ratchetDetail(ratchet) });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/refresh") {
      json(response, 200, await runtime.status(true));
      return;
    }

    const staticAsset = staticRoutes.get(url.pathname);
    if (request.method === "GET" && staticAsset) {
      const body = await fs.readFile(staticAsset.url);
      response.writeHead(200, {
        "Content-Type": staticAsset.contentType,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(body);
      return;
    }

    json(response, 404, { error: "Not found." });
  } catch (error) {
    json(response, 500, {
      error: error instanceof Error ? error.message : "Monitor request failed.",
    });
  }
};

const ratchetSummary = (ratchet: Ratchet) => ({
  id: ratchet.id,
  title: ratchet.title,
  description: ratchet.description,
  scope: ratchet.scope,
  project: ratchet.project ?? null,
  status: ratchet.status,
  tags: ratchet.tags,
  activityAt: activityAt(ratchet),
  verifiedAt: ratchet.lastVerified,
});

const ratchetDetail = (ratchet: Ratchet) => ({
  ...ratchetSummary(ratchet),
  uri: ratchet.uri,
  subsystem: ratchet.subsystem ?? null,
  trigger: ratchet.trigger,
  procedure: ratchet.procedure,
  knownFailure: ratchet.knownFailure ?? null,
  verification: ratchet.verification,
  environment: ratchet.environment ?? null,
  evidencePaths: ratchet.evidencePaths,
  retirementCondition: ratchet.retirementCondition,
  createdAt: ratchet.createdAt,
  updatedAt: ratchet.updatedAt,
  content: ratchet.content,
  source: ratchet.source,
});

const activityAt = (ratchet: Ratchet): string => ratchet.updatedAt;

const json = (response: ServerResponse, statusCode: number, value: unknown): void => {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(value));
};

const main = async (): Promise<void> => {
  const host = process.env.KNOWLEDGE_RATCHET_MONITOR_HOST ?? DEFAULT_HOST;
  const port = Number(process.env.KNOWLEDGE_RATCHET_MONITOR_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("KNOWLEDGE_RATCHET_MONITOR_PORT must be an integer from 1 to 65535.");
  }

  const server = createMonitorServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => resolveListen());
  });
  console.log(`Knowledge Ratchet monitor: http://${host}:${port}`);
};

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (entryPath && pathToFileURL(entryPath).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}

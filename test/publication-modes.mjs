import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scenario = process.argv[2] ?? "review";
const root = await mkdtemp(join(tmpdir(), `ratchet-publication-${scenario}-`));
const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "..", "dist", "src", "server.js");
const home = join(root, "home");
const repos = join(home, "source", "repos");
await mkdir(repos, { recursive: true });
const repository = join(repos, "knowledge-ratchet-mcp");
const storeRoot = join(repository, "knowledge");
let publicationRemote;
if (scenario === "recovery") {
  publicationRemote = join(root, "remote.git");
  execFileSync("git", ["init", "--bare", publicationRemote], { stdio: "ignore" });
  execFileSync("git", ["init", "-b", "main", repository], { stdio: "ignore" });
  runGit("config", "user.name", "Knowledge Ratchet Test");
  runGit("config", "user.email", "ratchet-test@example.invalid");
  await mkdir(storeRoot, { recursive: true });
  await writeFile(join(storeRoot, "README.md"), "# Test store\n");
  runGit("add", ".");
  runGit("commit", "-m", "initialize test store");
  runGit("remote", "add", "origin", publicationRemote);
  runGit("push", "-u", "origin", "main");
  runGit("remote", "set-url", "--push", "origin", join(root, "unavailable.git"));
}
if (scenario === "minimal") {
  const rules = join(home, ".claude", "rules");
  await mkdir(rules, { recursive: true });
  await writeFile(
    join(rules, "composite.md"),
    [
      "# Composite npm publication recovery",
      "",
      "Publish relative tarballs from their artifact directory.",
      "Verify browser-authenticated publication against the live registry.",
    ].join("\n"),
  );
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: {
    ...process.env,
    KNOWLEDGE_RATCHET_STORE_ROOT: storeRoot,
    KNOWLEDGE_RATCHET_AUTO_PUBLISH: scenario === "recovery" ? "true" : "false",
    KNOWLEDGE_RATCHET_PUBLICATION_MODE:
      scenario === "automatic" || scenario === "recovery" ? "automatic" : "review",
  },
});
const client = new Client({ name: `publication-${scenario}-test`, version: "0.1.0" });

const ratchet = {
  title: "Publish a prepared package artifact from its directory",
  scope: "global",
  trigger: "An npm publication command references a prepared relative tarball.",
  procedure: "Change into the artifact directory, publish its local tarball, then inspect the live registry.",
  verification: "The package was published from its artifact directory and retrieved from the live registry.",
  retirementCondition: "npm resolves relative publication artifacts independently of the working directory.",
};

try {
  await client.connect(transport);
  if (scenario === "review") {
    const submitted = await client.callTool({ name: "ratchet_record", arguments: ratchet });
    const draft = submitted.structuredContent?.result?.draft;
    if (submitted.isError || draft?.status !== "pending") {
      throw new Error(`Review mode did not stage a pending draft: ${JSON.stringify(submitted)}`);
    }

    const hidden = await client.callTool({
      name: "ratchet_find",
      arguments: { query: "prepared package relative tarball", limit: 5 },
    });
    if (hidden.isError || hidden.structuredContent?.result?.length !== 0) {
      throw new Error(`Pending draft leaked into canonical search: ${JSON.stringify(hidden)}`);
    }

    const drafts = await client.callTool({
      name: "ratchet_list_drafts",
      arguments: { status: "pending", limit: 10 },
    });
    if (drafts.isError || drafts.structuredContent?.result?.drafts?.length !== 1) {
      throw new Error(`Pending draft was not available for review: ${JSON.stringify(drafts)}`);
    }

    const approved = await client.callTool({
      name: "ratchet_review_draft",
      arguments: { id: draft.id, action: "approve" },
    });
    if (approved.isError || !approved.structuredContent?.result?.ratchet) {
      throw new Error(`Draft approval did not activate a ratchet: ${JSON.stringify(approved)}`);
    }

    const visible = await client.callTool({
      name: "ratchet_find",
      arguments: { query: "prepared package relative tarball", limit: 5 },
    });
    if (visible.isError || visible.structuredContent?.result?.length !== 1) {
      throw new Error(`Approved ratchet was not searchable: ${JSON.stringify(visible)}`);
    }

    const rejectedSubmission = await client.callTool({
      name: "ratchet_record",
      arguments: {
        ...ratchet,
        title: "Treat a browser login as proof of package publication",
        trigger: "An npm browser login completed before a package publication attempt.",
        procedure: "Assume the browser login proves the package was published without checking the registry.",
      },
    });
    const rejectedDraft = rejectedSubmission.structuredContent?.result?.draft;
    const dismissed = await client.callTool({
      name: "ratchet_review_draft",
      arguments: {
        id: rejectedDraft?.id,
        action: "dismiss",
        reason: "Authentication does not prove that publication completed.",
      },
    });
    if (rejectedSubmission.isError || dismissed.isError || dismissed.structuredContent?.result?.draft?.status !== "dismissed") {
      throw new Error(`Draft dismissal failed: ${JSON.stringify({ rejectedSubmission, dismissed })}`);
    }
    const reopened = await client.callTool({
      name: "ratchet_review_draft",
      arguments: { id: rejectedDraft.id, action: "reopen" },
    });
    if (reopened.isError || reopened.structuredContent?.result?.draft?.status !== "pending") {
      throw new Error(`Dismissed draft could not be reopened: ${JSON.stringify(reopened)}`);
    }
  } else if (scenario === "automatic") {
    const submitted = await client.callTool({ name: "ratchet_record", arguments: ratchet });
    const result = submitted.structuredContent?.result;
    if (
      submitted.isError ||
      result?.publicationMode !== "automatic" ||
      !result?.ratchet ||
      !submitted.content?.some((item) =>
        item.type === "text" && item.text.includes("Publication mode: automatic"))
    ) {
      throw new Error(`Automatic mode did not return an activation receipt: ${JSON.stringify(submitted)}`);
    }

    const drafts = await client.callTool({
      name: "ratchet_list_drafts",
      arguments: { status: "pending", limit: 10 },
    });
    if (drafts.isError || drafts.structuredContent?.result?.drafts?.length !== 0) {
      throw new Error(`Automatic mode left an approval draft behind: ${JSON.stringify(drafts)}`);
    }

    const visible = await client.callTool({
      name: "ratchet_find",
      arguments: { query: "prepared package relative tarball", limit: 5 },
    });
    if (visible.isError || visible.structuredContent?.result?.length !== 1) {
      throw new Error(`Automatically recorded ratchet was not searchable: ${JSON.stringify(visible)}`);
    }
  } else if (scenario === "minimal") {
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    const forbidden = [
      "ratchet_list_candidates",
      "ratchet_get_candidate",
      "ratchet_review_candidate",
    ].filter((name) => names.includes(name));
    const record = tools.tools.find((tool) => tool.name === "ratchet_record");
    const recordProperties = record?.inputSchema?.properties ?? {};
    if (forbidden.length > 0 || "candidateId" in recordProperties) {
      throw new Error(`Migration interfaces remain exposed: ${JSON.stringify({ forbidden, recordProperties })}`);
    }

    const status = await client.callTool({
      name: "ratchet_catalog_status",
      arguments: { refresh: true },
    });
    const result = status.structuredContent?.result;
    if (status.isError || "migrationQueue" in result) {
      throw new Error(`Migration inventory remains in runtime status: ${JSON.stringify(status)}`);
    }
  } else if (scenario === "recovery") {
    const failed = await client.callTool({ name: "ratchet_record", arguments: ratchet });
    if (!failed.isError || failed.structuredContent?.result?.published !== false) {
      throw new Error(`Unavailable push destination did not fail after recording: ${JSON.stringify(failed)}`);
    }

    runGit("remote", "set-url", "--push", "origin", publicationRemote);
    const retried = await client.callTool({ name: "ratchet_record", arguments: ratchet });
    if (
      retried.isError ||
      retried.structuredContent?.result?.published !== true ||
      runGit("rev-parse", "HEAD").trim() !== runGit("rev-parse", "origin/main").trim()
    ) {
      throw new Error(`Publication retry did not push the pending managed commit: ${JSON.stringify(retried)}`);
    }

    const unrelatedManagedPath = join(storeRoot, "entries", "kr-unrelated.yaml");
    await writeFile(unrelatedManagedPath, "unrelated: managed-path content\n");
    runGit("add", "knowledge/entries/kr-unrelated.yaml");
    runGit("commit", "-m", "record ratchet: unrelated managed yaml");
    const rejected = await client.callTool({
      name: "ratchet_record",
      arguments: {
        ...ratchet,
        title: "Reject unrelated local publication history",
        trigger: "The publication branch contains an unrelated local commit.",
        procedure: "Refuse to publish the unrelated local history through the managed ratchet writer.",
      },
    });
    if (!rejected.isError) {
      throw new Error(`Managed publication accepted unrelated local history: ${JSON.stringify(rejected)}`);
    }
  } else {
    throw new Error(`Unknown publication scenario: ${scenario}`);
  }
  console.log(JSON.stringify({ scenario, verified: true }));
} finally {
  await client.close();
  await rm(root, { recursive: true, force: true });
}

function runGit(...args) {
  return execFileSync("git", ["-C", repository, ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
}

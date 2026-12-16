import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface CatalogConfig {
  storeRoot: string;
  autoPublish: boolean;
  publicationMode: "review" | "automatic";
  publishBranch: string;
  maxFileBytes: number;
}

export const defaultConfig = (): CatalogConfig => {
  const storeRoot = resolve(
    process.env.KNOWLEDGE_RATCHET_STORE_ROOT ??
      join(homedir(), ".knowledge-ratchet", "knowledge"),
  );

  return {
    storeRoot,
    autoPublish: process.env.KNOWLEDGE_RATCHET_AUTO_PUBLISH === "true",
    publicationMode: publicationMode(process.env.KNOWLEDGE_RATCHET_PUBLICATION_MODE),
    publishBranch: process.env.KNOWLEDGE_RATCHET_PUBLISH_BRANCH ?? "main",
    maxFileBytes: Number(process.env.KNOWLEDGE_RATCHET_MAX_FILE_BYTES ?? 2_000_000),
  };
};

const publicationMode = (value: string | undefined): "review" | "automatic" => {
  if (!value || value === "review") return "review";
  if (value === "automatic") return "automatic";
  throw new Error("KNOWLEDGE_RATCHET_PUBLICATION_MODE must be review or automatic.");
};

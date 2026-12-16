export type RatchetScope = "global" | "project" | "subsystem" | "machine";

export interface SourceLocation {
  path: string;
  relativePath: string;
  startLine: number;
  endLine: number;
  modifiedAt: string;
}

export interface Ratchet {
  id: string;
  uri: string;
  title: string;
  description: string;
  status: "active";
  scope: RatchetScope;
  project?: string;
  subsystem?: string;
  content: string;
  source: SourceLocation;
  trigger: string;
  procedure: string;
  knownFailure?: string;
  verification: string;
  lastVerified: string;
  environment?: string;
  evidencePaths: string[];
  retirementCondition: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CatalogStats {
  ratchets: number;
  byScope: Record<string, number>;
  byProject: Record<string, number>;
  scannedAt: string;
}

export interface SearchOptions {
  query: string;
  project?: string;
  limit?: number;
}

export interface SearchResult {
  score: number;
  ratchet: Ratchet;
  snippet: string;
  matchedTerms: string[];
}

export interface StaleRatchet {
  ratchet: Ratchet;
  ageDays?: number;
  reason: "verification_expired";
}

export interface ConflictCandidate {
  left: Ratchet;
  right: Ratchet;
  similarity: number;
  relation: "near_duplicate" | "possible_conflict";
  sharedTerms: string[];
}

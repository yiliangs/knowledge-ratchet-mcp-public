import type {
  ConflictCandidate,
  Ratchet,
  SearchOptions,
  SearchResult,
  StaleRatchet,
} from "./model.js";

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "use",
  "when",
  "with",
]);

export const searchRatchets = (ratchets: Ratchet[], options: SearchOptions): SearchResult[] => {
  const query = options.query.trim().toLowerCase();
  const terms = tokenize(query);
  const project = options.project?.trim().toLowerCase();
  const documentFrequency = buildDocumentFrequency(ratchets, terms);

  const results: SearchResult[] = [];
  for (const ratchet of ratchets) {
    if (
      project &&
      ratchet.scope !== "global" &&
      ratchet.scope !== "machine" &&
      ratchet.project?.toLowerCase() !== project
    ) {
      continue;
    }

    const title = ratchet.title.toLowerCase();
    const description = ratchet.description.toLowerCase();
    const content = ratchet.content.toLowerCase();
    const matchedTerms = terms.filter(
      (term) => title.includes(term) || description.includes(term) || content.includes(term),
    );
    const minimumMatchedTerms = Math.min(2, terms.length);
    if (
      terms.length > 0 &&
      matchedTerms.length < minimumMatchedTerms &&
      !title.includes(query) &&
      !description.includes(query) &&
      !content.includes(query)
    ) {
      continue;
    }

    let score = 3;
    if (query && title.includes(query)) score += 14;
    if (query && description.includes(query)) score += 9;
    if (query && content.includes(query)) score += 6;

    for (const term of matchedTerms) {
      const idf = Math.log((ratchets.length + 1) / ((documentFrequency.get(term) ?? 0) + 1)) + 1;
      if (title.includes(term)) score += 5 * idf;
      if (description.includes(term)) score += 3 * idf;
      if (content.includes(term)) score += idf;
    }
    if (project && ratchet.project?.toLowerCase() === project) score += 8;
    if (ratchet.scope === "project") score += 2;

    results.push({
      score: round(score),
      ratchet,
      snippet: createSnippet(ratchet.content, query, terms),
      matchedTerms,
    });
  }

  return results
    .sort(
      (left, right) =>
        right.score - left.score || left.ratchet.title.localeCompare(right.ratchet.title),
    )
    .slice(0, clamp(options.limit ?? 8, 1, 25));
};

export const listStaleRatchets = (
  ratchets: Ratchet[],
  maxAgeDays: number,
  project?: string,
): StaleRatchet[] => {
  const now = Date.now();
  const normalizedProject = project?.toLowerCase();
  const result: StaleRatchet[] = [];

  for (const ratchet of ratchets) {
    if (
      normalizedProject &&
      ratchet.scope !== "global" &&
      ratchet.scope !== "machine" &&
      ratchet.project?.toLowerCase() !== normalizedProject
    ) {
      continue;
    }
    const verified = parseVerifiedDate(ratchet.lastVerified);
    if (Number.isNaN(verified)) continue;
    const ageDays = Math.floor((now - verified) / 86_400_000);
    if (ageDays > maxAgeDays) {
      result.push({ ratchet, ageDays, reason: "verification_expired" });
    }
  }

  return result.sort((left, right) => (right.ageDays ?? 0) - (left.ageDays ?? 0));
};

export const findConflictCandidates = (
  ratchets: Ratchet[],
  project?: string,
  threshold = 0.42,
): ConflictCandidate[] => {
  const normalizedProject = project?.toLowerCase();
  const candidates = ratchets.filter(
    (ratchet) =>
      !normalizedProject ||
      ratchet.scope === "global" ||
      ratchet.scope === "machine" ||
      ratchet.project?.toLowerCase() === normalizedProject,
  );
  const fingerprints = new Map(
    candidates.map((ratchet) => [ratchet.id, new Set(tokenize(ratchet.content))]),
  );
  const result: ConflictCandidate[] = [];

  for (let leftIndex = 0; leftIndex < candidates.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < candidates.length; rightIndex += 1) {
      const left = candidates[leftIndex]!;
      const right = candidates[rightIndex]!;
      const leftTerms = fingerprints.get(left.id)!;
      const rightTerms = fingerprints.get(right.id)!;
      const sharedTerms = [...leftTerms].filter((term) => rightTerms.has(term));
      if (sharedTerms.length < 4) continue;
      const unionSize = new Set([...leftTerms, ...rightTerms]).size;
      const similarity = unionSize === 0 ? 0 : sharedTerms.length / unionSize;
      if (similarity < threshold) continue;

      const relation = oppositePolarity(left.content, right.content)
        ? "possible_conflict"
        : "near_duplicate";
      result.push({ left, right, similarity: round(similarity), relation, sharedTerms });
    }
  }

  return result
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, 50);
};

export const tokenize = (value: string): string[] =>
  [...new Set(
    value
      .toLowerCase()
      .match(/[a-z0-9][a-z0-9_.+#-]*/g)
      ?.filter((term) => term.length > 1 && !STOP_WORDS.has(term)) ?? [],
  )];

const buildDocumentFrequency = (ratchets: Ratchet[], terms: string[]): Map<string, number> => {
  const frequencies = new Map<string, number>();
  for (const term of terms) {
    let count = 0;
    for (const ratchet of ratchets) {
      const haystack = `${ratchet.title}\n${ratchet.description}\n${ratchet.content}`.toLowerCase();
      if (haystack.includes(term)) count += 1;
    }
    frequencies.set(term, count);
  }
  return frequencies;
};

const createSnippet = (content: string, query: string, terms: string[]): string => {
  const normalized = content.replace(/\s+/g, " ").trim();
  const lower = normalized.toLowerCase();
  let index = query ? lower.indexOf(query) : -1;
  if (index < 0) {
    index = terms
      .map((term) => lower.indexOf(term))
      .filter((value) => value >= 0)
      .sort((a, b) => a - b)[0] ?? 0;
  }
  const start = Math.max(0, index - 100);
  const end = Math.min(normalized.length, start + 420);
  return `${start > 0 ? "..." : ""}${normalized.slice(start, end)}${end < normalized.length ? "..." : ""}`;
};

const oppositePolarity = (left: string, right: string): boolean => {
  const negative = /\b(avoid|cannot|do not|must not|never)\b/i;
  const positive = /\b(always|must|prefer|required|should)\b/i;
  const hasPositive = (value: string): boolean =>
    positive.test(value.replace(/\b(must not|do not)\b/gi, ""));
  return (negative.test(left) && hasPositive(right)) ||
    (hasPositive(left) && negative.test(right));
};

const parseVerifiedDate = (value: string): number => {
  const isoPrefix = value.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  return Date.parse(isoPrefix ?? value);
};

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

const round = (value: number): number => Math.round(value * 1000) / 1000;

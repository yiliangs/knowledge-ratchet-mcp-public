import { parse as parseYaml } from "yaml";

export interface MarkdownDocument {
  body: string;
  frontmatter: Record<string, unknown>;
  title: string;
  description: string;
}

export interface MarkdownSection {
  heading: string;
  content: string;
  startLine: number;
  endLine: number;
}

export const parseMarkdown = (raw: string, fallbackTitle: string): MarkdownDocument => {
  const normalized = raw.replace(/\r\n/g, "\n");
  let body = normalized;
  let frontmatter: Record<string, unknown> = {};

  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (match?.[1] !== undefined) {
    try {
      const value = parseYaml(match[1]);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        frontmatter = value as Record<string, unknown>;
      }
    } catch {
      frontmatter = {};
    }
    body = normalized.slice(match[0].length);
  }

  const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? fallbackTitle;
  const description =
    stringValue(frontmatter.description) ?? firstParagraph(body) ?? title;

  return { body: body.trim(), frontmatter, title, description };
};

export const splitMarkdownSections = (body: string): MarkdownSection[] => {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const headings: Array<{ index: number; heading: string }> = [];

  lines.forEach((line, index) => {
    const match = line.match(/^#{2,4}\s+(.+)$/);
    if (match?.[1]) {
      headings.push({ index, heading: match[1].trim() });
    }
  });

  if (headings.length === 0) {
    return [{ heading: "Overview", content: body.trim(), startLine: 1, endLine: lines.length }];
  }

  const sections: MarkdownSection[] = [];
  if (headings[0]!.index > 0) {
    const preamble = lines.slice(0, headings[0]!.index).join("\n").trim();
    if (preamble) {
      sections.push({
        heading: "Overview",
        content: preamble,
        startLine: 1,
        endLine: headings[0]!.index,
      });
    }
  }

  headings.forEach((heading, position) => {
    const next = headings[position + 1]?.index ?? lines.length;
    const content = lines.slice(heading.index, next).join("\n").trim();
    if (content) {
      sections.push({
        heading: heading.heading,
        content,
        startLine: heading.index + 1,
        endLine: next,
      });
    }
  });

  return sections;
};

export const getNamedSection = (body: string, heading: string): string | undefined => {
  const target = heading.toLowerCase();
  const section = splitMarkdownSections(body).find(
    (item) => item.heading.toLowerCase() === target,
  );
  if (!section) {
    return undefined;
  }
  return section.content.replace(/^#{2,4}\s+.+\n?/, "").trim() || undefined;
};

export const getMetadataLine = (body: string, label: string): string | undefined => {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = body.match(new RegExp(`^\\*\\*${escaped}:\\*\\*\\s*(.+)$`, "im"));
  return match?.[1]?.trim();
};

const stringValue = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const firstParagraph = (body: string): string | undefined =>
  body
    .split(/\n\s*\n/)
    .map((value) => value.replace(/^#+\s+.+$/gm, "").trim())
    .find((value) => value && !value.startsWith("```"));

"use client";

import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

function sanitizeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) {
    const base = "https://devcollab.invalid";
    return URL.parse(trimmed, base)?.origin === base ? trimmed : null;
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{language || "code"}</span>
        <button
          type="button"
          className="md-copy-btn"
          onClick={() => void handleCopy()}
          aria-label="Copy code block"
        >
          {copied ? (
            <>
              <Check size={11} aria-hidden="true" /> Copied
            </>
          ) : (
            <>
              <Copy size={11} aria-hidden="true" /> Copy
            </>
          )}
        </button>
      </div>
      <pre className="md-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const PATH_REF_RE = /^([a-zA-Z0-9_./-]+\.[a-zA-Z0-9_-]+)(?::(\d+)(?:-(\d+))?)?$/;

function renderInline(
  text: string,
  onOpenFileRef?: (path: string, line: number | null) => void,
): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern =
    /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\(([^)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      const inner = token.slice(1, -1);
      const refMatch = onOpenFileRef ? PATH_REF_RE.exec(inner) : null;
      if (refMatch && onOpenFileRef) {
        const refPath = refMatch[1]!;
        const refLine = refMatch[2] ? Number(refMatch[2]) : null;
        tokens.push(
          <button
            key={`c-${keyIdx++}`}
            type="button"
            className="md-file-ref"
            onClick={() => onOpenFileRef(refPath, refLine)}
          >
            {inner}
          </button>,
        );
      } else {
        tokens.push(
          <code key={`i-${keyIdx++}`} className="md-inline-code">
            {inner}
          </code>,
        );
      }
    } else if (token.startsWith("**") && token.endsWith("**")) {
      tokens.push(<strong key={`b-${keyIdx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      tokens.push(<em key={`e-${keyIdx++}`}>{token.slice(1, -1)}</em>);
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const safeUrl = sanitizeHref(match[3]);
      if (safeUrl) {
        tokens.push(
          <a
            key={`l-${keyIdx++}`}
            href={safeUrl}
            target={safeUrl.startsWith("http") ? "_blank" : undefined}
            rel={safeUrl.startsWith("http") ? "noopener noreferrer" : undefined}
            className="md-link"
          >
            {match[2]}
          </a>,
        );
      } else {
        tokens.push(match[2]);
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function isTableSeparator(line: string): boolean {
  const clean = line.trim();
  return clean.includes("|") && /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(clean);
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function MarkdownRenderer({
  content,
  onOpenFileRef,
}: {
  content: string;
  onOpenFileRef?: (path: string, line: number | null) => void;
}) {
  let normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.includes("\n") && normalized.includes("\\n")) {
    // Normalize escaped prose while preserving backslashes inside inline code.
    normalized = normalized.split(/(`[^`]*`)/).map((part, index) =>
      index % 2 ? part : part.replace(/\\r\\n|\\n/g, "\n"),
    ).join("");
  }
  const lines = normalized.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Fenced code block
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[2] ?? "";
      const closer = new RegExp(`^\\s*${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !closer.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(<CodeBlock key={`cb-${blockKey++}`} language={lang} code={codeLines.join("\n")} />);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Markdown table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1] ?? "")
    ) {
      const headers = splitTableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").includes("|") && lines[i]!.trim()) {
        rows.push(splitTableCells(lines[i]!));
        i += 1;
      }
      blocks.push(
        <div key={`tbl-${blockKey++}`} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx}>{renderInline(h, onOpenFileRef)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx}>{renderInline(row[cIdx] ?? "", onOpenFileRef)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!;
      const Tag = level === 1 ? "h3" : level === 2 ? "h4" : "h5";
      blocks.push(
        <Tag key={`h-${blockKey++}`} className="md-heading">
          {renderInline(text, onOpenFileRef)}
        </Tag>,
      );
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(\*{3,}|-{3,}|_{3,})$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${blockKey++}`} className="md-hr" />);
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith("> ")) {
        quoteLines.push(lines[i]!.trimStart().slice(2));
        i += 1;
      }
      blocks.push(
        <blockquote key={`bq-${blockKey++}`} className="md-blockquote">
          {renderInline(quoteLines.join(" "), onOpenFileRef)}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(/^\s*[-*]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${blockKey++}`} className="md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onOpenFileRef)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${blockKey++}`} className="md-list md-olist">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onOpenFileRef)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (stop before special blocks)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/.test(lines[i]!) &&
      !/^(#{1,4})\s+/.test(lines[i]!.trim()) &&
      !/^\s*[-*]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!) &&
      !lines[i]!.trimStart().startsWith("> ")
    ) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push(
        <p key={`p-${blockKey++}`} className="md-para">
          {renderInline(paraLines.join(" "), onOpenFileRef)}
        </p>,
      );
    }
  }

  return <div className="md-prose">{blocks}</div>;
}

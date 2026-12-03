import { mkdir, lstat, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PullRequestChangedFileDto } from "@devcollab/shared";
import { isSensitiveOrBlockedPath, normalizeRepoRelativePath } from "./repo-context.js";

export const DEFAULT_PATCH_LIMITS = {
  maxBytes: 250_000,
  maxFiles: 25,
  maxChangedLines: 4_000,
};

export interface ParsedPatchHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
}

export interface ParsedPatchFile {
  oldPath: string | null;
  newPath: string | null;
  status: "added" | "removed" | "modified" | "renamed";
  additions: number;
  deletions: number;
  changes: number;
  patchText: string;
  hunks: ParsedPatchHunk[];
}

export interface ValidatedPatchResult {
  rawPatch: string;
  files: ParsedPatchFile[];
  changedFiles: PullRequestChangedFileDto[];
  filesChangedCount: number;
  additionsCount: number;
  deletionsCount: number;
}

export interface AgentStructuredEditHunk {
  oldText: string;
  newText: string;
}

export interface AgentStructuredFileOp {
  action: "modify" | "create" | "delete" | "rename";
  path: string;
  previousPath?: string;
  edits?: AgentStructuredEditHunk[];
  content?: string;
}

export class PatchValidationError extends Error {
  constructor(
    message: string,
    public readonly securityViolation = false,
  ) {
    super(message);
    this.name = "PatchValidationError";
  }
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;

function stripGitPrefix(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "/dev/null") return "/dev/null";
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2);
  }
  return trimmed;
}

function validateSafePatchPath(rawPath: string | null): string {
  if (!rawPath) {
    throw new PatchValidationError("Patch section is missing a target file path.");
  }
  const normalized = normalizeRepoRelativePath(rawPath);
  if (!normalized) {
    throw new PatchValidationError(`Rejected unsafe or invalid path in patch: ${rawPath}`, true);
  }
  if (isSensitiveOrBlockedPath(normalized, true)) {
    throw new PatchValidationError(
      `Rejected modification to restricted path in patch: ${normalized}`,
      true,
    );
  }
  return normalized;
}

function splitDiffSections(normalizedPatch: string): string[] {
  const lines = normalizedPatch.split("\n");
  const sections: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    const startsNewDiffGit = line.startsWith("diff --git ");
    const startsBareFileHeader =
      !normalizedPatch.includes("diff --git ") &&
      line.startsWith("--- ") &&
      current.some((entry) => entry.startsWith("@@ "));

    if ((startsNewDiffGit || startsBareFileHeader) && current.length > 0) {
      sections.push(current.join("\n"));
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    sections.push(current.join("\n"));
  }
  return sections.filter((section) => section.trim().length > 0);
}

function parseSection(section: string): ParsedPatchFile {
  const lines = section.split("\n");
  let oldPathRaw: string | null = null;
  let newPathRaw: string | null = null;
  let explicitNewFile = false;
  let explicitDeletedFile = false;
  let renameFrom: string | null = null;
  let renameTo: string | null = null;

  for (const line of lines) {
    if (line.startsWith("GIT binary patch") || line.startsWith("Binary files ")) {
      throw new PatchValidationError("Binary diffs are not permitted in AI proposals.", true);
    }
    if (/^(new|deleted|old)?\s*file mode 120000/.test(line) || /\s120000$/.test(line)) {
      throw new PatchValidationError("Symlink mode changes (120000) are not permitted.", true);
    }
    if (line.startsWith("diff --git ")) {
      const rest = line.slice("diff --git ".length).trim();
      const parts = rest.split(/\s+/);
      if (parts.length === 2 && parts[0]?.startsWith("a/") && parts[1]?.startsWith("b/")) {
        oldPathRaw = parts[0].slice(2);
        newPathRaw = parts[1].slice(2);
      }
    } else if (line.startsWith("new file mode ")) {
      explicitNewFile = true;
    } else if (line.startsWith("deleted file mode ")) {
      explicitDeletedFile = true;
    } else if (line.startsWith("rename from ")) {
      renameFrom = line.slice("rename from ".length).trim();
    } else if (line.startsWith("rename to ")) {
      renameTo = line.slice("rename to ".length).trim();
    } else if (line.startsWith("--- ")) {
      oldPathRaw = stripGitPrefix(line.slice(4));
    } else if (line.startsWith("+++ ")) {
      newPathRaw = stripGitPrefix(line.slice(4));
    }
  }

  const hunks: ParsedPatchHunk[] = [];
  const hunkTextLines: string[] = [];
  let additions = 0;
  let deletions = 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.startsWith("@@ ")) {
      i += 1;
      continue;
    }
    const match = HUNK_HEADER_RE.exec(line);
    if (!match) {
      throw new PatchValidationError(`Malformed unified diff hunk header: ${line}`);
    }
    const oldStart = Number(match[1]);
    const oldCount = match[2] === undefined ? 1 : Number(match[2]);
    const newStart = Number(match[3]);
    const newCount = match[4] === undefined ? 1 : Number(match[4]);

    hunkTextLines.push(line);
    const body: string[] = [];
    let observedOld = 0;
    let observedNew = 0;
    i += 1;

    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (current.startsWith("@@ ") || current.startsWith("diff --git ")) {
        break;
      }
      if (current === "\\ No newline at end of file") {
        i += 1;
        continue;
      }
      if (current.startsWith("+")) {
        additions += 1;
        observedNew += 1;
        body.push(current);
        hunkTextLines.push(current);
        i += 1;
      } else if (current.startsWith("-")) {
        deletions += 1;
        observedOld += 1;
        body.push(current);
        hunkTextLines.push(current);
        i += 1;
      } else if (current.startsWith(" ")) {
        observedOld += 1;
        observedNew += 1;
        body.push(current);
        hunkTextLines.push(current);
        i += 1;
      } else if (current === "" && i === lines.length - 1) {
        // Trailing newline artifact at end of section
        i += 1;
      } else {
        throw new PatchValidationError(`Unexpected line inside diff hunk: ${current}`);
      }
    }

    if (observedOld !== oldCount || observedNew !== newCount) {
      throw new PatchValidationError(
        `Hunk line count mismatch (expected -${oldCount},+${newCount}, got -${observedOld},+${observedNew}).`,
      );
    }

    hunks.push({ oldStart, oldCount, newStart, newCount, lines: body });
  }

  const isAdded = explicitNewFile || oldPathRaw === "/dev/null";
  const isRemoved = explicitDeletedFile || newPathRaw === "/dev/null";
  const isRenamed = Boolean(renameFrom && renameTo);

  if (hunks.length === 0 && !isRenamed) {
    throw new PatchValidationError("Patch file section contains no diff hunks.");
  }

  if (isAdded && isRemoved) {
    throw new PatchValidationError("Patch file cannot simultaneously be added and deleted.");
  }

  let status: ParsedPatchFile["status"];
  let oldPath: string | null = null;
  let newPath: string | null = null;

  if (isAdded) {
    status = "added";
    newPath = validateSafePatchPath(newPathRaw);
  } else if (isRemoved) {
    status = "removed";
    oldPath = validateSafePatchPath(oldPathRaw);
  } else if (isRenamed) {
    status = "renamed";
    oldPath = validateSafePatchPath(renameFrom);
    newPath = validateSafePatchPath(renameTo);
  } else {
    status = "modified";
    oldPath = validateSafePatchPath(oldPathRaw);
    newPath = validateSafePatchPath(newPathRaw);
    if (oldPath !== newPath) {
      status = "renamed";
    }
  }

  const patchText = hunkTextLines.join("\n");

  return {
    oldPath,
    newPath,
    status,
    additions,
    deletions,
    changes: additions + deletions,
    patchText,
    hunks,
  };
}

export function validateAndParseUnifiedDiff(
  rawPatchInput: string,
  limits = DEFAULT_PATCH_LIMITS,
): ValidatedPatchResult {
  if (typeof rawPatchInput !== "string") {
    throw new PatchValidationError("Generated patch must be a string.");
  }

  const rawPatch = rawPatchInput.replace(/\r\n/g, "\n").trim();
  if (!rawPatch) {
    throw new PatchValidationError("Generated patch is empty.");
  }
  if (rawPatch.includes("\0")) {
    throw new PatchValidationError("Patch contains NUL bytes.");
  }
  if (Buffer.byteLength(rawPatch, "utf8") > limits.maxBytes) {
    throw new PatchValidationError(
      `Generated patch exceeds maximum allowed size (${limits.maxBytes} bytes).`,
    );
  }

  const sections = splitDiffSections(rawPatch);
  if (sections.length === 0) {
    throw new PatchValidationError("Patch does not contain any valid unified diff sections.");
  }
  if (sections.length > limits.maxFiles) {
    throw new PatchValidationError(
      `Patch touches ${sections.length} files, exceeding the ${limits.maxFiles}-file safety limit.`,
    );
  }

  const files: ParsedPatchFile[] = [];
  const seenTargets = new Set<string>();
  let totalChangedLines = 0;
  let additionsCount = 0;
  let deletionsCount = 0;

  for (const section of sections) {
    const parsed = parseSection(section);
    const primaryTarget = parsed.newPath ?? parsed.oldPath ?? "";
    if (seenTargets.has(primaryTarget)) {
      throw new PatchValidationError(`Duplicate patch section for path: ${primaryTarget}`);
    }
    seenTargets.add(primaryTarget);
    totalChangedLines += parsed.changes;
    additionsCount += parsed.additions;
    deletionsCount += parsed.deletions;
    files.push(parsed);
  }

  if (totalChangedLines > limits.maxChangedLines) {
    throw new PatchValidationError(
      `Patch changes ${totalChangedLines} lines, exceeding the ${limits.maxChangedLines}-line safety limit.`,
    );
  }

  const changedFiles: PullRequestChangedFileDto[] = files.map((file) => {
    const filename = file.newPath ?? file.oldPath ?? "unknown";
    const lineCount = file.patchText ? file.patchText.split("\n").length : 0;
    return {
      sha: null,
      filename,
      previousFilename:
        file.status === "renamed" && file.oldPath && file.oldPath !== filename ? file.oldPath : null,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
      patch: file.patchText || null,
      isBinary: false,
      isTruncated: false,
      isLarge: lineCount > 400,
      lineCount,
      blobUrl: null,
    };
  });

  return {
    rawPatch,
    files,
    changedFiles,
    filesChangedCount: files.length,
    additionsCount,
    deletionsCount,
  };
}

async function resolveContainedFilePath(rootDir: string, relPath: string): Promise<string> {
  const realRoot = await realpath(rootDir);
  const candidate = path.resolve(realRoot, relPath);
  if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) {
    throw new PatchValidationError(`Path escapes repository workspace: ${relPath}`);
  }
  return candidate;
}

async function assertNoSymlinkSegments(rootDir: string, relPath: string): Promise<void> {
  const parts = relPath.split("/").filter(Boolean);
  let cursor = rootDir;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    try {
      const stat = await lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new PatchValidationError(`Symlink encountered in patch target path: ${relPath}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw error;
    }
  }
}

function applyHunksToLines(originalLines: string[], hunks: ParsedPatchHunk[], targetPath: string): string {
  const result = [...originalLines];
  let offset = 0;

  for (const hunk of hunks) {
    const startIdx = Math.max(0, hunk.oldStart - 1 + offset);
    let cursor = startIdx;

    for (const diffLine of hunk.lines) {
      const prefix = diffLine[0];
      const text = diffLine.slice(1);
      if (prefix === " ") {
        if (result[cursor] !== text) {
          throw new PatchValidationError(
            `Context mismatch while applying patch to ${targetPath} near line ${hunk.oldStart}.`,
          );
        }
        cursor += 1;
      } else if (prefix === "-") {
        if (result[cursor] !== text) {
          throw new PatchValidationError(
            `Deletion mismatch while applying patch to ${targetPath} near line ${hunk.oldStart}.`,
          );
        }
        result.splice(cursor, 1);
        offset -= 1;
      } else if (prefix === "+") {
        result.splice(cursor, 0, text);
        cursor += 1;
        offset += 1;
      }
    }
  }

  return `${result.join("\n")}\n`.replace(/\n\n$/, "\n");
}

export async function applyValidatedPatchToDirectory(
  workDir: string,
  validated: ValidatedPatchResult,
): Promise<void> {
  for (const file of validated.files) {
    if (file.status === "added" && file.newPath) {
      const target = await resolveContainedFilePath(workDir, file.newPath);
      await assertNoSymlinkSegments(workDir, file.newPath);
      await mkdir(path.dirname(target), { recursive: true });
      const content = applyHunksToLines([], file.hunks, file.newPath);
      await writeFile(target, content, "utf8");
      continue;
    }

    if (file.status === "removed" && file.oldPath) {
      const target = await resolveContainedFilePath(workDir, file.oldPath);
      await assertNoSymlinkSegments(workDir, file.oldPath);
      await rm(target, { force: true });
      continue;
    }

    if (file.status === "renamed" && file.oldPath && file.newPath) {
      const src = await resolveContainedFilePath(workDir, file.oldPath);
      const dest = await resolveContainedFilePath(workDir, file.newPath);
      await assertNoSymlinkSegments(workDir, file.oldPath);
      await assertNoSymlinkSegments(workDir, file.newPath);
      const raw = await readFile(src, "utf8");
      const baseLines = raw.replace(/\r\n/g, "\n").split("\n");
      if (baseLines[baseLines.length - 1] === "") baseLines.pop();
      const updated =
        file.hunks.length > 0 ? applyHunksToLines(baseLines, file.hunks, file.newPath) : raw;
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, updated, "utf8");
      if (src !== dest) {
        await rm(src, { force: true });
      }
      continue;
    }

    if (file.status === "modified" && file.newPath) {
      const target = await resolveContainedFilePath(workDir, file.newPath);
      await assertNoSymlinkSegments(workDir, file.newPath);
      const raw = await readFile(target, "utf8");
      const usesCrlf = raw.includes("\r\n");
      const baseLines = raw.replace(/\r\n/g, "\n").split("\n");
      if (baseLines[baseLines.length - 1] === "") baseLines.pop();
      const updated = applyHunksToLines(baseLines, file.hunks, file.newPath);
      const finalText = usesCrlf ? updated.replace(/\n/g, "\r\n") : updated;
      await writeFile(target, finalText, "utf8");
    }
  }
}

function splitTextToLines(raw: string): string[] {
  const lf = raw.replace(/\r\n/g, "\n");
  if (!lf) return [];
  const lines = lf.split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

type DiffOp = { kind: "eq" | "del" | "add"; line: string; oldIdx: number; newIdx: number };

function computeLineDiffOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const m = oldLines.length;
  const n = newLines.length;
  // Fall back to common prefix/suffix window if combined DP table would exceed ~4M cells
  if (m * n > 4_000_000) {
    let prefix = 0;
    while (prefix < m && prefix < n && oldLines[prefix] === newLines[prefix]) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < m - prefix &&
      suffix < n - prefix &&
      oldLines[m - 1 - suffix] === newLines[n - 1 - suffix]
    ) {
      suffix += 1;
    }
    const ops: DiffOp[] = [];
    for (let i = 0; i < prefix; i += 1) ops.push({ kind: "eq", line: oldLines[i]!, oldIdx: i, newIdx: i });
    for (let i = prefix; i < m - suffix; i += 1) ops.push({ kind: "del", line: oldLines[i]!, oldIdx: i, newIdx: prefix });
    for (let j = prefix; j < n - suffix; j += 1) ops.push({ kind: "add", line: newLines[j]!, oldIdx: m - suffix, newIdx: j });
    for (let s = 0; s < suffix; s += 1) {
      ops.push({ kind: "eq", line: oldLines[m - suffix + s]!, oldIdx: m - suffix + s, newIdx: n - suffix + s });
    }
    return ops;
  }

  const dp = new Int32Array((m + 1) * (n + 1));
  const width = n + 1;
  for (let i = m - 1; i >= 0; i -= 1) {
    const rowOffset = i * width;
    const nextRowOffset = (i + 1) * width;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
      } else {
        const down = dp[nextRowOffset + j]!;
        const right = dp[rowOffset + j + 1]!;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: "eq", line: oldLines[i]!, oldIdx: i, newIdx: j });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
      ops.push({ kind: "del", line: oldLines[i]!, oldIdx: i, newIdx: j });
      i += 1;
    } else {
      ops.push({ kind: "add", line: newLines[j]!, oldIdx: i, newIdx: j });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ kind: "del", line: oldLines[i]!, oldIdx: i, newIdx: j });
    i += 1;
  }
  while (j < n) {
    ops.push({ kind: "add", line: newLines[j]!, oldIdx: i, newIdx: j });
    j += 1;
  }
  return ops;
}

export function generateCanonicalUnifiedDiff(input: {
  oldPath: string | null;
  newPath: string | null;
  originalText: string | null;
  updatedText: string | null;
  isRename?: boolean;
}): string {
  const isAdd = input.oldPath === null && input.newPath !== null;
  const isDel = input.newPath === null && input.oldPath !== null;
  const oldLines = input.originalText === null ? [] : splitTextToLines(input.originalText);
  const newLines = input.updatedText === null ? [] : splitTextToLines(input.updatedText);

  const aPath = input.oldPath ?? input.newPath!;
  const bPath = input.newPath ?? input.oldPath!;

  const headerLines: string[] = [`diff --git a/${aPath} b/${bPath}`];
  if (isAdd) {
    headerLines.push("new file mode 100644", "--- /dev/null", `+++ b/${bPath}`);
  } else if (isDel) {
    headerLines.push("deleted file mode 100644", `--- a/${aPath}`, "+++ /dev/null");
  } else {
    if (input.isRename && aPath !== bPath) {
      headerLines.push(`rename from ${aPath}`, `rename to ${bPath}`);
    }
    headerLines.push(`--- a/${aPath}`, `+++ b/${bPath}`);
  }

  const ops = computeLineDiffOps(oldLines, newLines);
  const changedIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.kind !== "eq") changedIndices.push(idx);
  }
  if (changedIndices.length === 0 && !input.isRename) {
    return "";
  }
  if (changedIndices.length === 0 && input.isRename) {
    return `${headerLines.join("\n")}\n@@ -0,0 +0,0 @@`;
  }

  const contextLines = 3;
  const groups: Array<{ start: number; end: number }> = [];
  for (const chIdx of changedIndices) {
    const start = Math.max(0, chIdx - contextLines);
    const end = Math.min(ops.length - 1, chIdx + contextLines);
    const last = groups[groups.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      groups.push({ start, end });
    }
  }

  const hunkLines: string[] = [];
  for (const group of groups) {
    let oldCount = 0;
    let newCount = 0;
    let oldStart = 0;
    let newStart = 0;
    let setStart = false;
    const body: string[] = [];

    for (let k = group.start; k <= group.end; k += 1) {
      const op = ops[k]!;
      if (!setStart) {
        oldStart = op.oldIdx + 1;
        newStart = op.newIdx + 1;
        setStart = true;
      }
      if (op.kind === "eq") {
        oldCount += 1;
        newCount += 1;
        body.push(` ${op.line}`);
      } else if (op.kind === "del") {
        oldCount += 1;
        body.push(`-${op.line}`);
      } else {
        newCount += 1;
        body.push(`+${op.line}`);
      }
    }

    if (oldCount === 0) oldStart = Math.max(0, oldStart - 1);
    if (newCount === 0) newStart = Math.max(0, newStart - 1);

    hunkLines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...body);
  }

  return `${[...headerLines, ...hunkLines].join("\n")}\n`;
}

function applyStructuredEditsToText(
  originalText: string,
  edits: AgentStructuredEditHunk[],
  targetPath: string,
): string {
  let working = originalText.replace(/\r\n/g, "\n");
  for (let i = 0; i < edits.length; i += 1) {
    const oldNorm = edits[i]!.oldText.replace(/\r\n/g, "\n");
    const newNorm = edits[i]!.newText.replace(/\r\n/g, "\n");
    if (!oldNorm) {
      throw new PatchValidationError(`Edit #${i + 1} on ${targetPath} has empty search text.`);
    }
    const firstIdx = working.indexOf(oldNorm);
    if (firstIdx !== -1) {
      const secondIdx = working.indexOf(oldNorm, firstIdx + Math.max(1, oldNorm.length));
      if (secondIdx !== -1) {
        throw new PatchValidationError(
          `Edit #${i + 1} on ${targetPath} matches multiple locations; include more surrounding context lines.`,
        );
      }
      working = `${working.slice(0, firstIdx)}${newNorm}${working.slice(firstIdx + oldNorm.length)}`;
      continue;
    }

    // Fallback: line-trimmed match ONLY when it identifies one unique block
    const origLines = working.split("\n");
    const searchLines = oldNorm.replace(/\n$/, "").split("\n");
    const matchedStarts: number[] = [];
    for (let start = 0; start <= origLines.length - searchLines.length; start += 1) {
      let ok = true;
      for (let offset = 0; offset < searchLines.length; offset += 1) {
        if (origLines[start + offset]!.trimEnd() !== searchLines[offset]!.trimEnd()) {
          ok = false;
          break;
        }
      }
      if (ok) matchedStarts.push(start);
    }
    if (matchedStarts.length !== 1) {
      throw new PatchValidationError(
        `Edit #${i + 1} search block could not be matched cleanly in ${targetPath}.`,
      );
    }
    const startLine = matchedStarts[0]!;
    const replaceLines = newNorm.endsWith("\n") ? newNorm.slice(0, -1).split("\n") : newNorm.split("\n");
    origLines.splice(startLine, searchLines.length, ...replaceLines);
    working = origLines.join("\n");
  }
  return working;
}

export async function synthesizeUnifiedDiffFromOperations(
  workDir: string,
  operations: AgentStructuredFileOp[],
  limits = DEFAULT_PATCH_LIMITS,
): Promise<ValidatedPatchResult> {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new PatchValidationError("Structured implementation contains no file operations.");
  }
  if (operations.length > limits.maxFiles) {
    throw new PatchValidationError(
      `Implementation touches ${operations.length} files, exceeding the ${limits.maxFiles}-file limit.`,
    );
  }

  const seenPaths = new Set<string>();
  const diffSections: string[] = [];

  for (const op of operations) {
    const cleanPath = validateSafePatchPath(op.path);
    if (seenPaths.has(cleanPath)) {
      throw new PatchValidationError(`Duplicate operation for file: ${cleanPath}`);
    }
    seenPaths.add(cleanPath);

    if (op.action === "create") {
      if (typeof op.content !== "string") {
        throw new PatchValidationError(`Created file ${cleanPath} is missing content.`);
      }
      if (op.content.includes("\0")) {
        throw new PatchValidationError(`Created file ${cleanPath} contains NUL bytes.`, true);
      }
      const absTarget = await resolveContainedFilePath(workDir, cleanPath);
      await assertNoSymlinkSegments(workDir, cleanPath);
      const exists = await lstat(absTarget)
        .then(() => true)
        .catch(() => false);
      if (exists) {
        throw new PatchValidationError(`Cannot create ${cleanPath}: file already exists.`);
      }
      const section = generateCanonicalUnifiedDiff({
        oldPath: null,
        newPath: cleanPath,
        originalText: null,
        updatedText: op.content,
      });
      if (section) diffSections.push(section);
      continue;
    }

    if (op.action === "delete") {
      const absTarget = await resolveContainedFilePath(workDir, cleanPath);
      await assertNoSymlinkSegments(workDir, cleanPath);
      const originalText = await readFile(absTarget, "utf8").catch(() => null);
      if (originalText === null) {
        throw new PatchValidationError(`Cannot delete ${cleanPath}: file does not exist.`);
      }
      const section = generateCanonicalUnifiedDiff({
        oldPath: cleanPath,
        newPath: null,
        originalText,
        updatedText: null,
      });
      if (section) diffSections.push(section);
      continue;
    }

    if (op.action === "rename") {
      const prevClean = validateSafePatchPath(op.previousPath ?? null);
      if (prevClean !== cleanPath && seenPaths.has(prevClean)) {
        throw new PatchValidationError(`Duplicate operation referencing path: ${prevClean}`);
      }
      const absPrev = await resolveContainedFilePath(workDir, prevClean);
      await resolveContainedFilePath(workDir, cleanPath);
      await assertNoSymlinkSegments(workDir, prevClean);
      await assertNoSymlinkSegments(workDir, cleanPath);
      const originalText = await readFile(absPrev, "utf8").catch(() => null);
      if (originalText === null) {
        throw new PatchValidationError(`Cannot rename ${prevClean}: source file does not exist.`);
      }
      const updatedText =
        Array.isArray(op.edits) && op.edits.length > 0
          ? applyStructuredEditsToText(originalText, op.edits, prevClean)
          : typeof op.content === "string"
            ? op.content
            : originalText;
      const section = generateCanonicalUnifiedDiff({
        oldPath: prevClean,
        newPath: cleanPath,
        originalText,
        updatedText,
        isRename: true,
      });
      if (section) diffSections.push(section);
      continue;
    }

    // action === "modify"
    const absTarget = await resolveContainedFilePath(workDir, cleanPath);
    await assertNoSymlinkSegments(workDir, cleanPath);
    const originalText = await readFile(absTarget, "utf8").catch(() => null);
    if (originalText === null) {
      throw new PatchValidationError(`Target file does not exist for modification: ${cleanPath}`);
    }
    if (originalText.includes("\0")) {
      throw new PatchValidationError(`Refused to modify binary file: ${cleanPath}`, true);
    }

    let updatedText: string;
    if (Array.isArray(op.edits) && op.edits.length > 0) {
      updatedText = applyStructuredEditsToText(originalText, op.edits, cleanPath);
    } else if (typeof op.content === "string") {
      if (op.content.includes("\0")) {
        throw new PatchValidationError(`Updated content for ${cleanPath} contains NUL bytes.`, true);
      }
      updatedText = op.content;
    } else {
      throw new PatchValidationError(`Modification for ${cleanPath} must specify edits or content.`);
    }

    const section = generateCanonicalUnifiedDiff({
      oldPath: cleanPath,
      newPath: cleanPath,
      originalText,
      updatedText,
    });
    if (!section) {
      throw new PatchValidationError(`Modification for ${cleanPath} produced no line changes.`);
    }
    diffSections.push(section);
  }

  const combinedPatch = diffSections.join("\n").trim();
  if (!combinedPatch) {
    throw new PatchValidationError("Structured operations resulted in an empty patch.");
  }
  return validateAndParseUnifiedDiff(combinedPatch, limits);
}

function findSequenceMatch(
  haystack: string[],
  needle: string[],
  hintZeroIdx: number,
): number {
  if (needle.length === 0) return Math.max(0, Math.min(hintZeroIdx, haystack.length));
  if (
    hintZeroIdx >= 0 &&
    hintZeroIdx + needle.length <= haystack.length &&
    needle.every((line, off) => haystack[hintZeroIdx + off] === line)
  ) {
    return hintZeroIdx;
  }

  const matches: number[] = [];
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let ok = true;
    for (let off = 0; off < needle.length; off += 1) {
      if (haystack[start + off] !== needle[off]) {
        ok = false;
        break;
      }
    }
    if (ok) matches.push(start);
  }
  if (matches.length === 0) {
    // Retry with trailing whitespace tolerance if exact match failed
    for (let start = 0; start <= haystack.length - needle.length; start += 1) {
      let ok = true;
      for (let off = 0; off < needle.length; off += 1) {
        if (haystack[start + off]!.trimEnd() !== needle[off]!.trimEnd()) {
          ok = false;
          break;
        }
      }
      if (ok) matches.push(start);
    }
  }
  if (matches.length === 0) return -1;
  if (matches.length === 1) return matches[0]!;
  // Choose closest occurrence to LLM's approximate start line
  return matches.reduce((best, curr) =>
    Math.abs(curr - hintZeroIdx) < Math.abs(best - hintZeroIdx) ? curr : best,
  );
}

function extractRawHunksFromSection(section: string): {
  oldPathRaw: string | null;
  newPathRaw: string | null;
  explicitNewFile: boolean;
  explicitDeletedFile: boolean;
  renameFrom: string | null;
  renameTo: string | null;
  hunks: Array<{ oldStart: number; lines: string[] }>;
} {
  const lines = section.split("\n");
  let oldPathRaw: string | null = null;
  let newPathRaw: string | null = null;
  let explicitNewFile = false;
  let explicitDeletedFile = false;
  let renameFrom: string | null = null;
  let renameTo: string | null = null;

  for (const line of lines) {
    if (line.startsWith("GIT binary patch") || line.startsWith("Binary files ")) {
      throw new PatchValidationError("Binary diffs are not permitted in AI proposals.", true);
    }
    if (/^(new|deleted|old)?\s*file mode 120000/.test(line) || /\s120000$/.test(line)) {
      throw new PatchValidationError("Symlink mode changes (120000) are not permitted.", true);
    }
    if (line.startsWith("diff --git ")) {
      const rest = line.slice("diff --git ".length).trim();
      const parts = rest.split(/\s+/);
      if (parts.length === 2 && parts[0]?.startsWith("a/") && parts[1]?.startsWith("b/")) {
        oldPathRaw = parts[0].slice(2);
        newPathRaw = parts[1].slice(2);
      }
    } else if (line.startsWith("new file mode ")) explicitNewFile = true;
    else if (line.startsWith("deleted file mode ")) explicitDeletedFile = true;
    else if (line.startsWith("rename from ")) renameFrom = line.slice("rename from ".length).trim();
    else if (line.startsWith("rename to ")) renameTo = line.slice("rename to ".length).trim();
    else if (line.startsWith("--- ")) oldPathRaw = stripGitPrefix(line.slice(4));
    else if (line.startsWith("+++ ")) newPathRaw = stripGitPrefix(line.slice(4));
  }

  const hunks: Array<{ oldStart: number; lines: string[] }> = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.startsWith("@@ ")) {
      i += 1;
      continue;
    }
    const match = HUNK_HEADER_RE.exec(line);
    if (!match) {
      throw new PatchValidationError(`Malformed unified diff hunk header: ${line}`);
    }
    const oldStart = Number(match[1]);
    const body: string[] = [];
    i += 1;
    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (current.startsWith("@@ ") || current.startsWith("diff --git ")) break;
      if (current === "\\ No newline at end of file") {
        i += 1;
        continue;
      }
      if (current.startsWith("+") || current.startsWith("-") || current.startsWith(" ")) {
        body.push(current);
        i += 1;
      } else if (current === "" && i === lines.length - 1) {
        i += 1;
      } else {
        throw new PatchValidationError(`Unexpected line inside diff hunk: ${current}`);
      }
    }
    hunks.push({ oldStart, lines: body });
  }

  return { oldPathRaw, newPathRaw, explicitNewFile, explicitDeletedFile, renameFrom, renameTo, hunks };
}

/**
 * Validates a model-returned raw unified diff strictly against actual repository files on disk.
 * Repairs only inaccurate LLM @@ hunk line counts / small line-number drift when context & deleted lines
 * match real disk lines unambiguously; preserves all security, size, and content mismatch checks.
 */
export async function reconcileRawUnifiedDiffWithWorkDir(
  workDir: string,
  rawPatchInput: string,
  limits = DEFAULT_PATCH_LIMITS,
): Promise<ValidatedPatchResult> {
  if (typeof rawPatchInput !== "string") {
    throw new PatchValidationError("Generated patch must be a string.");
  }
  const normalizedInput = rawPatchInput.replace(/\r\n/g, "\n").trim();
  if (!normalizedInput) {
    throw new PatchValidationError("Generated patch is empty.");
  }
  if (normalizedInput.includes("\0")) {
    throw new PatchValidationError("Patch contains NUL bytes.", true);
  }
  if (Buffer.byteLength(normalizedInput, "utf8") > limits.maxBytes) {
    throw new PatchValidationError(
      `Generated patch exceeds maximum allowed size (${limits.maxBytes} bytes).`,
    );
  }

  // First ensure strict parsing succeeds or fails ONLY on hunk count / position drift after path security checks
  const sections = splitDiffSections(normalizedInput);
  if (sections.length === 0) {
    throw new PatchValidationError("Patch does not contain any valid unified diff sections.");
  }
  if (sections.length > limits.maxFiles) {
    throw new PatchValidationError(
      `Patch touches ${sections.length} files, exceeding the ${limits.maxFiles}-file safety limit.`,
    );
  }

  const canonicalSections: string[] = [];
  const seenTargets = new Set<string>();

  for (const section of sections) {
    const info = extractRawHunksFromSection(section);
    const isAdded = info.explicitNewFile || info.oldPathRaw === "/dev/null";
    const isRemoved = info.explicitDeletedFile || info.newPathRaw === "/dev/null";
    const isRenamed = Boolean(info.renameFrom && info.renameTo);

    if (isAdded) {
      const targetPath = validateSafePatchPath(info.newPathRaw);
      if (seenTargets.has(targetPath)) {
        throw new PatchValidationError(`Duplicate patch section for path: ${targetPath}`);
      }
      seenTargets.add(targetPath);
      await resolveContainedFilePath(workDir, targetPath);
      await assertNoSymlinkSegments(workDir, targetPath);
      if (info.hunks.length === 0) {
        throw new PatchValidationError("Patch file section contains no diff hunks.");
      }
      const newLines = info.hunks.flatMap((h) =>
        h.lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1)),
      );
      canonicalSections.push(
        generateCanonicalUnifiedDiff({
          oldPath: null,
          newPath: targetPath,
          originalText: null,
          updatedText: `${newLines.join("\n")}\n`,
        }),
      );
      continue;
    }

    if (isRemoved) {
      const oldPath = validateSafePatchPath(info.oldPathRaw);
      if (seenTargets.has(oldPath)) {
        throw new PatchValidationError(`Duplicate patch section for path: ${oldPath}`);
      }
      seenTargets.add(oldPath);
      const absOld = await resolveContainedFilePath(workDir, oldPath);
      await assertNoSymlinkSegments(workDir, oldPath);
      const originalText = await readFile(absOld, "utf8").catch(() => null);
      if (originalText === null) {
        throw new PatchValidationError(`Deletion target does not exist: ${oldPath}`);
      }
      canonicalSections.push(
        generateCanonicalUnifiedDiff({
          oldPath,
          newPath: null,
          originalText,
          updatedText: null,
        }),
      );
      continue;
    }

    const oldPath = validateSafePatchPath(isRenamed ? info.renameFrom : info.oldPathRaw);
    const newPath = validateSafePatchPath(isRenamed ? info.renameTo : info.newPathRaw);
    if (seenTargets.has(newPath)) {
      throw new PatchValidationError(`Duplicate patch section for path: ${newPath}`);
    }
    seenTargets.add(newPath);

    const absOld = await resolveContainedFilePath(workDir, oldPath);
    await resolveContainedFilePath(workDir, newPath);
    await assertNoSymlinkSegments(workDir, oldPath);
    await assertNoSymlinkSegments(workDir, newPath);

    const originalText = await readFile(absOld, "utf8").catch(() => null);
    if (originalText === null) {
      throw new PatchValidationError(`Target file does not exist in repository: ${oldPath}`);
    }
    if (originalText.includes("\0")) {
      throw new PatchValidationError(`Refused binary target file: ${oldPath}`, true);
    }

    if (info.hunks.length === 0) {
      if (!isRenamed) {
        throw new PatchValidationError("Patch file section contains no diff hunks.");
      }
      canonicalSections.push(
        generateCanonicalUnifiedDiff({
          oldPath,
          newPath,
          originalText,
          updatedText: originalText,
          isRename: true,
        }),
      );
      continue;
    }

    const diskLines = splitTextToLines(originalText);
    const workingLines = [...diskLines];
    let deltaOffset = 0;

    for (const hunk of info.hunks) {
      const oldSegment = hunk.lines
        .filter((l) => l.startsWith(" ") || l.startsWith("-"))
        .map((l) => l.slice(1));
      const newSegment = hunk.lines
        .filter((l) => l.startsWith(" ") || l.startsWith("+"))
        .map((l) => l.slice(1));

      if (oldSegment.length === 0 && hunk.lines.length > 0) {
        const insertAt = Math.max(0, Math.min(workingLines.length, hunk.oldStart - 1 + deltaOffset));
        workingLines.splice(insertAt, 0, ...newSegment);
        deltaOffset += newSegment.length;
        continue;
      }

      const matchIdx = findSequenceMatch(workingLines, oldSegment, hunk.oldStart - 1 + deltaOffset);
      if (matchIdx === -1) {
        throw new PatchValidationError(
          `Context or deletion mismatch while verifying patch for ${oldPath} near line ${hunk.oldStart}.`,
        );
      }
      workingLines.splice(matchIdx, oldSegment.length, ...newSegment);
      deltaOffset += newSegment.length - oldSegment.length;
    }

    const updatedText = `${workingLines.join("\n")}\n`;
    const sectionDiff = generateCanonicalUnifiedDiff({
      oldPath,
      newPath,
      originalText,
      updatedText,
      isRename: isRenamed || oldPath !== newPath,
    });
    if (!sectionDiff) {
      throw new PatchValidationError(`Patch section for ${oldPath} made no net changes.`);
    }
    canonicalSections.push(sectionDiff);
  }

  return validateAndParseUnifiedDiff(canonicalSections.join("\n").trim(), limits);
}

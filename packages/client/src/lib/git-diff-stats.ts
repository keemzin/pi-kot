export interface FileDiffStat {
  additions: number;
  deletions: number;
}

/**
 * Parse unified git diff output into per-file addition/deletion counts.
 */
export function parseGitDiffStats(diffText: string): Record<string, FileDiffStat> {
  const stats: Record<string, FileDiffStat> = {};
  if (!diffText) return stats;

  let currentFile: string | undefined;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/.+ b\/(.+)$/.exec(line);
      const bPath = match
        ? match[1]
        : line.split(" ").pop()?.replace(/^b\//, "");
      currentFile = bPath;
      if (currentFile && !stats[currentFile]) {
        stats[currentFile] = { additions: 0, deletions: 0 };
      }
    } else if (currentFile && !line.startsWith("+++") && !line.startsWith("---")) {
      if (line.startsWith("+")) {
        stats[currentFile]!.additions++;
      } else if (line.startsWith("-")) {
        stats[currentFile]!.deletions++;
      }
    }
  }
  return stats;
}

/**
 * Merge unstaged and staged per-file diff stat maps.
 */
export function mergeGitDiffStats(
  unstaged: Record<string, FileDiffStat>,
  staged: Record<string, FileDiffStat>,
): Record<string, FileDiffStat> {
  const merged: Record<string, FileDiffStat> = {};
  for (const [k, v] of Object.entries(unstaged)) {
    merged[k] = { additions: v.additions, deletions: v.deletions };
  }
  for (const [k, v] of Object.entries(staged)) {
    if (merged[k]) {
      merged[k]!.additions += v.additions;
      merged[k]!.deletions += v.deletions;
    } else {
      merged[k] = { additions: v.additions, deletions: v.deletions };
    }
  }
  return merged;
}

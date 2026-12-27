export type SlashCommandSource = "system" | "extension" | "skill" | "prompt";

export interface SlashCommandEntry {
  /** Display/invocation token with leading slash, e.g. `/compact`, `/skill:review`. */
  name: string;
  description: string;
  source: SlashCommandSource;
}

const SOURCE_RANK: Record<SlashCommandSource, number> = {
  system: 0,
  extension: 1,
  skill: 2,
  prompt: 3,
};

/**
 * Extract the active slash query when the cursor is typing the command name
 * at index 0 (no whitespace before the caret). Returns `undefined` once a space
 * is typed so the picker closes automatically in argument mode.
 */
export function getSlashQuery(text: string): string | undefined {
  if (!text.startsWith("/")) return undefined;
  // Close picker as soon as whitespace appears (user is typing arguments now).
  if (/\s/.test(text)) return undefined;
  return text.slice(1).toLowerCase();
}

/**
 * Simple subsequence fuzzy match returning a score (lower is better), or
 * `null` if `query` does not match `candidate`.
 */
export function fuzzyScore(candidate: string, query: string): number | null {
  if (query.length === 0) return 0;
  const hay = candidate.toLowerCase();
  const needle = query.toLowerCase();
  if (hay === needle) return -1000;
  if (hay.startsWith(needle)) return -500 + (hay.length - needle.length);
  const subIdx = hay.indexOf(needle);
  if (subIdx !== -1) return -100 + subIdx;

  let hi = 0;
  let score = 0;
  let lastMatch = -1;
  for (let ni = 0; ni < needle.length; ni++) {
    const ch = needle[ni];
    const found = hay.indexOf(ch, hi);
    if (found === -1) return null;
    score += found - lastMatch;
    lastMatch = found;
    hi = found + 1;
  }
  return score;
}

/**
 * Deduplicate commands by lowercase invocation name using precedence:
 * system > extension > skill > prompt.
 */
export function dedupeSlashCommands<T extends SlashCommandEntry>(commands: readonly T[]): T[] {
  const byName = new Map<string, T>();
  for (const cmd of commands) {
    const key = cmd.name.toLowerCase();
    const existing = byName.get(key);
    if (!existing || SOURCE_RANK[cmd.source] < SOURCE_RANK[existing.source]) {
      byName.set(key, cmd);
    }
  }
  return Array.from(byName.values());
}

/**
 * Filter and rank slash commands for the autocomplete popup.
 */
export function filterSlashCommands<T extends SlashCommandEntry>(
  commands: readonly T[],
  query: string,
  sourceFilter: SlashCommandSource | "all" = "all",
): T[] {
  const deduped = dedupeSlashCommands(commands);
  const q = query.trim().toLowerCase();
  const ranked: Array<{ cmd: T; score: number; rank: number }> = [];

  for (const cmd of deduped) {
    if (sourceFilter !== "all" && cmd.source !== sourceFilter) continue;
    const rawName = cmd.name.startsWith("/") ? cmd.name.slice(1) : cmd.name;
    if (q.length === 0) {
      ranked.push({ cmd, score: 0, rank: SOURCE_RANK[cmd.source] });
      continue;
    }
    const nameScore = fuzzyScore(rawName, q);
    if (nameScore !== null) {
      ranked.push({ cmd, score: nameScore, rank: SOURCE_RANK[cmd.source] });
      continue;
    }
    const descIdx = cmd.description.toLowerCase().indexOf(q);
    if (descIdx !== -1) {
      ranked.push({ cmd, score: 500 + descIdx, rank: SOURCE_RANK[cmd.source] });
    }
  }

  ranked.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.cmd.name.localeCompare(b.cmd.name);
  });
  return ranked.map((r) => r.cmd);
}

/**
 * Insert the selected command token into the composer text, preserving any
 * trailing arguments already typed after the first word.
 */
export function applySlashInsertion(currentText: string, commandName: string): string {
  const normalized = commandName.startsWith("/") ? commandName : `/${commandName}`;
  const spaceIdx = currentText.search(/\s/);
  if (spaceIdx === -1) return `${normalized} `;
  const rest = currentText.slice(spaceIdx).trimStart();
  return rest.length > 0 ? `${normalized} ${rest}` : `${normalized} `;
}

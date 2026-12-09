/** Split the working tree's changes into several commits: units of change, patches, the AI's plan, applying it. */

import { fileDiffs } from '../git/diffFiles.pure';

export interface Unit {
  /** "U1", "U2"… in diff order. */
  id: string;
  path: string;
  /** Index of its file in the diff (units of a file share it). */
  file: number;
  /** Lines of the file's diff before its first hunk (diff --git, index, ---, +++). */
  header: string;
  /** The hunk ("@@ …" and its lines), or the file's whole diff for a whole unit. */
  text: string;
  /** New, deleted, renamed, binary or mode-changed file: committed as one piece. */
  whole: boolean;
  added: number;
  deleted: number;
  /** What the hunk is in ("def load():"), or what happened to a whole file. */
  label: string;
}

function wholeLabel(lines: string[]): string | undefined {
  const has = (p: string) => lines.some((l) => l.startsWith(p));
  if (has('new file mode')) return 'new file';
  if (has('deleted file mode')) return 'deleted';
  const from = lines.find((l) => l.startsWith('rename from ') || l.startsWith('copy from '));
  if (from) return `${from.startsWith('rename') ? 'renamed' : 'copied'} from ${from.replace(/^(rename|copy) from /, '')}`;
  if (has('Binary files') || has('GIT binary patch')) return 'binary';
  if (has('old mode')) return 'mode change';
  return undefined;
}

/** A diff of the working tree against HEAD (`git diff HEAD --binary`) as units: one per hunk, or one per special file. */
export function unitsFromDiff(patch: string): Unit[] {
  const units: Unit[] = [];
  fileDiffs(patch).forEach(({ path, lines }, file) => {
    const first = lines.findIndex((l) => l.startsWith('@@ '));
    const header = (first < 0 ? lines : lines.slice(0, first)).join('\n');
    const count = (ls: string[]) => ({
      // Hunk lines only (the file header is not passed): "--- x" there is a deleted "-- x".
      added: ls.filter((l) => l.startsWith('+')).length,
      deleted: ls.filter((l) => l.startsWith('-')).length,
    });
    const whole = wholeLabel(lines);
    if (whole || first < 0) {
      units.push({ id: '', path, file, header, text: lines.join('\n'), whole: true, ...count(first < 0 ? [] : lines.slice(first)), label: whole ?? 'changed' });
      return;
    }
    let hunk: string[] = [];
    const flush = () => {
      if (hunk.length) {
        const m = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/.exec(hunk[0]);
        units.push({ id: '', path, file, header, text: hunk.join('\n'), whole: false, ...count(hunk.slice(1)), label: m?.[2].trim() || `line ${m?.[1] ?? '?'}` });
      }
      hunk = [];
    };
    for (const l of lines.slice(first)) {
      if (l.startsWith('@@ ')) {
        flush();
      }
      hunk.push(l);
    }
    flush();
  });
  return units.map((u, i) => ({ ...u, id: `U${i + 1}` }));
}

/** The patch of some units: each file's header once, then its chosen hunks in diff order. Ends with a newline. */
export function patchFor(units: Unit[]): string {
  const byFile = new Map<number, Unit[]>();
  for (const u of [...units].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))) {
    byFile.set(u.file, [...(byFile.get(u.file) ?? []), u]);
  }
  const parts: string[] = [];
  for (const file of [...byFile.keys()].sort((a, b) => a - b)) {
    const us = byFile.get(file)!;
    const whole = us.find((u) => u.whole);
    parts.push(whole ? whole.text : [us[0].header, ...us.map((u) => u.text)].join('\n'));
  }
  return parts.join('\n') + '\n';
}

/**
 * The AI's plan: one line per commit, "COMMIT U1,U4 :: message", in order. Unknown or repeated ids are
 * dropped; when the answer is complete (`done`), the units it forgot form a last commit "Other changes".
 * While streaming, the last (maybe unfinished) line waits.
 */
export function parseGroups(text: string, ids: string[], done = false): { message: string; ids: string[] }[] {
  const known = new Set(ids);
  const used = new Set<string>();
  const out: { message: string; ids: string[] }[] = [];
  const all = text.split('\n');
  for (const raw of done ? all : all.slice(0, -1)) {
    // "COMMIT U1,U4 :: msg", and the looser forms models write: "1. U1, U4: msg", "- [U1,U4] msg", "U1 — msg".
    const m = /^\s*(?:[-*+]|\d+[.)])?\s*(?:\*\*)?(?:COMMIT)?(?:\*\*)?:?\s*\[?((?:U\d+[\s,;]*)+)\]?\s*(?:::|:|—|–|-|\|)?\s*(.+)$/i.exec(raw.replace(/`/g, ''));
    if (!m) {
      continue;
    }
    const mine = (m[1].match(/U\d+/gi) ?? []).map((x) => x.toUpperCase()).filter((x) => known.has(x) && !used.has(x));
    mine.forEach((x) => used.add(x));
    const message = m[2].trim().replace(/^["'`]|["'`]$/g, '');
    if (mine.length && message) {
      out.push({ message, ids: mine });
    }
  }
  const left = ids.filter((x) => !used.has(x));
  // No commit line at all is a failed answer, not a plan: never one commit holding everything.
  if (done && left.length && out.length) {
    out.push({ message: 'Other changes', ids: left });
  }
  return out;
}

/** An error that says how many commits were made before it. */
export class SplitError extends Error {
  constructor(message: string, readonly done: number) {
    super(message);
  }
}

/**
 * Makes the commits, in order: index = HEAD, the group's patch applied to the index only, commit (hooks
 * and signing as configured). The working tree is never written. The index is put back to HEAD at the end
 * (and after a failure), so what no group took stays as unstaged changes. Returns the number of commits.
 */
export async function applyPlan(git: (args: string[], input?: string) => Promise<string>, groups: { message: string; units: Unit[] }[]): Promise<number> {
  let done = 0;
  try {
    for (const g of groups) {
      if (!g.units.length) {
        continue;
      }
      await git(['reset', '-q']);
      await git(['apply', '--cached', '--whitespace=nowarn', '-'], patchFor(g.units));
      // Every file of the group must be in the index now: never a commit that silently lacks one.
      const staged = new Set((await git(['diff', '--cached', '--name-only', '--no-renames', '-z'])).split('\0').filter(Boolean));
      const lost = [...new Set(g.units.map((u) => u.path))].filter((p) => !staged.has(p));
      if (lost.length) {
        throw new Error(`git did not take the changes of ${lost.join(', ')}.`);
      }
      // A commit hook that stages files (formatters, "git add -u") would change what the commit holds.
      const tree = (await git(['write-tree'])).trim();
      await git(['commit', '-q', '-m', g.message.trim() || 'Update']);
      done++;
      if ((await git(['rev-parse', 'HEAD^{tree}'])).trim() !== tree) {
        throw new Error(`a commit hook changed the content of commit ${done} ("${g.message.trim()}"): check it, then split the rest again (or commit without hooks).`);
      }
    }
  } catch (e) {
    await git(['reset', '-q']).catch(() => undefined);
    throw new SplitError(e instanceof Error ? e.message : String(e), done);
  }
  await git(['reset', '-q']);
  return done;
}

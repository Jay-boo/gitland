/** Pull request tour: the diff for the AI (with line numbers), its answer as steps, the tour as markdown. */

import { fileDiffs } from '../git/diffFiles.pure';

export interface TourLocation {
  path: string;
  /** New-side lines (the pull request's version); absent: the whole file. */
  start?: number;
  end?: number;
}

export interface TourStep {
  title: string;
  why: string;
  at: TourLocation[];
}

/** Lockfiles, build output, minified and map files: no story to tell. */
export function isGenerated(path: string): boolean {
  return (
    /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock|uv\.lock|Cargo\.lock|composer\.lock|Gemfile\.lock|go\.sum)$/.test(path) ||
    /(^|\/)(dist|out|build|node_modules|vendor)\//.test(path) ||
    /\.min\.(js|css)$|\.map$/.test(path)
  );
}

/**
 * The diff for the AI, each kept or added line with its new-side number ("   11 + b = 3"), so the
 * steps can point at real lines. Generated files are left out (`skipped`); past `max` characters a file
 * is cut, and the next ones are only named. `files`: every file of the tour.
 */
export function numberedDiff(
  patch: string,
  max: number,
): { text: string; files: string[]; skipped: string[]; renamed: Record<string, string>; deleted: string[] } {
  const files: string[] = [];
  const renamed: Record<string, string> = {};
  const deleted: string[] = [];
  const skipped: string[] = [];
  let text = '';
  for (const f of fileDiffs(patch)) {
    if (isGenerated(f.path)) {
      skipped.push(f.path);
      continue;
    }
    files.push(f.path);
    const from = f.lines.find((l) => l.startsWith('rename from '));
    if (from) {
      renamed[f.path] = from.slice('rename from '.length).replace(/\t$/, '');
    }
    if (f.lines.some((l) => l.startsWith('deleted file mode'))) {
      deleted.push(f.path);
    }
    const kind = f.lines.some((l) => l.startsWith('new file mode')) ? ' (new file)' : f.lines.some((l) => l.startsWith('deleted file mode')) ? ' (deleted)' : '';
    const out = [`=== ${f.path}${kind}`];
    let n = 0;
    let inHunk = false;
    for (const raw of f.lines) {
      const l = raw.replace(/\r$/, '');
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (h) {
        n = Number(h[1]);
        inHunk = true;
        out.push(l);
      } else if (inHunk && (l.startsWith('+') || l.startsWith(' '))) {
        out.push(`${String(n++).padStart(5)} ${l[0]} ${l.slice(1)}`);
      } else if (inHunk && l.startsWith('-')) {
        out.push(`      - ${l.slice(1)}`);
      } else if (/^Binary files/.test(l)) {
        out.push('(binary file)');
      }
    }
    const block = out.join('\n') + '\n';
    const room = max - text.length;
    if (room <= 0) {
      text += `=== ${f.path}${kind} [not shown: the diff is too large]\n`;
    } else if (block.length > room) {
      text += block.slice(0, room) + `\n[… rest of ${f.path} not shown]\n`;
    } else {
      text += block;
    }
  }
  return { text, files, skipped, renamed, deleted };
}

/** "`b/src/a.py:3-9`" → { path: 'src/a.py', start: 3, end: 9 }; undefined when not a file of the tour. */
function location(raw: string, files: string[]): TourLocation | undefined {
  const s = raw.trim().replace(/^[`'"]+|[`'".;]+$/g, '').replace(/\\/g, '/').replace(/^[ab]\//, '');
  const m = /^(.+?)(?::(\d+)(?:\s*-\s*(\d+))?)?$/.exec(s);
  if (!m || !files.includes(m[1])) {
    return undefined;
  }
  if (!m[2]) {
    return { path: m[1] };
  }
  const start = Number(m[2]);
  const end = m[3] ? Math.max(start, Number(m[3])) : start;
  return { path: m[1], start, end };
}

/**
 * The AI's answer: "STEP title", "WHY …" (may go on over the next lines), "AT path:start-end, …".
 * Locations outside the diff are dropped. Once the answer is complete (`done`), the files no step
 * mentions form a last step, "Everything else". While streaming, the last (maybe unfinished) line waits.
 */
export function parseTour(text: string, files: string[], done = false): TourStep[] {
  const steps: TourStep[] = [];
  const all = text.replace(/\r/g, '').split('\n');
  let field: 'why' | undefined;
  for (const raw of done ? all : all.slice(0, -1)) {
    const l = raw.trim().replace(/^[-*]\s+/, '').replace(/^\*\*(STEP|WHY|AT)\*\*/i, '$1');
    const step = /^STEP\b\s*:?\s*(?:\d+\s*[.):-]?\s*)?(.*)$/i.exec(l);
    const why = /^WHY\b\s*:?\s*(.*)$/i.exec(l);
    const at = /^AT\b\s*:?\s*(.*)$/i.exec(l);
    const cur = steps[steps.length - 1];
    if (step) {
      field = undefined;
      if (step[1].trim()) {
        steps.push({ title: step[1].trim(), why: '', at: [] });
      }
    } else if (why && cur) {
      cur.why = why[1].trim();
      field = 'why';
    } else if (at && cur) {
      field = undefined;
      for (const part of at[1].split(',')) {
        const loc = location(part, files);
        if (loc) {
          cur.at.push(loc);
        }
      }
    } else if (field === 'why' && cur && l) {
      cur.why = `${cur.why} ${l}`.trim();
    }
  }
  if (done) {
    const seen = new Set(steps.flatMap((s) => s.at.map((a) => a.path)));
    const left = files.filter((f) => !seen.has(f));
    if (left.length) {
      steps.push({ title: 'Everything else', why: 'Changes the steps above do not cover.', at: left.map((path) => ({ path })) });
    }
  }
  return steps;
}

export function locationLabel(a: TourLocation): string {
  return a.start === undefined ? a.path : `${a.path}:${a.start}${a.end !== undefined && a.end !== a.start ? `-${a.end}` : ''}`;
}

/** The tour to paste into the description or a comment. */
export function tourMarkdown(steps: TourStep[]): string {
  const items = steps.map((s, i) => {
    const locs = s.at.map((a) => `\`${locationLabel(a)}\``).join(', ');
    return `${i + 1}. **${s.title}**${s.why ? `: ${s.why}` : ''}${locs ? `\n   ${locs}` : ''}`;
  });
  return `## Review tour\n\n${items.join('\n')}\n`;
}

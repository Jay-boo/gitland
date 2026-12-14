/** Pre-review of a branch before its pull request: diff handling, quick checks, ticket criteria, model answer. */

export interface FileDiff {
  path: string;
  text: string;
}

export interface QuickFinding {
  path: string;
  line: number;
  rule: 'conflict' | 'secret' | 'focused-test' | 'debug' | 'todo';
  /** The added line, trimmed and shortened. */
  text: string;
}

export interface ReviewFinding {
  severity: 'issue' | 'warn' | 'note';
  path: string;
  line: number | undefined;
  message: string;
  /** The path is one of the files the AI read (else the finding cannot be opened). */
  inDiff: boolean;
}

export interface Criterion {
  status: 'covered' | 'missing' | 'unclear';
  text: string;
  reason: string;
}

/** A unified diff (`git diff`) cut into one piece per file. */
export function splitDiff(patch: string): FileDiff[] {
  const out: FileDiff[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length) {
      out.push({ path: pathOf(lines), text: lines.join('\n') });
    }
    lines = [];
  };
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      flush();
    }
    lines.push(line);
  }
  flush();
  return out.filter((f) => f.text.startsWith('diff --git '));
}

/** The file's path after the change (before it, for a deleted file). */
function pathOf(lines: string[]): string {
  const clean = (p: string) => p.replace(/\t$/, '');
  const renamed = lines.find((l) => l.startsWith('rename to '));
  if (renamed) {
    return renamed.slice('rename to '.length);
  }
  const plus = lines.find((l) => l.startsWith('+++ '));
  if (plus && clean(plus) !== '+++ /dev/null') {
    return clean(plus.slice(4)).replace(/^b\//, '');
  }
  const minus = lines.find((l) => l.startsWith('--- '));
  if (minus && clean(minus) !== '--- /dev/null') {
    return clean(minus.slice(4)).replace(/^a\//, '');
  }
  return (/^diff --git a\/(.+) b\//.exec(lines[0]) ?? [])[1] ?? lines[0];
}

const LOCKFILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', 'Pipfile.lock', 'Cargo.lock', 'composer.lock', 'Gemfile.lock', 'go.sum', 'uv.lock']);

/** Lockfiles, build output and minified files: nobody reviews them line by line. */
export function isGenerated(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return LOCKFILES.has(name) || /(^|\/)(dist|out|build|node_modules|vendor)\//.test(path) || /\.min\.(js|css)$/.test(path) || /\.map$/.test(path);
}

const DOCS = /\.(md|mdx|rst|txt|adoc)$/i;
const TESTS = /(\.|_)(test|spec)\.[jt]sx?$|(^|\/)(__tests__|tests?)\//;
/** Scripts and notebooks print on purpose. */
const PRINTS = /(^|\/)(notebooks?|scripts?|cli|bin)\//;
/** "password: 'Password'", "YOUR_API_KEY", "${env.X}", "<secret>", "changeme": labels and placeholders, not secrets. */
const PLACEHOLDER = /\$\{|^<.*>$|changeme|example|dummy|placeholder|^x+$|your[_-]/i;
/** ALL_CAPS values are names of variables or placeholders, not secrets (case matters: "hunter2" is a secret). */
const CONSTANT = /^[A-Z0-9_]+$/;

/** First matching rule wins, most serious first. `file` / `skip` restrict a rule to some paths. */
const RULES: { rule: QuickFinding['rule']; re: RegExp; file?: RegExp; skip?: RegExp; keep?: (m: RegExpExecArray) => boolean }[] = [
  { rule: 'conflict', re: /^(<{7}|>{7})( |$)/ },
  { rule: 'secret', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b/ },
  {
    rule: 'secret',
    re: /\b(password|passwd|secret|api[_-]?key|access[_-]?token|token)\s*[:=]\s*["']([^"'\s]{4,})["']/i,
    keep: (m) => !PLACEHOLDER.test(m[2]) && !CONSTANT.test(m[2]) && m[2].toLowerCase() !== m[1].toLowerCase(),
  },
  { rule: 'focused-test', re: /\b(it|describe|test|context)\.only\(/ },
  { rule: 'focused-test', re: /^\s*(fit|fdescribe)\(/, file: TESTS },
  { rule: 'debug', re: /\bconsole\.(log|debug|trace)\(|^\s*debugger\s*;?\s*$|\bbreakpoint\(\)|\bpdb\.set_trace\(|System\.out\.println\(/, skip: DOCS },
  { rule: 'debug', re: /^\s*print\(/, file: /\.py$/, skip: PRINTS },
  { rule: 'todo', re: /\b(TODO|FIXME|XXX)\b/, skip: DOCS },
];

/** Instant local checks on the lines a diff adds (generated files left out). Line numbers are the new file's. */
export function quickChecks(patch: string): QuickFinding[] {
  const out: QuickFinding[] = [];
  for (const f of splitDiff(patch)) {
    if (isGenerated(f.path)) {
      continue;
    }
    const added: { line: number; text: string }[] = [];
    let line = 0;
    let inHunk = false;
    for (const l of f.text.split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (hunk) {
        line = Number(hunk[1]);
        inHunk = true;
      } else if (!inHunk) {
        continue;
      } else if (l.startsWith('+')) {
        added.push({ line: line++, text: l.slice(1).replace(/\r$/, '') });
      } else if (l.startsWith(' ') || l === '') {
        line++;
      }
    }
    // "=======" alone is a markdown heading underline; with a "<<<<<<<" in the same file it is a conflict.
    const conflicted = added.some((a) => /^<{7}( |$)/.test(a.text));
    for (const a of added) {
      if (conflicted && /^={7}$/.test(a.text)) {
        out.push({ path: f.path, line: a.line, rule: 'conflict', text: a.text });
        continue;
      }
      const hit = RULES.find((r) => {
        if ((r.file && !r.file.test(f.path)) || (r.skip && r.skip.test(f.path))) {
          return false;
        }
        const m = r.re.exec(a.text);
        return !!m && (!r.keep || r.keep(m));
      });
      if (hit) {
        out.push({ path: f.path, line: a.line, rule: hit.rule, text: a.text.trim().slice(0, 160) });
      }
    }
  }
  return out;
}

/** Below this many characters left, a big file is not started. */
const MIN_PART = 2000;

/**
 * The part of the diff that goes to the model: generated files left out, then files in order while they
 * fit in `max` characters; a file too big for what is left is read in part when enough room remains.
 * What is not (fully) read is listed, so the page can say so.
 */
export function budgetDiff(
  files: FileDiff[],
  max: number,
): { diff: string; included: string[]; skipped: { path: string; reason: 'generated' | 'too large' | 'partly read' }[] } {
  const parts: string[] = [];
  const included: string[] = [];
  const skipped: { path: string; reason: 'generated' | 'too large' | 'partly read' }[] = [];
  let used = 0;
  for (const f of files) {
    const room = max - used;
    if (isGenerated(f.path)) {
      skipped.push({ path: f.path, reason: 'generated' });
    } else if (f.text.length <= room) {
      parts.push(f.text);
      included.push(f.path);
      used += f.text.length + 1;
    } else if (room >= MIN_PART) {
      const cut = f.text.slice(0, f.text.lastIndexOf('\n', room - 40) + 1 || room - 40);
      parts.push(`${cut}[… rest of ${f.path} not shown]`);
      included.push(f.path);
      skipped.push({ path: f.path, reason: 'partly read' });
      used = max;
    } else {
      skipped.push({ path: f.path, reason: 'too large' });
    }
  }
  return { diff: parts.join('\n'), included, skipped };
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (t: string) =>
  t.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))).replace(/ /g, ' ') : ENTITIES[e.toLowerCase()] ?? m,
  );

/**
 * HTML (Azure DevOps, Jira) to plain lines: list items start with "- ", headings and paragraphs that are
 * only bold text start with "## ".
 */
function htmlLines(html: string): string[] {
  return decode(
    html
      .replace(/<(p|div)[^>]*>\s*<(strong|b)>([^<]*)<\/\2>\s*<\/\1>/gi, '\n## $3\n')
      .replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<(br|\/p|\/div|\/h\d|\/li|\/ul|\/ol)[^>]*>/gi, '\n')
      .replace(/<h\d[^>]*>/gi, '\n## ')
      .replace(/<[^>]+>/g, ''),
  )
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

const LIST = /^\s*(?:[-*+]|\d+[.)])\s+/;
const HEADING = /^\s*(#{1,6}\s|\*\*[^*]+\*\*\s*:?\s*$)|^[^-*+\d][^.!?]{0,40}:\s*$/;
const item = (l: string) => l.replace(LIST, '').replace(/^\[[ xX]\]\s+/, '').trim();

/** Lines of a criteria block: list items when there are any; else each line, "Given / When / Then" steps joined. */
function criteriaOf(lines: string[]): string[] {
  const listed = lines.filter((l) => LIST.test(l)).map(item);
  if (listed.length) {
    return listed;
  }
  const out: string[] = [];
  for (const l of lines) {
    if (HEADING.test(l)) {
      continue;
    }
    const step = /^(when|then|and|but)\b/i.test(l);
    if (step && out.length && /^(given|when|then|and|but)\b/i.test(out[out.length - 1])) {
      out[out.length - 1] += ` ${l}`;
    } else {
      out.push(l.trim());
    }
  }
  return out;
}

/**
 * Acceptance criteria of a ticket: Azure DevOps' "Acceptance Criteria" field, else what follows an
 * "Acceptance criteria" heading of the description, else its checklist ("- [ ] …"). At most 20.
 */
export function acceptanceCriteria(d: { format: 'html' | 'markdown'; description?: string; sections: { title: string; body: string }[] }): string[] {
  const lines = (text: string) => (d.format === 'html' ? htmlLines(text) : text.split('\n').map((l) => l.trim()).filter(Boolean));
  const section = d.sections.find((s) => /acceptance/i.test(s.title));
  if (section) {
    return criteriaOf(lines(section.body)).filter(Boolean).slice(0, 20);
  }
  const desc = lines(d.description ?? '');
  const start = desc.findIndex((l) => /^\s*(#{1,6}\s*|\*\*)?acceptance criteria\s*:?\s*(\*\*)?\s*:?\s*$/i.test(l));
  if (start >= 0) {
    const block: string[] = [];
    for (const l of desc.slice(start + 1)) {
      if (HEADING.test(l)) {
        break;
      }
      block.push(l);
    }
    return criteriaOf(block).filter(Boolean).slice(0, 20);
  }
  return desc.filter((l) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l)).map(item).filter(Boolean).slice(0, 20);
}

const SEVERITY: Record<string, ReviewFinding['severity']> = { issue: 'issue', warn: 'warn', warning: 'warn', note: 'note' };

/** "`b/src/a.ts`:42:7", "(src\a.ts:9)", "src/a.ts line 12" → path and line, a/ b/ dropped when that names a known file. */
function location(raw: string, known: string[]): { path: string; line: number | undefined } {
  let t = raw.trim().replace(/^[([]+|[)\]]+$/g, '').replace(/`/g, '').trim();
  let line: number | undefined;
  const m = /^(.*?)(?::(\d+)(?:[-:]\d+)?|\s+\(?line\s+(\d+)\)?)$/i.exec(t);
  if (m) {
    t = m[1];
    line = Number(m[2] ?? m[3]);
  }
  let path = t.replace(/\\/g, '/').replace(/^\.\//, '');
  const bare = path.replace(/^[ab]\//, '');
  if (bare !== path && (known.includes(bare) || !known.includes(path))) {
    path = bare;
  }
  return { path, line };
}

/** Text then reason: split on a long dash first, a spaced hyphen only when there is none. */
function splitOnce(t: string): [string, string] {
  const m = /\s+[—–]\s+/.exec(t) ?? /\s+-{1,2}\s+/.exec(t);
  return m ? [t.slice(0, m.index).trim(), t.slice(m.index + m[0].length).trim()] : [t.trim(), ''];
}

/**
 * The model's answer: "ISSUE|WARN|NOTE path[:line] — message" and "CRITERION covered|missing|unclear — text — reason".
 * While streaming (`done` false) the last, maybe unfinished, line is left for later. `known`: the files the
 * AI read, to clean the paths and tell which findings can be opened.
 */
export function parseReview(text: string, done = false, known: string[] = []): { findings: ReviewFinding[]; criteria: Criterion[] } {
  const all = text.split('\n');
  const lines = done ? all : all.slice(0, -1);
  const findings: ReviewFinding[] = [];
  const criteria: Criterion[] = [];
  for (const raw of lines) {
    const l = raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim();
    const f = /^\[?(ISSUE|WARN|WARNING|NOTE)\]?:?\s+(.+)$/i.exec(l);
    if (f) {
      const [where, message] = splitOnce(f[2]);
      if (!message) {
        continue;
      }
      const { path, line } = location(where, known);
      findings.push({ severity: SEVERITY[f[1].toLowerCase()], path, line, message, inDiff: known.length ? known.includes(path) : true });
      continue;
    }
    const c = /^\[?CRITERION\]?:?\s+(covered|missing|unclear)\]?\s+[—–-]{1,2}\s+(.+)$/i.exec(l);
    if (c) {
      const [criterion, reason] = splitOnce(c[2]);
      criteria.push({ status: c[1].toLowerCase() as Criterion['status'], text: criterion, reason });
    }
  }
  return { findings, criteria };
}

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The AI's verdicts put back on the ticket's criteria, in the ticket's order: matched by text (same, one
 * starting with the other, or most words shared); a criterion without a verdict shows as unclear.
 */
export function matchCriteria(ticket: string[], verdicts: Criterion[]): Criterion[] {
  const left = [...verdicts];
  return ticket.map((text) => {
    const n = norm(text);
    const words = new Set(n.split(' '));
    const score = (v: Criterion) => {
      const m = norm(v.text);
      if (m === n) return 3;
      if (m.startsWith(n) || n.startsWith(m)) return 2;
      const shared = m.split(' ').filter((w) => words.has(w)).length;
      return shared / Math.max(words.size, 1) >= 0.6 ? 1 : 0;
    };
    let best = -1;
    left.forEach((v, i) => {
      if (score(v) && (best < 0 || score(v) > score(left[best]))) best = i;
    });
    if (best < 0) {
      return { status: 'unclear' as const, text, reason: 'No verdict from the AI.' };
    }
    const [v] = left.splice(best, 1);
    return { status: v.status, text, reason: v.reason };
  });
}

/**
 * The lines of each file's new version a host takes an inline comment on: those inside the diff's hunks
 * (added or context). GitHub and GitLab refuse a comment elsewhere.
 */
export function commentableLines(patch: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const f of splitDiff(patch)) {
    const lines = new Set<number>();
    let line = 0;
    let inHunk = false;
    for (const l of f.text.split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (hunk) {
        line = Number(hunk[1]);
        inHunk = true;
      } else if (inHunk && (l.startsWith('+') || l.startsWith(' ') || l === '')) {
        lines.add(line++);
      }
    }
    out.set(f.path, lines);
  }
  return out;
}

export interface PostedComment {
  path: string;
  line: number;
  body: string;
}

const POST_SEV: Record<ReviewFinding['severity'], string> = { issue: '🔴 **Issue**', warn: '🟠 **Warning**', note: '🔵 **Note**' };
const POST_RULE: Record<QuickFinding['rule'], string> = { conflict: 'Conflict marker', secret: 'Possible secret', 'focused-test': 'Focused test', debug: 'Debug output', todo: 'TODO' };
const POST_CRIT: Record<Criterion['status'], string> = { covered: '✅', missing: '❌', unclear: '❔' };

/**
 * A review's results as comments for the pull request: one inline comment per finding on a line of the
 * diff, the rest (no line, or a line outside the diff) and the ticket's criteria in one summary.
 */
export function reviewComments(
  r: { quick: QuickFinding[]; findings: ReviewFinding[]; criteria: Criterion[]; ticket?: { label: string } },
  commentable: Map<string, Set<number>>,
): { comments: PostedComment[]; summary: string } {
  const comments: PostedComment[] = [];
  const general: string[] = [];
  const place = (path: string, line: number | undefined, body: string) => {
    if (line && commentable.get(path)?.has(line)) {
      comments.push({ path, line, body });
    } else {
      general.push(`- ${body.replace(/\n/g, ' ')} — \`${path}${line ? `:${line}` : ''}\``);
    }
  };
  for (const f of r.findings) {
    place(f.path, f.line, `${POST_SEV[f.severity]}: ${f.message}`);
  }
  for (const q of r.quick) {
    place(q.path, q.line, `🟠 **${POST_RULE[q.rule]}**: \`${q.text.replace(/`/g, "'")}\``);
  }
  const issues = r.findings.filter((f) => f.severity === 'issue').length;
  const count = r.findings.length + r.quick.length;
  const parts = [
    `### Gitland AI review`,
    count
      ? `${count} finding${count > 1 ? 's' : ''}${issues ? ` (${issues} issue${issues > 1 ? 's' : ''})` : ''}${comments.length ? `, ${comments.length} on the lines` : ''}.`
      : 'Nothing to flag.',
  ];
  if (general.length) {
    parts.push('', '**Findings**', ...general);
  }
  if (r.ticket && r.criteria.length) {
    const covered = r.criteria.filter((c) => c.status === 'covered').length;
    parts.push('', `**Ticket ${r.ticket.label}**: ${covered}/${r.criteria.length} acceptance criteria covered`, ...r.criteria.map((c) => `- ${POST_CRIT[c.status]} ${c.text}${c.reason ? ` — ${c.reason}` : ''}`));
  }
  parts.push('', '<sub>Posted by Gitland. The AI can be wrong: check before acting.</sub>');
  return { comments, summary: parts.join('\n') };
}

/** The summary with inline comments the host refused added to its list (they are not lost). */
export function foldComments(summary: string, refused: PostedComment[]): string {
  if (!refused.length) {
    return summary;
  }
  const list = refused.map((c) => `- ${c.body.replace(/\n/g, ' ')} — \`${c.path}:${c.line}\``);
  const at = summary.indexOf('\n**Findings**\n');
  if (at >= 0) {
    const end = at + '\n**Findings**\n'.length;
    return `${summary.slice(0, end)}${list.join('\n')}\n${summary.slice(end)}`;
  }
  const sub = summary.lastIndexOf('\n\n<sub>');
  return `${summary.slice(0, sub)}\n\n**Findings**\n${list.join('\n')}${summary.slice(sub)}`;
}

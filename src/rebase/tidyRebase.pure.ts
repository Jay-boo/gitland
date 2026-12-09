/** "Tidy up with AI" in the interactive rebase: the model's proposal as rebase steps, made safe. */

export type TidyAction = 'pick' | 'reword' | 'squash' | 'fixup';

export interface TidyStep {
  sha: string;
  action: TidyAction;
  /** New message (reword). */
  message?: string;
  /** Why the model proposes it. */
  why?: string;
}

/**
 * The model's answer, one line per commit in the new order: "<action> <sha> | <new message> | <why>".
 * Made safe: never drop nor edit (kept as pick), the first step is never melded, unknown or repeated
 * commits ignored, forgotten ones kept as pick at their place. Undefined when no line was understood.
 */
export function parseTidy(text: string, commits: { sha: string; short: string }[]): TidyStep[] | undefined {
  const out: TidyStep[] = [];
  const seen = new Set<string>();
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const l = raw.replace(/`/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s*/, '').trim();
    const m = /^(pick|reword|squash|fixup|drop|edit|p|r|s|f|d|e)\s+([0-9a-f]{4,40})\b\s*(.*)$/i.exec(l);
    if (!m) {
      continue;
    }
    const c = commits.find((x) => x.sha.startsWith(m[2].toLowerCase()) || m[2].toLowerCase().startsWith(x.short));
    if (!c || seen.has(c.sha)) {
      continue;
    }
    seen.add(c.sha);
    const [, msg = '', ...why] = m[3].split('|').map((x) => x.trim());
    const verb = ({ p: 'pick', r: 'reword', s: 'squash', f: 'fixup', d: 'drop', e: 'edit' } as Record<string, string>)[m[1].toLowerCase()] ?? m[1].toLowerCase();
    let action: TidyAction = verb === 'drop' || verb === 'edit' ? 'pick' : (verb as TidyAction);
    const message = msg.replace(/^["']|["']$/g, '').trim();
    if (action === 'pick' && message) {
      action = 'reword';
    }
    const step: TidyStep = { sha: c.sha, action };
    if (action === 'reword' && message) {
      step.message = message;
    } else if (action === 'reword') {
      step.action = 'pick';
    }
    const reason = why.join(' | ').trim();
    if (reason) {
      step.why = reason;
    }
    out.push(step);
  }
  if (!out.length) {
    return undefined;
  }
  // Forgotten commits: kept as they are, at their original place among the others.
  commits.forEach((c, i) => {
    if (!seen.has(c.sha)) {
      out.splice(Math.min(i, out.length), 0, { sha: c.sha, action: 'pick' });
    }
  });
  if (out[0].action === 'squash' || out[0].action === 'fixup') {
    out[0].action = 'pick';
  }
  return out;
}

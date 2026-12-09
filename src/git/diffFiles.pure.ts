/** A unified diff (`git diff`) cut per file. */

export interface FileDiff {
  /** Path after the change (rename target, "+++ b/x", else "--- a/x"). */
  path: string;
  /** The file's lines, from "diff --git" on (a binary patch's blank lines included). */
  lines: string[];
}

/** Path after the change; git's tab after a path with spaces dropped. */
export function pathOf(lines: string[]): string {
  const clean = (p: string) => p.replace(/\t$/, '');
  for (const [prefix, strip] of [['rename to ', ''], ['copy to ', ''], ['+++ ', 'b/'], ['--- ', 'a/']] as const) {
    const l = lines.find((x) => x.startsWith(prefix));
    const p = l && clean(l.slice(prefix.length));
    if (p && p !== '/dev/null') {
      return strip && p.startsWith(strip) ? p.slice(strip.length) : p;
    }
  }
  return (/^diff --git a\/(.+) b\//.exec(lines[0] ?? '') ?? [])[1] ?? lines[0] ?? '';
}

export function fileDiffs(patch: string): FileDiff[] {
  const files: string[][] = [];
  // Lines keep their \r (CRLF files) and blank lines (they end a binary patch's blocks): a patch rebuilt
  // from them must apply. Only the newline that ends the whole diff is dropped.
  for (const line of patch.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      files.push([]);
    }
    files[files.length - 1]?.push(line);
  }
  return files.map((lines) => ({ path: pathOf(lines), lines }));
}

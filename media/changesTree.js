// @ts-check
// Folder tree of the Changes view (pure logic; media/changes.js renders it): window.glTree.
(function (root) {
  /**
   * @typedef {{ path: string, added?: number, deleted?: number }} FileLike
   * @typedef {{ kind: 'dir', name: string, path: string, children: Node[], files: number, added: number, deleted: number } | { kind: 'file', file: FileLike }} Node
   * @typedef {{ dirs: Map<string, Folder>, files: FileLike[] }} Folder
   */

  const byName = (/** @type {string} */ a, /** @type {string} */ b) => a.localeCompare(b);
  const base = (/** @type {string} */ p) => p.slice(p.lastIndexOf('/') + 1);

  /**
   * Files as a folder tree: folders first, then files, each by name. A folder whose only content is one
   * folder merges with it ("src/kerwin_direct"), like VS Code's compact folders.
   * @param {FileLike[]} files
   * @returns {Node[]}
   */
  function buildTree(files) {
    /** @type {Folder} */
    const top = { dirs: new Map(), files: [] };
    for (const file of files) {
      const parts = file.path.split('/');
      let at = top;
      for (const part of parts.slice(0, -1)) {
        let next = at.dirs.get(part);
        if (!next) at.dirs.set(part, (next = { dirs: new Map(), files: [] }));
        at = next;
      }
      at.files.push(file);
    }
    return convert(top, '');
  }

  /** @returns {Node[]} */
  function convert(/** @type {Folder} */ folder, /** @type {string} */ prefix) {
    /** @type {Node[]} */
    const dirs = [...folder.dirs.keys()].sort(byName).map((name) => {
      let label = name;
      let at = /** @type {Folder} */ (folder.dirs.get(name));
      while (!at.files.length && at.dirs.size === 1) {
        const [[child, next]] = at.dirs;
        label += `/${child}`;
        at = next;
      }
      const path = prefix + label;
      const children = convert(at, `${path}/`);
      return { kind: 'dir', name: label, path, children, files: count(children), added: sum(children, 'added'), deleted: sum(children, 'deleted') };
    });
    /** @type {Node[]} */
    const files = folder.files.slice().sort((a, b) => byName(base(a.path), base(b.path))).map((file) => ({ kind: 'file', file }));
    return dirs.concat(files);
  }

  const count = (/** @type {Node[]} */ nodes) => nodes.reduce((n, c) => n + (c.kind === 'dir' ? c.files : 1), 0);
  /** Lines added or deleted under the nodes (files without a count, like untracked ones, add 0). */
  const sum = (/** @type {Node[]} */ nodes, /** @type {'added' | 'deleted'} */ k) =>
    nodes.reduce((n, c) => n + (c.kind === 'dir' ? c[k] : c.file[k] || 0), 0);

  /**
   * Every file path under a node, in tree order.
   * @param {Node} node
   * @returns {string[]}
   */
  function pathsUnder(node) {
    return node.kind === 'file' ? [node.file.path] : node.children.flatMap(pathsUnder);
  }

  /**
   * Selection keys ("group\npath") that are not files under a folder of the group: what stays selected
   * when the folder is collapsed (its files are no longer visible, so actions must not reach them).
   * @param {Iterable<string>} keys
   * @param {string} group
   * @param {string} dir
   * @returns {string[]}
   */
  function outside(keys, group, dir) {
    const prefix = `${group}\n${dir}/`;
    return [...keys].filter((k) => !k.startsWith(prefix));
  }

  /**
   * Every folder path of a tree, parents before children.
   * @param {Node[]} nodes
   * @returns {string[]}
   */
  function dirPaths(nodes) {
    return nodes.flatMap((n) => (n.kind === 'dir' ? [n.path, ...dirPaths(n.children)] : []));
  }

  const glTree = { buildTree, pathsUnder, outside, dirPaths };
  // @ts-ignore
  root.glTree = glTree;
  // @ts-ignore
  if (typeof module !== 'undefined') module.exports = glTree;
})(typeof window !== 'undefined' ? window : globalThis);

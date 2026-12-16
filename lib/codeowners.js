// Resolves who owns a path under a CODEOWNERS file, following GitHub's rules:
// gitignore-style patterns, and the last matching line wins. A matching line
// with no owners leaves the path unowned. GitHub doesn't support `!` negation
// or `[ ]` ranges in CODEOWNERS, so neither is handled here.

function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        i++;
        out += '(?:.*/)?'; // `**/`: zero or more directories
      } else {
        out += '.*';
      }
    } else if (c === '*') {
      out += '[^/]*';
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return out;
}

function patternToRegExp(pattern) {
  let p = pattern;
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.slice(0, -1);
  // A slash at the start or in the middle anchors the pattern to the repo root.
  const anchored = p.includes('/');
  if (p.startsWith('/')) p = p.slice(1);
  const prefix = anchored ? '^' : '^(?:.*/)?';
  // `dir/` matches what's under dir; `dir/*` matches dir's direct files only
  // (GitHub's documented exception to gitignore); anything else matches the
  // path itself or, when it names a directory, everything under it.
  const suffix = dirOnly ? '/.*$' : p.endsWith('/*') ? '$' : '(?:/.*)?$';
  return new RegExp(prefix + globToRegExp(p) + suffix);
}

/**
 * @param {string} text the CODEOWNERS file
 * @returns {(path: string) => string[]} the owners of a repo path ([] if none)
 */
export function parseCodeowners(text) {
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    rules.push({ regexp: patternToRegExp(pattern.replace(/\\#/g, '#')), owners });
  }
  return (path) => {
    for (let i = rules.length - 1; i >= 0; i--) {
      if (rules[i].regexp.test(path)) return rules[i].owners;
    }
    return [];
  };
}

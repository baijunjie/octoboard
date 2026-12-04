/** `path` as it is pasted: a path with whitespace is quoted as a POSIX shell does, as a terminal quotes a file dropped
 * on it, since an agent splits an unquoted one at the space. */
export function pastedPath(path: string): string {
  return /\s/.test(path) ? `'${path.replaceAll("'", "'\\''")}'` : path;
}

/** The path `pasted` stands for, out of the single quotes `pastedPath` puts a path with whitespace in. */
export function unquotedPath(pasted: string): string {
  return /^'.*'$/su.test(pasted) ? pasted.slice(1, -1).replaceAll("'\\''", "'") : pasted;
}

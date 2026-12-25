export function baseName(path: string): string {
  return path.split(/[\\/]/).at(-1) || path;
}

/** The path of a repository below the open folder, written the same on every system. */
export function nameIn(folder: string, root: string): string {
  return root.slice(folder.length + 1).replaceAll('\\', '/');
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

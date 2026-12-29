/** Storage keys hold at most 128 characters and a path can be longer. An http origin has no `crypto.subtle`, so this is FNV-1a. */
export function hashText(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16);
}

export function folderStorageKey(prefix: string, folder: string): string {
  return `${prefix}.${hashText(folder)}`;
}

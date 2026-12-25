/** The conflict marker a line starts with, such as `<<<<<<<`, else nothing. Git writes 7 characters, and more for some files. */
export const markerOf = (line: string): string => /^([<|=>])\1{6,}(?= |$)/.exec(line)?.[0] ?? '';

/** The first or last line of a conflict. A `=======` or `|||||||` line alone is ordinary text, such as under a heading. */
export const isConflictEnd = (line: string): boolean => /^(<{7,}|>{7,}) /.test(line);

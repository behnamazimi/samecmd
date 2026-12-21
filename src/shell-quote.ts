/** Quotes `arg` for sh, leaving plain words as they are. */
export function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_/.,:=+@%-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

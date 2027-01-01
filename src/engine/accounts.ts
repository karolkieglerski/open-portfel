// Account naming/type helpers. IKE/IKZE is a flag (Account.kind / Portfolio.kind),
// not a suffix in the account name — imports and dropdowns should show clean names
// with a type badge instead of "IKZE XTB" / "mBank IKE".

export type AccountKind = 'IKE' | 'IKZE' | 'regular' | 'physical' | 'bonds' | 'crypto' | 'cash';

/** Detect an IKE/IKZE marker embedded in a free-text account name. IKZE checked first (contains "IKZE"). */
export function kindFromName(name: string): 'IKE' | 'IKZE' | null {
  if (/\bIKZE\b/i.test(name)) return 'IKZE';
  if (/\bIKE\b/i.test(name)) return 'IKE';
  return null;
}

/** Remove IKE/IKZE tokens and leftover separators from an account name. */
export function stripKindMarkers(name: string): string {
  return name
    .replace(/\bIKZE\b/gi, ' ')
    .replace(/\bIKE\b/g, ' ')
    .replace(/[\s\-–_·:]+/g, ' ')
    .trim();
}

/**
 * Rename an account across the whole ledger: config.accounts, operations
 * (account + cashAccount within the portfolio) and PIT-38 setting keys.
 * Returns the number of operations touched. Mutates `state`-like objects passed in.
 */
export function renameAccountReferences(
  operations: { portfolio: string; account?: string; cashAccount?: string }[],
  portfolio: string,
  oldName: string,
  newName: string,
): number {
  let touched = 0;
  for (const o of operations) {
    if (o.portfolio !== portfolio) continue;
    if (o.account === oldName) {
      o.account = newName;
      touched++;
    }
    if (o.cashAccount === oldName) {
      o.cashAccount = newName;
      touched++;
    }
  }
  return touched;
}

/** Rewrite PIT-38 accountIncluded keys (`portfolio::account`) after a rename. */
export function renamePit38Keys(settings: { accountIncluded?: Record<string, boolean> }, portfolio: string, oldName: string, newName: string) {
  const oldKey = `${portfolio}::${oldName}`;
  const newKey = `${portfolio}::${newName}`;
  if (settings.accountIncluded && oldKey in settings.accountIncluded) {
    const v = settings.accountIncluded[oldKey];
    delete settings.accountIncluded[oldKey];
    settings.accountIncluded[newKey] = v;
  }
}

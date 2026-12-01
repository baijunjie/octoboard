/** A fraction (1 for 100%) as a whole percentage in `language`'s format, as `Intl` words it. */
export function formatPercent(language: string, fraction: number): string {
  return new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 0 }).format(fraction);
}

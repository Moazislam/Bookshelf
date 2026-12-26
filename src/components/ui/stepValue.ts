const decimals = (n: number) => (String(n).split(".")[1] ?? "").length;

/** Move a slider value by whole steps, staying on the step grid without floating-point dust. */
export function stepValue(value: number, by: number, { min, max, step }: { min: number; max: number; step: number }) {
  const next = min + (Math.round((value - min) / step) + by) * step;
  return Number(Math.max(min, Math.min(max, next)).toFixed(Math.max(decimals(step), decimals(min))));
}

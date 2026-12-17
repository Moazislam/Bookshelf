// Compare two sets of five cold starts on the same host and library.
function median(series) {
  const values = (series ?? "").split(",").map(Number);
  if (values.length !== 5 || values.some((ms) => !Number.isFinite(ms) || ms <= 0)) {
    throw new Error("Supply five comma-separated positive millisecond values for each run.");
  }
  return values.sort((a, b) => a - b)[2];
}
const baseline = median(process.argv[2]);
const candidate = median(process.argv[3]);
console.log(`First paint median ${baseline} ms to ${candidate} ms (${((candidate / baseline - 1) * 100).toFixed(1)}%)`);
if (candidate > baseline * 1.2) process.exitCode = 1;

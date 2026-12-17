/** NFR-01: Run against a real server; record hardware/dataset separately. */
const token = process.env.BENCH_TOKEN
const query = process.argv[2] || 'machine OR learning'
const count = Math.max(20, Math.min(1000, Number(process.env.BENCH_ITERATIONS) || 100))
const origin = process.env.API_BASE || 'http://localhost:5001'
if (!token) {
  console.error('Set BENCH_TOKEN to a valid access token in your local shell; do not publish it.')
  process.exit(2)
}
const url = `${origin}/api/search?q=${encodeURIComponent(query)}`
const times = []
for (let i = 0; i < count + 5; i++) {
  const start = performance.now()
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!response.ok) {
    console.error('HTTP', response.status, 'Benchmark stopped. Ensure authenticated backend is running.')
    process.exit(1)
  }
  await response.json()
  if (i >= 5) times.push(performance.now() - start)
}
times.sort((a, b) => a - b)
const p95 = times[Math.ceil(times.length * 0.95) - 1]
const avg = times.reduce((a, b) => a + b, 0) / times.length
console.log(JSON.stringify({ query, iterations: count, p95_ms: Math.round(p95), mean_ms: Math.round(avg),
  min_ms: Math.round(times[0]), max_ms: Math.round(times.at(-1)), meets_two_second_target: p95 <= 2000 }, null, 2))

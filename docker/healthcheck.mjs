// Container health check: exit 0 when /api/health answers 200 with a version, else 1. No curl in the image.
const port = process.env.WV_PORT || '8080';
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(4000) });
  const body = await response.json();
  process.exit(response.ok && typeof body.version === 'string' ? 0 : 1);
} catch {
  process.exit(1);
}

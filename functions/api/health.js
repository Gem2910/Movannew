// Lightweight Health Check endpoint (không lộ thông tin nội bộ)
export async function onRequestGet() {
  return Response.json(
    { status: 'ok', ts: Date.now() },
    { headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }
  );
}

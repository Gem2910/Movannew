// Cloudflare Pages Function: GET /api/news
// Giao tiếp 2 chiều HMAC-SHA256 + AES-256-GCM + Cloudflare Edge Cache 60s (tốc độ < 30ms)

const enc = new TextEncoder();
const dec = new TextDecoder();

function toHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromB64(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function decryptPayload(resKey, ivB64, dataB64) {
  const keyBytes = await crypto.subtle.digest('SHA-256', enc.encode(resKey));
  const aesKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) }, aesKey, fromB64(dataB64));
  return JSON.parse(dec.decode(plainBuf));
}

async function fetchAllArticles(env, forceRefresh) {
  const cache = caches.default;
  const cacheKey = new Request('https://movannew-edge-cache.internal/all-articles-v1');

  if (!forceRefresh) {
    const cached = await cache.match(cacheKey);
    if (cached) return await cached.json();
  }

  const ts = String(Date.now());
  const reqSig = await hmacHex(env.BRIDGE_REQ_KEY, `GET:/api/secure/news:${ts}`);
  const upstream = await fetch(env.BRIDGE_URL, {
    headers: { 'x-mv-ts': ts, 'x-mv-sig': reqSig }
  });
  if (!upstream.ok) throw new Error('Upstream rejected');

  const packet = await upstream.json();
  if (!packet || !packet.ts || !packet.iv || !packet.d || !packet.s) throw new Error('Invalid packet');

  const expectedResSig = await hmacHex(env.BRIDGE_RES_KEY, `${packet.ts}.${packet.iv}.${packet.d}`);
  if (!safeEqual(packet.s, expectedResSig)) throw new Error('Key verification failed');

  const allItems = await decryptPayload(env.BRIDGE_RES_KEY, packet.iv, packet.d);
  // Ưu tiên bài mới nhất có hình ảnh lên trên
  allItems.sort((a, b) => {
    const ha = a.image ? 1 : 0;
    const hb = b.image ? 1 : 0;
    if (hb !== ha) return hb - ha;
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });

  await cache.put(cacheKey, new Response(JSON.stringify(allItems), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' }
  }));
  return allItems;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const category = (url.searchParams.get('category') || 'all').trim();
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  const limit = Math.min(500, Math.max(1, parseInt(url.searchParams.get('limit') || '24', 10) || 24));
  const refresh = url.searchParams.get('refresh') === '1';

  if (!env.BRIDGE_URL || !env.BRIDGE_REQ_KEY || !env.BRIDGE_RES_KEY) {
    return Response.json({ success: false, error: 'Service unavailable' }, { status: 503 });
  }

  try {
    const allItems = await fetchAllArticles(env, refresh);
    const categories = {};
    for (const item of allItems) {
      categories[item.category] = (categories[item.category] || 0) + 1;
    }

    let filtered = allItems;
    if (category && category !== 'all') filtered = filtered.filter(x => x.category === category);
    if (q) {
      filtered = filtered.filter(x =>
        x.title.toLowerCase().includes(q) ||
        x.source.toLowerCase().includes(q) ||
        x.category.toLowerCase().includes(q)
      );
    }

    const total = filtered.length;
    const start = (page - 1) * limit;
    const articles = filtered.slice(start, start + limit);

    return Response.json({
      success: true,
      total,
      totalAll: allItems.length,
      page,
      limit,
      categories,
      articles
    }, {
      headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=120' }
    });
  } catch {
    return Response.json({ success: false, error: 'Unable to load feed' }, { status: 500 });
  }
}

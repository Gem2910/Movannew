// Cloudflare Pages Function: GET /api/news
// Giao tiếp 2 chiều có ký HMAC-SHA256 + giải mã AES-256-GCM (không lộ thông tin DB hay khóa ra trình duyệt)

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
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toHex(sig);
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
  const iv = fromB64(ivB64);
  const combined = fromB64(dataB64);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, combined);
  return JSON.parse(dec.decode(plainBuf));
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const category = (url.searchParams.get('category') || 'all').trim();
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '24', 10) || 24));

  const bridgeUrl = env.BRIDGE_URL;
  const reqKey = env.BRIDGE_REQ_KEY;
  const resKey = env.BRIDGE_RES_KEY;

  if (!bridgeUrl || !reqKey || !resKey) {
    return Response.json({ success: false, error: 'Service unavailable' }, { status: 503 });
  }

  try {
    // 1. Ký chiều gửi đi bằng reqKey
    const ts = String(Date.now());
    const reqSig = await hmacHex(reqKey, `GET:/api/secure/news:${ts}`);

    const upstream = await fetch(bridgeUrl, {
      headers: {
        'x-mv-ts': ts,
        'x-mv-sig': reqSig
      }
    });
    if (!upstream.ok) {
      return Response.json({ success: false, error: 'Upstream rejected' }, { status: 502 });
    }

    const packet = await upstream.json();
    if (!packet || !packet.ts || !packet.iv || !packet.d || !packet.s) {
      return Response.json({ success: false, error: 'Invalid packet' }, { status: 502 });
    }

    // 2. Kiểm tra chữ ký chiều trả về bằng resKey (chống giả mạo / sai khóa)
    const expectedResSig = await hmacHex(resKey, `${packet.ts}.${packet.iv}.${packet.d}`);
    if (!safeEqual(packet.s, expectedResSig)) {
      return Response.json({ success: false, error: 'Key verification failed' }, { status: 403 });
    }

    // 3. Giải mã payload AES-256-GCM về dữ liệu tin tức
    const allItems = await decryptPayload(resKey, packet.iv, packet.d);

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

    // Ưu tiên bài mới nhất có hình ảnh lên trên, sau đó tới các bài còn lại (mới nhất trước)
    filtered.sort((a, b) => {
      const ha = a.image ? 1 : 0;
      const hb = b.image ? 1 : 0;
      if (hb !== ha) return hb - ha;
      return (Number(b.id) || 0) - (Number(a.id) || 0);
    });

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
      headers: { 'Cache-Control': 'public, max-age=30' }
    });
  } catch {
    return Response.json({ success: false, error: 'Unable to load feed' }, { status: 500 });
  }
}

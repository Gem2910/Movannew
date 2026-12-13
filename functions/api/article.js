// Cloudflare Pages Function: /api/article?url=...
// Fetches & extracts clean readable article paragraphs on the Edge (cached 24h)

function stripTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractArticle(html) {
  // Prefer <article> or main content container if present
  const artMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)
    || html.match(/<div[^>]+class="[^"]*(?:fck_detail|detail-content|article-body|entry-content|post-content|singular-content|content-detail|article__body)[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  const scope = artMatch ? artMatch[1] : html;

  const paragraphs = [];
  const pRegex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = pRegex.exec(scope)) !== null) {
    const text = stripTags(m[1]);
    if (text.length >= 40 && !/^(ảnh|nguồn|xem thêm|đọc thêm|bình luận|chia sẻ|theo dõi|copyright|©)/i.test(text)) {
      if (!paragraphs.includes(text)) paragraphs.push(text);
    }
    if (paragraphs.length >= 25) break;
  }

  // Fallback: extract meta description if paragraphs are too few
  if (paragraphs.length < 2) {
    const metaDesc = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i);
    if (metaDesc && metaDesc[1]) {
      const cleanDesc = stripTags(metaDesc[1]);
      if (cleanDesc && !paragraphs.includes(cleanDesc)) paragraphs.unshift(cleanDesc);
    }
  }

  const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  return {
    image: ogImg ? ogImg[1] : '',
    paragraphs
  };
}

export async function onRequestGet(context) {
  const { request } = context;
  const reqUrl = new URL(request.url);
  const targetUrl = reqUrl.searchParams.get('url') || '';

  if (!targetUrl) {
    return new Response(JSON.stringify({ success: false, error: 'Missing url' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Invalid protocol');
  } catch {
    return new Response(JSON.stringify({ success: false, error: 'Invalid url' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }

  // Check Cloudflare Edge Cache (24h)
  const cache = caches.default;
  const cacheKey = new Request(reqUrl.toString(), { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(parsed.href, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; MovanNewsReader/1.0; +https://news.movan.id.vn)',
        'Accept': 'text/html,application/xhtml+xml'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const extracted = extractArticle(html);

    const out = new Response(JSON.stringify({
      success: true,
      image: extracted.image,
      paragraphs: extracted.paragraphs
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=86400'
      }
    });
    context.waitUntil(cache.put(cacheKey, out.clone()));
    return out;
  } catch (e) {
    return new Response(JSON.stringify({ success: false, paragraphs: [], error: e.message }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' }
    });
  }
}

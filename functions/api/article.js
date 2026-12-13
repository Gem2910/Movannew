// Cloudflare Pages Function: /api/article?url=...&title=...
// 1. Fetches & extracts clean readable text from source URL
// 2. Summarizes into original Vietnamese key points via Cloudflare Workers AI (env.AI)
// 3. Caches result 24h on Cloudflare Edge so each article costs AI Neurons only once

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
    if (paragraphs.length >= 20) break;
  }

  if (paragraphs.length < 2) {
    const metaDesc = html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i);
    if (metaDesc && metaDesc[1]) {
      const cleanDesc = stripTags(metaDesc[1]);
      if (cleanDesc && !paragraphs.includes(cleanDesc)) paragraphs.unshift(cleanDesc);
    }
  }

  const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  return { image: ogImg ? ogImg[1] : '', paragraphs };
}

async function summarizeWithAI(env, title, paragraphs) {
  if (!env || !env.AI || !paragraphs.length) return null;
  const sourceText = paragraphs.join('\n').slice(0, 3200);
  try {
    const aiRes = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
      messages: [
        {
          role: 'system',
          content: 'Bạn là biên tập viên báo chí chuyên nghiệp của Movan News. Hãy đọc nội dung bài viết và viết lại thành bản tin tóm tắt hoàn toàn bằng tiếng Việt tự nhiên, khách quan, KHÔNG sao chép nguyên văn. Trả về đúng JSON hợp lệ với 3 trường: {"lead": "đoạn mở đầu 2-3 câu tóm gọn sự kiện", "keyPoints": ["ý chính 1", "ý chính 2", "ý chính 3", "ý chính 4"], "takeaway": "1-2 câu nhận định hoặc tác động chính cho người đọc"}. Chỉ trả về JSON, không thêm markdown.'
        },
        {
          role: 'user',
          content: `Tiêu đề: ${title || ''}\n\nNội dung gốc:\n${sourceText}`
        }
      ],
      max_tokens: 650,
      temperature: 0.3
    });

    const raw = String(aiRes?.response || '').trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    if (parsed && (parsed.lead || (Array.isArray(parsed.keyPoints) && parsed.keyPoints.length))) {
      return {
        lead: String(parsed.lead || '').trim(),
        keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.map(x => String(x || '').trim()).filter(Boolean).slice(0, 6) : [],
        takeaway: String(parsed.takeaway || '').trim()
      };
    }
  } catch {}
  return null;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const reqUrl = new URL(request.url);
  const targetUrl = reqUrl.searchParams.get('url') || '';
  const title = reqUrl.searchParams.get('title') || '';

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
    const aiSummary = await summarizeWithAI(env, title, extracted.paragraphs);

    const out = new Response(JSON.stringify({
      success: true,
      image: extracted.image,
      aiSummary,
      paragraphs: extracted.paragraphs.slice(0, 8)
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
    return new Response(JSON.stringify({ success: false, aiSummary: null, paragraphs: [], error: e.message }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' }
    });
  }
}

// Cloudflare Pages Function: GET /api/news -> đọc trực tiếp từ https://db.movan.id.vn (NocoDB)
export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const category = (url.searchParams.get('category') || 'all').trim();
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '24', 10) || 24));

  const nocoBase = (env.NOCODB_URL || 'https://db.movan.id.vn').replace(/\/+$/, '');
  const tableId = env.NOCODB_NEWS_TABLE_ID || 'mlt5hbyq1uk4plu';
  const token = env.NOCODB_TOKEN;

  if (!token) {
    return Response.json({ success: false, error: 'Missing NOCODB_TOKEN in Cloudflare Pages env' }, { status: 500 });
  }

  try {
    const res = await fetch(`${nocoBase}/api/v2/tables/${tableId}/records?limit=500&sort=-Id`, {
      headers: { 'xc-token': token },
      cf: { cacheTtl: 30, cacheEverything: true }
    });
    if (!res.ok) throw new Error(`NocoDB HTTP ${res.status}`);
    const json = await res.json();

    const allItems = (json.list || []).map(r => ({
      id: r.Id,
      title: r['Tiêu đề'] || '',
      category: r['Chuyên mục'] || 'IT',
      source: r['Nguồn'] || '',
      link: r['Link'] || '',
      created_at: r['Ngày cào'] || r.CreatedAt || ''
    })).filter(x => x.title);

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
      storage: 'db.movan.id.vn',
      total,
      totalAll: allItems.length,
      page,
      limit,
      categories,
      articles
    }, {
      headers: { 'Cache-Control': 'public, max-age=30' }
    });
  } catch (err) {
    return Response.json({ success: false, error: err.message }, { status: 500 });
  }
}

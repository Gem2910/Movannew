// Movannew — Web Tin Tức Độc Lập (lấy dữ liệu trực tiếp từ NocoDB)
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Load .env đơn giản (không cần dotenv)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
}

const PORT = parseInt(process.env.PORT || '3010', 10);
const NEWS_TABLE_ID = process.env.NOCODB_NEWS_TABLE_ID || 'mlt5hbyq1uk4plu';

function getNocoConfig() {
    if (process.env.NOCODB_TOKEN) {
        return {
            baseUrl: (process.env.NOCODB_URL || 'http://127.0.0.1:8080').replace(/\/+$/, ''),
            token: process.env.NOCODB_TOKEN
        };
    }
    const candidates = [
        path.join(__dirname, 'nocodb_config.json'),
        '/home/movan/Backend/data/.nocodb_config.json',
        '/home/mova/Backend/data/.nocodb_config.json'
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) {
            const c = JSON.parse(fs.readFileSync(p, 'utf8'));
            if (c.apiToken) {
                return { baseUrl: (c.baseUrl || 'http://127.0.0.1:8080').replace(/\/+$/, ''), token: c.apiToken };
            }
        }
    }
    throw new Error('Chưa cấu hình NOCODB_TOKEN (.env hoặc nocodb_config.json)');
}

let cache = null;

async function fetchNocoNews(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cache && (now - cache.ts < 30000)) return cache.list;

    const cfg = getNocoConfig();
    const res = await fetch(`${cfg.baseUrl}/api/v2/tables/${NEWS_TABLE_ID}/records?limit=500&sort=-Id`, {
        headers: { 'xc-token': cfg.token }
    });
    if (!res.ok) throw new Error(`NocoDB HTTP ${res.status}`);
    const json = await res.json();
    const list = (json.list || []).map(r => ({
        id: r.Id,
        title: r['Tiêu đề'] || '',
        category: r['Chuyên mục'] || 'IT',
        source: r['Nguồn'] || '',
        link: r['Link'] || '',
        created_at: r['Ngày cào'] || r.CreatedAt || ''
    })).filter(x => x.title);

    cache = { ts: now, list };
    return list;
}

function sendJson(req, res, status, payload) {
    const body = Buffer.from(JSON.stringify(payload));
    const ae = req.headers['accept-encoding'] || '';
    if (ae.includes('gzip') && body.length > 512) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip' });
        res.end(zlib.gzipSync(body));
    } else {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(body);
    }
}

const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://localhost:${PORT}`);
    const p = urlObj.pathname;

    if (p === '/api/news' && req.method === 'GET') {
        try {
            const category = (urlObj.searchParams.get('category') || 'all').trim();
            const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
            const page = Math.max(1, parseInt(urlObj.searchParams.get('page') || '1', 10) || 1);
            const limit = Math.min(100, Math.max(1, parseInt(urlObj.searchParams.get('limit') || '24', 10) || 24));
            const refresh = urlObj.searchParams.get('refresh') === '1';

            const allItems = await fetchNocoNews(refresh);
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

            sendJson(req, res, 200, {
                success: true,
                storage: 'nocodb',
                total,
                totalAll: allItems.length,
                page,
                limit,
                categories,
                articles
            });
        } catch (err) {
            sendJson(req, res, 500, { success: false, error: err.message });
        }
        return;
    }

    if ((p === '/' || p === '/index.html') && (req.method === 'GET' || req.method === 'HEAD')) {
        const htmlPath = path.join(__dirname, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(htmlPath).pipe(res);
        return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Movannew] News server running at http://0.0.0.0:${PORT}`);
});

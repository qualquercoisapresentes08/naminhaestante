const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://mumlpwouvzqeqlfbibpi.supabase.co').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_mLzmCf4JY9TlpJTuJG5TBA_AALiuuka';

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeUsername(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^@+/, '')
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^\.+|\.+$/g, '');
}

module.exports = async function handler(req, res) {
  const host = req.headers?.host || 'naminhaestante.com.br';
  const proto = req.headers?.['x-forwarded-proto'] || 'https';
  const origin = `${proto}://${host}`;

  let profiles = [];
  try {
    const headers = {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`
    };
    let response = await fetch(
      `${SUPABASE_URL}/rest/v1/public_profiles?select=username,updated_at&order=updated_at.desc&limit=500`,
      { headers }
    );
    if (!response.ok) {
      response = await fetch(
        `${SUPABASE_URL}/rest/v1/profile_settings?select=username,updated_at&order=updated_at.desc&limit=500`,
        { headers }
      );
    }
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data)) profiles = data;
    }
  } catch (_) {}

  const EDITORIAL_VITRINE_SLUGS = [
    'vitrine_atual',
    'vitrine_kafka',
    'vitrine_docente',
    'vitrine_academica',
    'vitrine_classicos'
  ];

  const urls = [
    `<url><loc>${escapeXml(origin)}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
    ...EDITORIAL_VITRINE_SLUGS.map(
      (vSlug) => `<url><loc>${escapeXml(`${origin}/${vSlug}`)}</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>`
    )
  ];

  const seen = new Set(EDITORIAL_VITRINE_SLUGS);
  for (const row of profiles) {
    if (String(row.id || '').startsWith('demo_')) continue;
    const slug = normalizeUsername(row.username);
    if (!slug || seen.has(slug)) continue;
    if (['leitoracriativa', 'marileituras', 'lucas.books', 'biaentrepaginas'].includes(slug)) continue;
    seen.add(slug);
    const lastmod = row.updated_at ? new Date(row.updated_at).toISOString().split('T')[0] : '';
    urls.push(
      `<url><loc>${escapeXml(`${origin}/${encodeURIComponent(slug)}`)}</loc>${lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ''}<changefreq>daily</changefreq><priority>0.8</priority></url>`
    );
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`;

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
  res.status(200).send(xml);
};

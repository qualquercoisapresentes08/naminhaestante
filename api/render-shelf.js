const fs = require('fs');
const path = require('path');

const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://mumlpwouvzqeqlfbibpi.supabase.co').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_mLzmCf4JY9TlpJTuJG5TBA_AALiuuka';
const AMAZON_TAG = 'qualquercoi05-20';
const DEFAULT_OG_IMAGE = 'https://images.unsplash.com/photo-1512820790803-83ca734da794?auto=format&fit=crop&w=1200&q=80';
const META_CLUB_KEY = 'nme_account_meta';
const STATIC_EXT_RE = /\.(html|js|css|txt|xml|json|sql|ico|png|jpg|jpeg|webp|svg|gif|map)$/i;

const FALLBACK_SHOWCASE = {
  profile: {
    id: 'demo_user_leitoracriativa',
    name: 'Clara Mendes',
    username: 'leitoracriativa',
    bio: 'Curadora literária, apaixonada por ficção contemporânea, suspense psicológico e clubes de leitura.',
    avatar_url: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=400&q=80',
    instagram_url: 'https://instagram.com/leitoracriativa',
    clubs: []
  },
  books: [
    {
      id: 'book_tudo_e_rio',
      title: 'Tudo é Rio',
      author: 'Carla Madeira',
      cover_url: 'https://covers.openlibrary.org/b/isbn/9786555871784-L.jpg',
      shelf: 'read',
      rating: 5,
      progress: 100,
      synopsis: 'Com uma narrativa poética, visceral e arrebatadora, Carla Madeira constrói a história do casal Dalva e Venâncio.',
      review: 'Uma das estreias mais impactantes da literatura brasileira recente.',
      isbn: '9786555871784',
      superIndico: true
    }
  ],
  comments: []
};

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

function safeInstagramUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (/^@[a-z0-9._]{1,30}$/i.test(val)) {
    return `https://instagram.com/${val.replace(/^@+/, '').toLowerCase()}`;
  }
  const candidate = /^https?:\/\//i.test(val) ? val : (/^(www\.)?instagram\.com\//i.test(val) ? `https://${val}` : '');
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'instagram.com') return '';
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/') return '';
    return `https://instagram.com${cleanPath}`;
  } catch (_) {
    return '';
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function isHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim());
}

function safeHref(url, fallback = '#') {
  const s = String(url || '').trim();
  if (/^(https?:\/\/|data:image\/)/i.test(s)) return s;
  return fallback;
}

function buildAmazonBookUrl(book) {
  const query = encodeURIComponent(`${book.title || ''} ${book.author || ''}`.trim());
  return `https://www.amazon.com.br/s?k=${query}&i=stripbooks&tag=${AMAZON_TAG}`;
}

function extractAccountMeta(rawClubs) {
  const arr = Array.isArray(rawClubs) ? rawClubs : [];
  let superIndicoIds = [];
  let bookTags = {};
  let lifeCatalogCount = 0;
  let lifeCatalogCustomized = false;
  let readingClub = null;
  const visibleClubs = [];
  for (const item of arr) {
    if (item && item._meta === META_CLUB_KEY) {
      if (Array.isArray(item.superIndicoIds)) {
        superIndicoIds = item.superIndicoIds.map((id) => String(id));
      }
      if (item.bookTags && typeof item.bookTags === 'object' && !Array.isArray(item.bookTags)) {
        bookTags = item.bookTags;
      }
      if (Array.isArray(item.lifeCatalog)) {
        lifeCatalogCount = item.lifeCatalog.length;
      }
      if (typeof item.lifeCatalogCustomized === 'boolean') {
        lifeCatalogCustomized = item.lifeCatalogCustomized;
      }
      if (item.readingClub && typeof item.readingClub === 'object') {
        readingClub = item.readingClub;
      }
      continue;
    }
    if (item && item.name) {
      visibleClubs.push(item);
    }
  }
  return { superIndicoIds, bookTags, lifeCatalogCount, lifeCatalogCustomized, readingClub, visibleClubs };
}

function loadEditorialVitrines() {
  const candidates = [
    path.join(process.cwd(), 'data', 'vitrines-editoriais.json'),
    path.join(__dirname, '..', 'data', 'vitrines-editoriais.json')
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
  }
  return [];
}

function loadPresetLifeCatalogCount(cleanUser) {
  if (cleanUser !== 'mona_vasco') return 0;
  const candidates = [
    path.join(process.cwd(), 'data', 'acervo-mona_vasco.json'),
    path.join(__dirname, '..', 'data', 'acervo-mona_vasco.json')
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (Array.isArray(parsed)) return parsed.length;
      }
    } catch (_) {}
  }
  return 0;
}

function loadTemplateHtml() {
  const candidates = [
    path.join(process.cwd(), 'shelf-template.html'),
    path.join(__dirname, '..', 'shelf-template.html'),
    path.join(process.cwd(), 'index.html'),
    path.join(__dirname, '..', 'index.html')
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8');
    }
  }
  return '';
}

async function supabaseGet(endpoint) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`
      },
      signal: controller.signal
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchPublicProfileRow(filterQuery) {
  const fields = 'id,name,username,bio,avatar_url,instagram_url,clubs,updated_at';
  const suffix = filterQuery ? `${filterQuery}&` : '';
  const viewRows = await supabaseGet(`public_profiles?${suffix}select=${fields}&limit=1`);
  if (Array.isArray(viewRows)) return viewRows[0] || null;
  const fallbackRows = await supabaseGet(`profile_settings?${suffix}select=${fields}&limit=1`);
  return (Array.isArray(fallbackRows) && fallbackRows[0]) ? fallbackRows[0] : null;
}

async function fetchShelfData(targetUsername) {
  const cleanUser = normalizeUsername(targetUsername) || 'vitrine_atual';
  const vitrines = loadEditorialVitrines();
  const matchedVitrine = vitrines.find((v) => normalizeUsername(v.profile?.username || v.userId) === cleanUser);
  if (matchedVitrine) {
    const vProfile = matchedVitrine.profile || {};
    const vBooks = (matchedVitrine.books || []).map((b) => ({
      ...b,
      cover_url: b.coverUrl || b.cover_url || ''
    }));
    return {
      found: true,
      profile: {
        id: matchedVitrine.userId || cleanUser,
        name: vProfile.name || cleanUser,
        username: normalizeUsername(vProfile.username || cleanUser),
        bio: vProfile.bio || '',
        avatar_url: vProfile.avatarUrl || '',
        instagram_url: vProfile.instagramUrl || '',
        clubs: matchedVitrine.clubs || []
      },
      books: vBooks,
      comments: [],
      superIndicoIds: vBooks.filter((b) => b.superIndico).map((b) => String(b.id)),
      lifeCount: 0
    };
  }

  let profile = await fetchPublicProfileRow(`username=eq.${encodeURIComponent(cleanUser)}`);
  if (!profile && !targetUsername) {
    profile = await fetchPublicProfileRow('order=updated_at.asc');
  }

  if (!profile) {
    if (cleanUser === 'mona_vasco') {
      return {
        found: false,
        profile: {
          id: 'preset_mona_vasco',
          name: 'Mona Vasco',
          username: 'mona_vasco',
          bio: 'Acervo literário com os livros marcantes da vida inteira organizados por gênero.',
          avatar_url: '',
          instagram_url: '',
          clubs: []
        },
        books: [],
        comments: [],
        superIndicoIds: [],
        lifeCount: loadPresetLifeCatalogCount('mona_vasco')
      };
    }
    if (!targetUsername || cleanUser === 'leitoracriativa') {
      return {
        found: false,
        profile: FALLBACK_SHOWCASE.profile,
        books: FALLBACK_SHOWCASE.books,
        comments: [],
        superIndicoIds: ['book_tudo_e_rio'],
        lifeCount: 0
      };
    }
    return null;
  }

  const meta = extractAccountMeta(profile.clubs);
  const superSet = new Set(meta.superIndicoIds);
  const lifeCount = meta.lifeCatalogCount > 0 || meta.lifeCatalogCustomized
    ? meta.lifeCatalogCount
    : loadPresetLifeCatalogCount(cleanUser);

  const rawBooks = await supabaseGet(
    `books?user_id=eq.${encodeURIComponent(profile.id)}&select=*&order=created_at.desc`
  );
  const books = (Array.isArray(rawBooks) ? rawBooks : []).map((b) => ({
    ...b,
    superIndico: superSet.has(String(b.id)),
    bookTag: meta.bookTags[String(b.id)] || b.bookTag || ''
  }));

  let comments = [];
  if (books.length > 0) {
    const idsParam = books.slice(0, 30).map((b) => String(b.id)).join(',');
    const rawComments = await supabaseGet(
      `comments?book_id=in.(${encodeURIComponent(idsParam)})&select=*&order=created_at.desc&limit=50`
    );
    if (Array.isArray(rawComments)) comments = rawComments;
  }

  return {
    found: true,
    profile,
    books,
    comments,
    superIndicoIds: meta.superIndicoIds
  };
}

function chooseOgImage(profile, books) {
  if (isHttpUrl(profile?.avatar_url)) {
    return profile.avatar_url;
  }
  const bookWithHttpCover = (books || []).find((b) => isHttpUrl(b.cover_url || b.coverUrl));
  if (bookWithHttpCover) {
    return bookWithHttpCover.cover_url || bookWithHttpCover.coverUrl;
  }
  return DEFAULT_OG_IMAGE;
}

function buildJsonLd(profile, books, shelfUrl, origin) {
  const cleanUser = normalizeUsername(profile.username) || 'estante';
  const avatarHttp = isHttpUrl(profile.avatar_url) ? profile.avatar_url : undefined;
  const igHttp = safeInstagramUrl(profile.instagram_url) || undefined;

  const bookItems = (books || []).slice(0, 24).map((b, idx) => {
    const coverHttp = isHttpUrl(b.cover_url || b.coverUrl) ? (b.cover_url || b.coverUrl) : undefined;
    const node = {
      '@type': 'Book',
      name: b.title || '',
      author: {
        '@type': 'Person',
        name: b.author || ''
      },
      ...(b.isbn ? { isbn: b.isbn } : {}),
      ...(coverHttp ? { image: coverHttp } : {}),
      ...(b.synopsis ? { description: b.synopsis } : {})
    };
    if (Number(b.rating) > 0) {
      node.review = {
        '@type': 'Review',
        author: { '@type': 'Person', name: profile.name || cleanUser },
        ...(b.review ? { reviewBody: b.review } : {}),
        reviewRating: {
          '@type': 'Rating',
          ratingValue: Number(b.rating),
          bestRating: 5,
          worstRating: 1
        }
      };
    }
    return {
      '@type': 'ListItem',
      position: idx + 1,
      item: node
    };
  });

  const graph = [
    {
      '@type': 'ProfilePage',
      '@id': `${shelfUrl}#profilepage`,
      url: shelfUrl,
      name: `${profile.name || cleanUser} (@${cleanUser}) — Na Minha Estante`,
      description: profile.bio || `Estante literária de ${profile.name || cleanUser}.`,
      isPartOf: {
        '@type': 'WebSite',
        name: 'Na Minha Estante',
        url: origin
      },
      mainEntity: {
        '@type': 'Person',
        '@id': `${shelfUrl}#person`,
        name: profile.name || cleanUser,
        alternateName: `@${cleanUser}`,
        description: profile.bio || '',
        url: shelfUrl,
        ...(avatarHttp ? { image: avatarHttp } : {}),
        ...(igHttp ? { sameAs: [igHttp] } : {})
      }
    }
  ];

  if (bookItems.length > 0) {
    graph.push({
      '@type': 'ItemList',
      name: `Livros na estante de @${cleanUser}`,
      numberOfItems: bookItems.length,
      itemListElement: bookItems
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph
  };
}

function renderSsrBookCards(books, shelfType) {
  const list = books || [];
  if (list.length === 0) return '';

  return list.map((b) => {
    const title = escapeHtml(b.title || '');
    const author = escapeHtml(b.author || '');
    const synopsis = escapeHtml(b.review || b.synopsis || '');
    const cover = escapeHtml(safeHref(b.cover_url || b.coverUrl, DEFAULT_OG_IMAGE));
    const amazonHref = escapeHtml(buildAmazonBookUrl(b));
    const isSuper = Boolean(b.superIndico);
    const bookTag = String(b.bookTag || '').trim();
    const tagBadgeHtml = bookTag
      ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 border border-stone-200/80 dark:border-stone-700">🏷️ ${escapeHtml(bookTag)}</span>`
      : '';

    if (shelfType === 'reading') {
      return `
        <article class="bg-white dark:bg-stone-900 border border-amber-200/70 dark:border-stone-800 rounded-3xl p-5 sm:p-7 shadow-soft">
          <div class="flex flex-col sm:flex-row gap-6 items-center sm:items-stretch">
            <img src="${cover}" alt="Capa de ${title}" class="w-36 sm:w-44 aspect-[2/3] rounded-2xl object-cover shadow-book shrink-0" />
            <div class="flex-1 space-y-2.5 text-center sm:text-left">
              <div class="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                <span class="px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">Leitura em Andamento</span>
                ${isSuper ? '<span class="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-400 text-stone-950">🏆 Super Indico</span>' : ''}
                ${tagBadgeHtml}
              </div>
              <h3 class="font-serif text-2xl sm:text-3xl font-bold text-stone-900 dark:text-white">${title}</h3>
              <p class="text-sm font-medium text-stone-500">${author}</p>
              ${synopsis ? `<p class="text-sm text-stone-600 dark:text-stone-300 line-clamp-3">${synopsis}</p>` : ''}
              <a href="${amazonHref}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center px-5 py-2.5 rounded-xl bg-amber-500 text-stone-950 font-bold text-sm">Comprar na Amazon</a>
            </div>
          </div>
        </article>`;
    }

    return `
      <article class="bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 rounded-3xl p-4 sm:p-5 shadow-sm flex flex-col justify-between gap-4">
        <div class="flex gap-4">
          <img src="${cover}" alt="Capa de ${title}" class="w-24 aspect-[2/3] rounded-xl object-cover shadow-book shrink-0" />
          <div class="min-w-0">
            <h3 class="font-serif font-bold text-lg text-stone-900 dark:text-white line-clamp-2">${title}</h3>
            <p class="text-xs sm:text-sm text-stone-500 truncate">${author}</p>
            ${(isSuper || tagBadgeHtml) ? `<div class="mt-1.5 flex flex-wrap items-center gap-1">${isSuper ? '<span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-400 text-stone-950">🏆 Super Indico</span>' : ''}${tagBadgeHtml}</div>` : ''}
            ${Number(b.rating) > 0 ? `<p class="text-xs font-semibold text-amber-600 mt-1">${'⭐'.repeat(Math.min(5, Number(b.rating)))} (${Number(b.rating)}/5)</p>` : ''}
          </div>
        </div>
        ${synopsis ? `<p class="text-xs sm:text-sm text-stone-600 dark:text-stone-300 line-clamp-3">${synopsis}</p>` : ''}
        <a href="${amazonHref}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center justify-center px-3 py-2 rounded-xl bg-amber-500 text-stone-950 font-bold text-xs">Amazon</a>
      </article>`;
  }).join('');
}

function renderShelfHtml(template, shelfData, origin, requestedParam) {
  const { profile, books, comments } = shelfData;
  const cleanUser = normalizeUsername(profile.username) || 'vitrine_atual';
  const curatorName = profile.name || `@${cleanUser}`;
  const pageTitle = `${curatorName} (@${cleanUser}) — Estante de Livros | Na Minha Estante`;
  const bookCount = (books || []).length;
  const metaFromProfile = extractAccountMeta(profile.clubs);
  const lifeCount = typeof shelfData.lifeCount === 'number'
    ? shelfData.lifeCount
    : (metaFromProfile.lifeCatalogCount > 0 || metaFromProfile.lifeCatalogCustomized
        ? metaFromProfile.lifeCatalogCount
        : loadPresetLifeCatalogCount(cleanUser));
  const lifeSuffix = lifeCount > 0 ? ` e ${lifeCount} obras no Acervo da Vida` : '';
  const hasReadingClub = Boolean(
    metaFromProfile.readingClub
      ? metaFromProfile.readingClub.enabled
      : cleanUser === 'sabadosdomingos'
  );
  const clubSuffix = hasReadingClub ? ' • Clube de Leitura' : '';
  const descRaw = (profile.bio && profile.bio.trim())
    ? `${profile.bio.trim()} (${bookCount} livros indicados${lifeSuffix} por @${cleanUser}${clubSuffix})`
    : `Confira as leituras atuais, resenhas e indicações${lifeSuffix} de ${curatorName} (@${cleanUser}) no Na Minha Estante${clubSuffix}.`;
  const metaDesc = descRaw.slice(0, 160);
  const shelfUrl = `${origin}/${encodeURIComponent(cleanUser)}`;
  const ogImage = chooseOgImage(profile, books);

  const metaTags = [
    '<base href="/" />',
    `<link rel="canonical" href="${escapeHtml(shelfUrl)}" />`,
    '<meta property="og:type" content="profile" />',
    '<meta property="og:locale" content="pt_BR" />',
    '<meta property="og:site_name" content="Na Minha Estante" />',
    `<meta property="og:title" content="${escapeHtml(pageTitle)}" />`,
    `<meta property="og:description" content="${escapeHtml(metaDesc)}" />`,
    `<meta property="og:url" content="${escapeHtml(shelfUrl)}" />`,
    `<meta property="og:image" content="${escapeHtml(ogImage)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${escapeHtml(pageTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(metaDesc)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(ogImage)}" />`
  ].join('\n  ');

  const isHomeRoute = !normalizeUsername(requestedParam);
  const jsonLd = buildJsonLd(profile, books, shelfUrl, origin);
  const ssrStatePayload = {
    requestedUsername: requestedParam || cleanUser,
    isHomeRoute,
    profile,
    books,
    comments
  };

  const readingBooks = (books || []).filter((b) => b.shelf === 'reading');
  const readBooks = (books || []).filter((b) => b.shelf === 'read');
  const wishlistBooks = (books || []).filter((b) => b.shelf === 'wishlist');

  let html = template;
  if (isHomeRoute) {
    html = html
      .replace('<div id="active-shelf-wrapper" class="order-2 space-y-8">', '<div id="active-shelf-wrapper" class="order-3 space-y-8">')
      .replace('<div id="public-profiles-section" class="order-3 ', '<div id="public-profiles-section" class="order-2 ');
  }
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`);
  html = html.replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i, `<meta name="description" content="${escapeHtml(metaDesc)}" />`);
  if (/<!-- SSR:META:START -->[\s\S]*?<!-- SSR:META:END -->/.test(html)) {
    html = html.replace(/<!-- SSR:META:START -->[\s\S]*?<!-- SSR:META:END -->/, metaTags);
  } else {
    html = html.replace('<!-- SSR:META -->', metaTags);
  }
  html = html.replace(
    /<script id="structured-data-jsonld" type="application\/ld\+json">[\s\S]*?<\/script>/i,
    `<script id="structured-data-jsonld" type="application/ld+json">${safeJsonForScript(jsonLd)}</script>`
  );

  html = html.replace(/(<p id="header-route-preview"[^>]*>)[^<]*(<\/p>)/i, `$1/${escapeHtml(cleanUser)}$2`);
  html = html.replace(/(<h1 id="profile-name"[^>]*>)[\s\S]*?(<\/h1>)/i, `$1${escapeHtml(curatorName)}$2`);
  html = html.replace(/(<span id="profile-username-badge"[^>]*>)[\s\S]*?(<\/span>)/i, `$1@${escapeHtml(cleanUser)}$2`);
  html = html.replace(/(<p id="profile-bio"[^>]*>)[\s\S]*?(<\/p>)/i, `$1${escapeHtml(profile.bio || '')}$2`);
  html = html.replace(/(<strong id="profile-books-total-count"[^>]*>)[^<]*(<\/strong>)/i, `$1${bookCount}$2`);
  html = html.replace(/(<strong id="profile-life-books-count"[^>]*>)[^<]*(<\/strong>)/i, `$1${lifeCount}$2`);
  html = html.replace(/(<span id="count-all"[^>]*>)[^<]*(<\/span>)/i, `$1${bookCount}$2`);
  html = html.replace(/(<span id="count-reading"[^>]*>)[^<]*(<\/span>)/i, `$1${readingBooks.length}$2`);
  html = html.replace(/(<span id="count-read"[^>]*>)[^<]*(<\/span>)/i, `$1${readBooks.length}$2`);
  html = html.replace(/(<span id="count-wishlist"[^>]*>)[^<]*(<\/span>)/i, `$1${wishlistBooks.length}$2`);
  html = html.replace(/(<span id="count-life"[^>]*>)[^<]*(<\/span>)/i, `$1${lifeCount}$2`);
  if (String(profile.id || '').startsWith('demo_')) {
    html = html.replace(
      /(<div id="profile-demo-notice" class=")hidden\s+/i,
      '$1'
    );
  }
  if (String(profile.id || '').startsWith('vitrine_') || cleanUser.startsWith('vitrine_')) {
    html = html.replace(
      /(<div id="profile-editorial-badge" class=")hidden\s+/i,
      '$1'
    );
  }

  html = html.replace(
    '<div id="reading-books-container" class="space-y-4"></div>',
    `<div id="reading-books-container" class="space-y-4">${renderSsrBookCards(readingBooks, 'reading')}</div>`
  );
  html = html.replace(
    '<div id="read-books-container" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5"></div>',
    `<div id="read-books-container" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">${renderSsrBookCards(readBooks, 'read')}</div>`
  );
  html = html.replace(
    '<div id="wishlist-books-container" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5"></div>',
    `<div id="wishlist-books-container" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">${renderSsrBookCards(wishlistBooks, 'wishlist')}</div>`
  );

  html = html.replace(
    '<!-- SSR:STATE -->',
    `<script>window.__NME_SSR_DATA__ = ${safeJsonForScript(ssrStatePayload)};</script>`
  );

  return html;
}

module.exports = async function handler(req, res) {
  const template = loadTemplateHtml();
  if (!template) {
    res.status(500).send('Template HTML não encontrado.');
    return;
  }

  const host = req.headers?.host || 'naminhaestante.com.br';
  const proto = req.headers?.['x-forwarded-proto'] || 'https';
  const origin = `${proto}://${host}`;

  const qUser = req.query?.u ? String(req.query.u) : '';
  const urlPath = String(req.url || '/').split('?')[0].replace(/^\/+|\/+$/g, '');
  if (STATIC_EXT_RE.test(qUser || urlPath)) {
    res.status(404).send('Not found');
    return;
  }
  const pathUser = (!qUser && urlPath && urlPath !== 'api/render-shelf') ? urlPath.split('/')[0] : '';
  const requestedRaw = qUser || pathUser;
  const requestedSlug = normalizeUsername(requestedRaw);

  const shelfData = await fetchShelfData(requestedSlug);

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');

  if (!shelfData) {
    const fallbackData = await fetchShelfData('vitrine_atual');
    res.status(200).send(renderShelfHtml(template, fallbackData, origin, requestedSlug));
    return;
  }

  res.status(200).send(renderShelfHtml(template, shelfData, origin, requestedSlug));
};

module.exports._internals = {
  normalizeUsername,
  safeInstagramUrl,
  chooseOgImage,
  buildJsonLd,
  renderShelfHtml,
  extractAccountMeta,
  loadEditorialVitrines
};

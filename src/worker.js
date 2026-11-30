// PDFGem – Cloudflare Worker (Open Library + Internet Archive, cached in KV + R2)
const CONTACT = 'admin@yourdomain.com'; // <- change
const UA = { 'User-Agent': `PDFGem/1.0 (${CONTACT})` };
const MIN_YEAR = 1995;
const PER_PAGE = 24;
const MAX_PDF = 300 * 1024 * 1024; // skip caching files bigger than this
const FIELDS = 'key,title,author_name,first_publish_year,cover_i,ia,subject,ratings_average,ratings_count,number_of_pages_median,publisher,language';
const SUBJECTS = ['Science', 'Business', 'Computer programming', 'History', 'Fiction', 'Health', 'Psychology', 'Education', 'Economics', 'Philosophy', 'Art', 'Law'];

// ---------- helpers ----------
const esc = (s = '') => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slugify = s => String(s || 'book').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 70) || 'book';
const clean = s => String(s || '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
const today = () => new Date().toISOString().slice(0, 10);
const valid = d => d && d.ia?.length && d.first_publish_year >= MIN_YEAR;

async function ol(path) {
  const r = await fetch('https://openlibrary.org' + path, { headers: UA, cf: { cacheTtl: 21600, cacheEverything: true } });
  if (!r.ok) throw new Error('OL ' + r.status);
  return r.json();
}

async function cached(env, key, ttl, fn) {
  const hit = await env.CACHE.get(key);
  if (hit !== null) return JSON.parse(hit);
  const val = await fn();
  await env.CACHE.put(key, JSON.stringify(val ?? null), { expirationTtl: val ? ttl : 86400 });
  return val ?? null;
}

async function search(env, { q = '', subject = '', page = 1, limit = PER_PAGE, sort = '', from = MIN_YEAR, to = '*' }) {
  from = Math.max(MIN_YEAR, parseInt(from) || MIN_YEAR);
  to = to === '*' ? '*' : (parseInt(to) || '*');
  let query = `${clean(q)} first_publish_year:[${from} TO ${to}] has_fulltext:true ebook_access:public`;
  if (subject) query += ` subject:"${clean(subject)}"`;
  const p = new URLSearchParams({ q: query, fields: FIELDS, limit, page });
  if (sort === 'new') p.set('sort', 'new');
  try {
    const r = await ol('/search.json?' + p);
    return { total: r.numFound || 0, docs: (r.docs || []).filter(valid) };
  } catch { return { total: 0, docs: [] }; }
}

async function addIndex(env, docs) {
  const list = JSON.parse((await env.CACHE.get('sitemap:books')) || '[]');
  const seen = new Set(list.map(x => x[0]));
  let changed = false;
  for (const d of docs) {
    const id = d.key.split('/').pop();
    if (valid(d) && !seen.has(id) && list.length < 45000) { list.push([id, slugify(d.title), today()]); seen.add(id); changed = true; }
  }
  if (changed) await env.CACHE.put('sitemap:books', JSON.stringify(list));
}

async function getBook(env, olid) {
  return cached(env, 'book:' + olid, 60 * 86400, async () => {
    const s = await ol(`/search.json?q=${encodeURIComponent('key:/works/' + olid)}&fields=${FIELDS}&limit=1`);
    const d = s.docs?.[0];
    if (!valid(d)) return null;
    const [w, r] = await Promise.all([ol(`/works/${olid}.json`).catch(() => ({})), ol(`/works/${olid}/ratings.json`).catch(() => ({}))]);
    let desc = typeof w.description === 'string' ? w.description : w.description?.value || '';
    desc = desc.split(/\r?\n-{3,}/)[0].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
    return {
      olid, title: d.title, authors: d.author_name || [], year: d.first_publish_year, cover: d.cover_i || null,
      ia: d.ia.slice(0, 5), subjects: (d.subject || []).slice(0, 12), pages: d.number_of_pages_median || null,
      publisher: (d.publisher || [])[0] || null, lang: (d.language || [])[0] || 'eng', desc,
      rating: r.summary?.average ? +r.summary.average.toFixed(1) : null, ratings: r.summary?.count || 0,
    };
  });
}

// ---------- HTML ----------
const CSS = `
:root{--ink:#10262b;--ink2:#1b3a41;--gem:#0b8f7a;--gem-d:#086b5b;--sun:#f5b83d;--bg:#f2f5f4;--card:#fff;--tx:#17262a;--mute:#5d6f73;--line:#d9e2e0}
@media(prefers-color-scheme:dark){:root{--bg:#0d1719;--card:#142327;--tx:#e6efee;--mute:#9bb0b3;--line:#24383d}}
*{box-sizing:border-box}html{scroll-padding-top:70px}
body{margin:0;background:var(--bg);color:var(--tx);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:inherit;text-decoration:none}a:hover{color:var(--gem)}
:focus-visible{outline:3px solid var(--sun);outline-offset:2px}
.serif{font-family:"Iowan Old Style","Palatino Linotype",Georgia,serif}
header{background:var(--ink);color:#fff;position:sticky;top:0;z-index:10}
.top{display:flex;gap:14px;align-items:center;padding:10px 18px;max-width:1400px;margin:auto}
.logo{display:flex;align-items:center;gap:8px;font-weight:800;font-size:22px;color:#fff;letter-spacing:-.5px}
.logo:hover{color:#fff}.logo svg{width:28px;height:28px}
form.s{flex:1;display:flex;max-width:760px;border-radius:8px;overflow:hidden;border:2px solid transparent}
form.s:focus-within{border-color:var(--sun)}
form.s select{border:0;background:#e3ebea;padding:0 10px;font:inherit;color:#17262a;max-width:130px}
form.s input{flex:1;min-width:0;border:0;padding:11px 12px;font:inherit}
form.s button{border:0;background:var(--sun);padding:0 18px;cursor:pointer;font-weight:700;color:#2a1d00}
nav.sub{background:var(--ink2);overflow-x:auto;white-space:nowrap}
nav.sub div{max-width:1400px;margin:auto;padding:0 12px}
nav.sub a{display:inline-block;padding:9px 12px;color:#d6e6e4;font-size:14px}nav.sub a:hover{color:#fff;background:#ffffff14}
main{max-width:1400px;margin:auto;padding:18px}
.hero{background:linear-gradient(120deg,var(--ink),#145e55);color:#fff;border-radius:14px;padding:38px 32px;margin-bottom:22px}
.hero h1{font-size:clamp(26px,4vw,42px);line-height:1.12;margin:0 0 10px;max-width:16em}
.hero p{margin:0;color:#cfe5e1;max-width:34em}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px;margin-bottom:26px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;font-weight:600;border-left:5px solid var(--gem)}
.tile:nth-child(3n+2){border-left-color:var(--sun)}.tile:nth-child(3n){border-left-color:var(--ink2)}
.shelf{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 16px 6px;margin-bottom:20px}
.shelf h2,.sec h2{margin:0 0 12px;font-size:20px;display:flex;justify-content:space-between;align-items:baseline}
.shelf h2 a{font-size:14px;font-weight:500;color:var(--gem)}
.row{display:flex;gap:16px;overflow-x:auto;padding-bottom:14px;scroll-snap-type:x proximity}
.row .card{flex:0 0 150px;scroll-snap-align:start}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:20px}
.card{display:block}.card img{width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:6px;background:#cfdad8;box-shadow:0 2px 8px #0003}
.card h3{font-size:14px;line-height:1.3;margin:8px 0 2px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.card .a{font-size:13px;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stars{color:#e08a00;font-size:13px;letter-spacing:1px}.stars small{color:var(--mute);letter-spacing:0}
.free{color:var(--gem);font-weight:700;font-size:13px}
.layout{display:grid;grid-template-columns:230px 1fr;gap:24px}
aside.f{font-size:14px}aside.f h4{margin:0 0 6px}aside.f ul{list-style:none;padding:0;margin:0 0 18px}aside.f li a{display:block;padding:3px 0}aside.f .on{font-weight:700;color:var(--gem)}
.pager{display:flex;gap:8px;justify-content:center;margin:28px 0}
.pager a,.pager span{padding:8px 14px;border:1px solid var(--line);border-radius:8px;background:var(--card)}
.crumbs{font-size:13px;color:var(--mute);margin-bottom:14px}.crumbs a{color:var(--gem)}
.book{display:grid;grid-template-columns:300px 1fr 290px;gap:28px;align-items:start}
.book .cov img{width:100%;border-radius:8px;box-shadow:0 6px 24px #0004;aspect-ratio:2/3;object-fit:cover;background:#cfdad8}
.book h1{font-size:clamp(24px,3vw,34px);line-height:1.15;margin:0 0 6px}
.by{color:var(--mute);margin-bottom:10px}.by a{color:var(--gem)}
.buy{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;position:sticky;top:120px}
.buy .p{font-size:26px;font-weight:700;color:var(--gem)}
.btn{display:block;text-align:center;border-radius:999px;padding:11px 16px;font-weight:700;margin-top:10px;border:0;cursor:pointer;font:inherit;font-weight:700}
.btn.y{background:var(--sun);color:#2a1d00}.btn.y:hover{background:#ffc95e;color:#2a1d00}
.btn.g{background:var(--gem);color:#fff}.btn.g:hover{background:var(--gem-d);color:#fff}
.buy dl{margin:16px 0 0;font-size:13px;display:grid;grid-template-columns:auto 1fr;gap:4px 10px}.buy dt{color:var(--mute)}.buy dd{margin:0}
.tags a{display:inline-block;border:1px solid var(--line);background:var(--card);border-radius:999px;padding:3px 12px;margin:0 6px 6px 0;font-size:13px}
.det{border-collapse:collapse;width:100%;max-width:560px}.det td{padding:7px 0;border-bottom:1px solid var(--line)}.det td:first-child{color:var(--mute);width:150px}
.desc{max-width:70ch;font-size:16px;line-height:1.7}
.sec{margin-top:34px}
.reader{height:calc(100vh - 62px);display:flex;flex-direction:column}.reader iframe{flex:1;border:0;width:100%}
footer{background:var(--ink);color:#b9cecb;margin-top:40px;padding:28px 18px;font-size:13px}footer div{max-width:1400px;margin:auto}
footer a{color:#fff;margin-right:14px}
@media(max-width:1000px){.book{grid-template-columns:200px 1fr}.buy{grid-column:1/-1;position:static}}
@media(max-width:700px){.layout{grid-template-columns:1fr}aside.f{display:none}.book{grid-template-columns:1fr}.book .cov{max-width:220px}.top{flex-wrap:wrap}form.s{order:3;flex-basis:100%}form.s select{display:none}.hero{padding:26px 20px}}
`;

const GEM = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M8 4h16l6 8-14 17L2 12z" fill="#0b8f7a"/><path d="M2 12h28M11 12l5 17 5-17M8 4l3 8 5-8 5 8 3-8" fill="none" stroke="#f5b83d" stroke-width="1.6" stroke-linejoin="round"/></svg>';

function layout(env, { title, desc, path = '/', body, jsonld = [], noindex = false, image, type = 'website', bare = false }) {
  const site = env.SITE_URL;
  const url = site + path;
  const t = esc(title.length > 62 ? title.slice(0, 59) + '…' : title);
  const d = esc((desc || '').replace(/\s+/g, ' ').slice(0, 158));
  const cats = SUBJECTS.map(s => `<option>${esc(s)}</option>`).join('');
  const nav = SUBJECTS.map(s => `<a href="/category/${slugify(s)}">${esc(s)}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${t}</title><meta name="description" content="${d}">
<link rel="canonical" href="${esc(url)}">
<meta name="robots" content="${noindex ? 'noindex,follow' : 'index,follow,max-image-preview:large'}">
<meta name="theme-color" content="#10262b">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="M8 4h16l6 8-14 17L2 12z" fill="#0b8f7a"/></svg>')}">
<meta property="og:site_name" content="PDFGem"><meta property="og:type" content="${type}"><meta property="og:title" content="${t}">
<meta property="og:description" content="${d}"><meta property="og:url" content="${esc(url)}">
${image ? `<meta property="og:image" content="${esc(image)}">` : ''}
<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">
<link rel="alternate" type="application/xml" href="${site}/sitemap.xml">
${jsonld.map(j => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`).join('')}
<style>${CSS}</style></head><body>
<header><div class="top"><a class="logo" href="/">${GEM}PDFGem</a>
<form class="s" role="search" action="/search"><select name="subject" aria-label="Category"><option value="">All</option>${cats}</select>
<input name="q" type="search" placeholder="Search books, authors, topics" aria-label="Search books" required><button>Search</button></form></div>
<nav class="sub" aria-label="Categories"><div><a href="/">Home</a>${nav}<a href="/search?sort=new">New releases</a></div></nav></header>
${bare ? body : `<main>${body}</main>`}
<footer><div><a href="/">PDFGem</a><a href="/sitemap.xml">Sitemap</a><p>Free PDF books published ${MIN_YEAR} and later. Catalogue data from Open Library; files from the Internet Archive, cached on PDFGem for fast access.</p></div></footer>
</body></html>`;
}

const stars = (r, n) => r ? `<div class="stars" aria-label="${r} out of 5">${'★'.repeat(Math.round(r))}${'☆'.repeat(5 - Math.round(r))} <small>${r}${n ? ` (${n})` : ''}</small></div>` : '';
const coverUrl = (id, s = 'M') => id ? `/cover/${id}-${s}.jpg` : '/cover/none-M.jpg';

function card(d) {
  const id = d.key.split('/').pop();
  const a = (d.author_name || [])[0] || 'Unknown author';
  return `<a class="card" href="/book/${id}-${slugify(d.title)}"><img loading="lazy" width="200" height="300" src="${coverUrl(d.cover_i)}" alt="${esc(d.title)} cover"><h3>${esc(d.title)}</h3><div class="a">${esc(a)} · ${d.first_publish_year}</div>${stars(d.ratings_average && +d.ratings_average.toFixed(1))}<div class="free">Free PDF</div></a>`;
}

// ---------- pages ----------
async function home(env, ctx) {
  const shelves = await Promise.all(SUBJECTS.slice(0, 6).map(async s => ({ s, r: await search(env, { subject: s, limit: 14 }) })));
  const newest = await search(env, { sort: 'new', limit: 14 });
  ctx.waitUntil(addIndex(env, [...newest.docs, ...shelves.flatMap(x => x.r.docs)]));
  const sh = (title, link, docs) => docs.length ? `<section class="shelf"><h2>${esc(title)}<a href="${link}">See all</a></h2><div class="row">${docs.map(card).join('')}</div></section>` : '';
  const body = `<section class="hero"><h1 class="serif">Read and download free PDF books</h1><p>Browse thousands of modern titles published ${MIN_YEAR} and later. Read online in your browser or save the PDF.</p></section>
<div class="tiles">${SUBJECTS.map(s => `<a class="tile" href="/category/${slugify(s)}">${esc(s)}</a>`).join('')}</div>
${sh('New releases', '/search?sort=new', newest.docs)}${shelves.map(x => sh(x.s, '/category/' + slugify(x.s), x.r.docs)).join('')}`;
  return layout(env, {
    title: 'PDFGem – Free PDF Books to Read Online & Download',
    desc: `Read and download free PDF books published ${MIN_YEAR} and later. Search by title, author or topic across science, business, history, programming and more.`,
    body,
    jsonld: [{ '@context': 'https://schema.org', '@type': 'WebSite', name: 'PDFGem', url: env.SITE_URL, potentialAction: { '@type': 'SearchAction', target: `${env.SITE_URL}/search?q={search_term_string}`, 'query-input': 'required name=search_term_string' } }],
  });
}

async function listing(env, ctx, url, subjectName) {
  const sp = url.searchParams;
  const q = clean(sp.get('q')), page = Math.max(1, parseInt(sp.get('page')) || 1);
  const subject = subjectName || clean(sp.get('subject'));
  const sort = sp.get('sort') === 'new' ? 'new' : '', from = sp.get('from') || MIN_YEAR, to = sp.get('to') || '*';
  const r = await search(env, { q, subject, page, sort, from, to });
  ctx.waitUntil(addIndex(env, r.docs));
  const pages = Math.min(Math.ceil(r.total / PER_PAGE), 40);
  const qs = (o) => { const p = new URLSearchParams({ ...(q && { q }), ...(subject && !subjectName && { subject }), ...(sort && { sort }), ...(sp.get('from') && { from: sp.get('from') }), ...(sp.get('to') && { to: sp.get('to') }), ...o }); [...p].forEach(([k, v]) => !v && p.delete(k)); const s = p.toString(); return s ? '?' + s : ''; };
  const base = subjectName ? '/category/' + slugify(subjectName) : '/search';
  const title = subjectName ? `${subjectName} PDF Books – Free Download & Read Online` : q ? `“${q}” – PDF books` : 'Browse PDF books';
  const filters = `<aside class="f"><h4>Category</h4><ul>${SUBJECTS.map(s => `<li><a class="${s === subject ? 'on' : ''}" href="/category/${slugify(s)}">${esc(s)}</a></li>`).join('')}</ul>
<h4>Publication year</h4><ul><li><a href="${base}${qs({ from: 2015, to: '' })}">2015 & later</a></li><li><a href="${base}${qs({ from: 2005, to: 2014 })}">2005 – 2014</a></li><li><a href="${base}${qs({ from: 1995, to: 2004 })}">1995 – 2004</a></li></ul>
<h4>Sort by</h4><ul><li><a href="${base}${qs({ sort: '' })}">Relevance</a></li><li><a href="${base}${qs({ sort: 'new' })}">Newest first</a></li></ul></aside>`;
  const body = `<div class="crumbs"><a href="/">Home</a> › ${esc(subjectName || 'Search')}</div><div class="layout">${filters}<section>
<h1 style="font-size:22px;margin:0 0 4px">${esc(subjectName ? subjectName + ' books' : q ? `Results for “${q}”` : 'All books')}</h1>
<p style="color:var(--mute);margin:0 0 16px">${r.total.toLocaleString()} free PDF books</p>
${r.docs.length ? `<div class="grid">${r.docs.map(card).join('')}</div>` : '<p>No books matched. Try fewer words or another category.</p>'}
<div class="pager">${page > 1 ? `<a rel="prev" href="${base}${qs({ page: page - 1 })}">Previous</a>` : ''}<span>Page ${page}${pages ? ' of ' + pages : ''}</span>${page < pages ? `<a rel="next" href="${base}${qs({ page: page + 1 })}">Next</a>` : ''}</div></section></div>`;
  const indexable = subjectName && !sp.get('from') && !sp.get('to') && !sp.get('sort');
  return layout(env, {
    title, desc: subjectName ? `Browse ${r.total.toLocaleString()} free ${subjectName} PDF books published ${MIN_YEAR} or later. Read online or download on PDFGem.` : 'Search free PDF books on PDFGem.',
    path: subjectName ? base + (page > 1 ? `?page=${page}` : '') : '/search', body, noindex: !indexable,
    jsonld: subjectName ? [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: env.SITE_URL + base }] : [],
  });
}

async function bookPage(env, ctx, olid, slug) {
  const b = await getBook(env, olid);
  if (!b) return null;
  const good = slugify(b.title);
  if (slug !== good) return Response.redirect(`${env.SITE_URL}/book/${olid}-${good}`, 301);
  const path = `/book/${olid}-${good}`;
  const author = b.authors.join(', ') || 'Unknown author';
  const rel = b.subjects[0] ? await search(env, { subject: b.subjects[0], limit: 13 }) : { docs: [] };
  const related = rel.docs.filter(d => d.key !== '/works/' + olid).slice(0, 12);
  const img = env.SITE_URL + coverUrl(b.cover, 'L');
  const short = b.desc ? b.desc.replace(/\s+/g, ' ').slice(0, 130) : `Read online or download ${b.title} by ${author} (${b.year}) as a free PDF.`;
  const body = `<div class="crumbs"><a href="/">Home</a> › ${b.subjects[0] ? `<a href="/category/${slugify(b.subjects[0])}">${esc(b.subjects[0])}</a> › ` : ''}${esc(b.title)}</div>
<article class="book" itemscope itemtype="https://schema.org/Book">
<div class="cov"><img src="${coverUrl(b.cover, 'L')}" width="300" height="450" alt="${esc(b.title)} by ${esc(author)} – book cover" itemprop="image"></div>
<div><h1 class="serif" itemprop="name">${esc(b.title)}</h1>
<div class="by">by ${b.authors.map(a => `<a href="/search?q=${encodeURIComponent(a)}">${esc(a)}</a>`).join(', ') || 'Unknown author'} · ${b.year}</div>
${stars(b.rating, b.ratings)}
<h2 style="font-size:18px;margin:20px 0 6px">About this book</h2>
<div class="desc" itemprop="description">${b.desc ? esc(b.desc).replace(/\n+/g, '<br><br>') : `${esc(b.title)} by ${esc(author)} was first published in ${b.year}. Read it online or download the PDF for free.`}</div>
<h2 style="font-size:18px;margin:22px 0 6px">Book details</h2>
<table class="det"><tr><td>Title</td><td>${esc(b.title)}</td></tr><tr><td>Author</td><td>${esc(author)}</td></tr><tr><td>First published</td><td>${b.year}</td></tr>
${b.publisher ? `<tr><td>Publisher</td><td>${esc(b.publisher)}</td></tr>` : ''}${b.pages ? `<tr><td>Pages</td><td>${b.pages}</td></tr>` : ''}<tr><td>Language</td><td>${esc(b.lang)}</td></tr><tr><td>Format</td><td>PDF</td></tr></table>
${b.subjects.length ? `<div class="tags" style="margin-top:16px">${b.subjects.map(s => `<a href="/search?q=${encodeURIComponent(s)}">${esc(s)}</a>`).join('')}</div>` : ''}</div>
<div class="buy"><div class="p">Free</div><div style="color:var(--mute);font-size:13px">PDF · instant access</div>
<a class="btn y" rel="nofollow" href="/read/${olid}">Read online</a><a class="btn g" rel="nofollow" href="/file/${olid}.pdf?dl=1" download>Download PDF</a>
<dl><dt>Format</dt><dd>PDF</dd><dt>Year</dt><dd>${b.year}</dd><dt>Price</dt><dd>$0.00</dd></dl></div></article>
${related.length ? `<section class="shelf sec"><h2>More books like this</h2><div class="row">${related.map(card).join('')}</div></section>` : ''}`;
  const ld = [{
    '@context': 'https://schema.org', '@type': 'Book', name: b.title, url: env.SITE_URL + path, image: img,
    author: b.authors.map(n => ({ '@type': 'Person', name: n })), datePublished: String(b.year), inLanguage: b.lang,
    description: b.desc || short, bookFormat: 'https://schema.org/EBook', genre: b.subjects[0], numberOfPages: b.pages || undefined,
    ...(b.ratings > 0 && b.rating ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: b.rating, ratingCount: b.ratings, bestRating: 5 } } : {}),
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', availability: 'https://schema.org/InStock', url: env.SITE_URL + path },
  }, {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: env.SITE_URL },
      ...(b.subjects[0] ? [{ '@type': 'ListItem', position: 2, name: b.subjects[0], item: `${env.SITE_URL}/category/${slugify(b.subjects[0])}` }] : []),
      { '@type': 'ListItem', position: b.subjects[0] ? 3 : 2, name: b.title },
    ],
  }];
  return layout(env, { title: `${b.title} by ${author} – Free PDF Download`, desc: `${b.title} by ${author} (${b.year}). ${short} Read online or download the PDF free.`, path, body, jsonld: ld, image: img, type: 'book' });
}

async function readPage(env, olid) {
  const b = await getBook(env, olid);
  if (!b) return null;
  const body = `<div class="reader"><div style="background:var(--ink2);color:#fff;padding:8px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><a style="color:#fff" href="/book/${olid}-${slugify(b.title)}">‹ Back</a><strong class="serif">${esc(b.title)}</strong><span style="flex:1"></span><a class="btn g" style="margin:0;padding:6px 14px" href="/file/${olid}.pdf?dl=1" download>Download PDF</a></div>
<iframe src="/file/${olid}.pdf" title="${esc(b.title)} PDF reader"></iframe></div>`;
  return layout(env, { title: `Read ${b.title} online`, desc: `Read ${b.title} online.`, path: `/read/${olid}`, body, noindex: true, bare: true });
}

// ---------- files (R2 cache) ----------
async function serveFile(req, env, ctx, olid, dl) {
  const key = `pdf/${olid}.pdf`;
  const b = await getBook(env, olid);
  if (!b) return new Response('Not found', { status: 404 });
  const name = slugify(b.title) + '.pdf';
  const disp = `${dl ? 'attachment' : 'inline'}; filename="${name}"`;
  let obj = await env.PDFS.get(key, { range: req.headers });
  if (obj) {
    const h = new Headers();
    obj.writeHttpMetadata(h);
    h.set('etag', obj.httpEtag); h.set('accept-ranges', 'bytes'); h.set('content-disposition', disp);
    h.set('cache-control', 'public, max-age=86400'); h.set('x-robots-tag', 'noindex');
    let status = 200;
    if (obj.range && req.headers.get('range')) {
      const off = obj.range.offset ?? 0, len = obj.range.length ?? obj.size - off;
      h.set('content-range', `bytes ${off}-${off + len - 1}/${obj.size}`); h.set('content-length', len); status = 206;
    } else h.set('content-length', obj.size);
    return new Response(obj.body, { status, headers: h });
  }
  // First request: pull from Internet Archive, stream to visitor and store in R2.
  for (const ia of b.ia) {
    const src = `https://archive.org/download/${ia}/${ia}.pdf`;
    const r = await fetch(src, { headers: UA });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('pdf')) continue;
    const len = Number(r.headers.get('content-length') || 0);
    const h = { 'content-type': 'application/pdf', 'content-disposition': disp, 'x-robots-tag': 'noindex', 'accept-ranges': 'bytes' };
    if (len && len <= MAX_PDF) {
      const [a, c] = r.body.tee();
      const fl = new FixedLengthStream(len);
      c.pipeTo(fl.writable).catch(() => {});
      ctx.waitUntil(env.PDFS.put(key, fl.readable, { httpMetadata: { contentType: 'application/pdf' } }).catch(() => {}));
      return new Response(a, { headers: { ...h, 'content-length': len } });
    }
    return new Response(r.body, { headers: h });
  }
  return new Response('PDF currently unavailable', { status: 404, headers: { 'x-robots-tag': 'noindex' } });
}

async function serveCover(env, ctx, id, size) {
  const key = `cover/${id}-${size}`;
  const hit = await env.PDFS.get(key);
  const h = { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' };
  if (hit) return new Response(hit.body, { headers: h });
  if (id !== 'none') {
    const r = await fetch(`https://covers.openlibrary.org/b/id/${id}-${size}.jpg?default=false`, { headers: UA });
    if (r.ok) {
      const buf = await r.arrayBuffer();
      ctx.waitUntil(env.PDFS.put(key, buf, { httpMetadata: { contentType: 'image/jpeg' } }));
      return new Response(buf, { headers: h });
    }
  }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><rect width="200" height="300" fill="#145e55"/><path d="M60 110h80l30 40-70 85-70-85z" fill="#f5b83d"/></svg>';
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400' } });
}

// ---------- sitemap / robots ----------
async function sitemap(env, name) {
  const list = JSON.parse((await env.CACHE.get('sitemap:books')) || '[]');
  const xml = b => new Response(b, { headers: { 'content-type': 'application/xml', 'cache-control': 'public, max-age=3600' } });
  const S = env.SITE_URL;
  if (name === 'sitemap.xml') {
    const n = Math.max(1, Math.ceil(list.length / 5000));
    return xml(`<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${S}/sitemap-pages.xml</loc></sitemap>${Array.from({ length: n }, (_, i) => `<sitemap><loc>${S}/sitemap-books-${i + 1}.xml</loc></sitemap>`).join('')}</sitemapindex>`);
  }
  if (name === 'sitemap-pages.xml')
    return xml(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${S}/</loc></url>${SUBJECTS.map(s => `<url><loc>${S}/category/${slugify(s)}</loc></url>`).join('')}</urlset>`);
  const n = parseInt(name.match(/books-(\d+)/)?.[1] || 1);
  return xml(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${list.slice((n - 1) * 5000, n * 5000).map(([id, s, d]) => `<url><loc>${S}/book/${id}-${s}</loc><lastmod>${d}</lastmod></url>`).join('')}</urlset>`);
}

const notFound = env => new Response(layout(env, { title: 'Page not found – PDFGem', desc: 'This page does not exist.', body: '<h1>Page not found</h1><p>Try searching for another book.</p>', noindex: true }), { status: 404, headers: { 'content-type': 'text/html;charset=utf-8' } });

// ---------- router ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    const html = s => new Response(s, { headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'public, max-age=300, s-maxage=3600' } });
    try {
      let m;
      if (p === '/robots.txt') return new Response(`User-agent: *\nAllow: /\nDisallow: /file/\nDisallow: /read/\nDisallow: /search\nSitemap: ${env.SITE_URL}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain' } });
      if (/^\/sitemap.*\.xml$/.test(p)) return sitemap(env, p.slice(1));
      if ((m = p.match(/^\/cover\/(\d+|none)-([SML])\.jpg$/))) return serveCover(env, ctx, m[1], m[2]);
      if ((m = p.match(/^\/file\/(OL\d+W)\.pdf$/))) return serveFile(req, env, ctx, m[1], url.searchParams.has('dl'));

      // Edge-cache rendered HTML
      const cache = caches.default, ck = new Request(url.toString());
      const hit = await cache.match(ck);
      if (hit) return hit;
      let res;
      if (p === '/') res = html(await home(env, ctx));
      else if (p === '/search') res = html(await listing(env, ctx, url));
      else if ((m = p.match(/^\/category\/([\w-]+)$/))) {
        const s = SUBJECTS.find(x => slugify(x) === m[1]);
        if (s) res = html(await listing(env, ctx, url, s));
      } else if ((m = p.match(/^\/book\/(OL\d+W)(?:-([\w-]*))?$/))) {
        const r = await bookPage(env, ctx, m[1], m[2] || '');
        if (r instanceof Response) return r;
        if (r) res = html(r);
      } else if ((m = p.match(/^\/read\/(OL\d+W)$/))) {
        const r = await readPage(env, m[1]);
        if (r) res = html(r);
      }
      if (!res) return notFound(env);
      ctx.waitUntil(cache.put(ck, res.clone()));
      return res;
    } catch (e) {
      return new Response('Temporary error, please retry.', { status: 502 });
    }
  },

  // Cron crawler: grows the catalogue/sitemap steadily
  async scheduled(_e, env) {
    const c = Number((await env.CACHE.get('crawl:cursor')) || 0);
    const subject = SUBJECTS[c % SUBJECTS.length], page = Math.floor(c / SUBJECTS.length) + 1;
    const r = await search(env, { subject, page, limit: 100 });
    await addIndex(env, r.docs);
    await env.CACHE.put('crawl:cursor', String(r.docs.length ? c + 1 : c % SUBJECTS.length));
  },
};

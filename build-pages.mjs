// Muhafiz Playz: auto pages (for WhatsApp/Google link previews).
// Runs inside GitHub Actions every ~20 minutes. No libraries needed (Node 20).
import fs from "node:fs";
import path from "node:path";

const ORIGIN = "https://muhafizplayz.online";
const read = f => fs.readFileSync(f, "utf8");
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const plain = (t, n = 170) => { const s = String(t || "").replace(/!?\[[^\]]*\]\([^)]*\)/g, "").replace(/\[(episodes|player|download|dramas|trailer|whatsapp|season\s*\d+)\]/gi, "").replace(/^#+ .*$/gm, "").replace(/[*\-]/g, " ").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const http = u => /^https?:\/\//i.test(u || "");
const wsrv = (u, q) => `https://wsrv.nl/?url=${encodeURIComponent(u.replace(/^https?:\/\//, ""))}&${q}`;
const ogImg = (u, wide) => !u ? ORIGIN + "/og-default.jpg" : !http(u) ? ORIGIN + "/" + u.replace(/^\//, "") : /wsrv\.nl/.test(u) ? u : wsrv(u, wide ? "w=1200&h=630&fit=cover&a=attention&output=jpg&q=80" : "w=1200&h=630&fit=contain&cbg=0f0d12&output=jpg&q=80");
const okSlug = s => /^[A-Za-z0-9_-]+$/.test(String(s || ""));
const pad = n => String(n).padStart(2, "0");

async function load() {
  if (process.env.MOCK_DATA) {
    const j = JSON.parse(read(process.env.MOCK_DATA));
    return { series: j.series.filter(x => x.published !== false), episodes: j.episodes.filter(x => x.published !== false), settings: j.settings };
  }
  const cfg = read("config.js");
  const url = (cfg.match(/SUPABASE_URL:\s*"([^"]+)"/) || [])[1], key = (cfg.match(/SUPABASE_KEY:\s*"([^"]+)"/) || [])[1];
  if (!url || !key) throw new Error("config.js: SUPABASE_URL / SUPABASE_KEY not found");
  const h = { apikey: key }; if (!key.startsWith("sb_")) h.Authorization = "Bearer " + key;
  const get = async (t, q) => { let out = [], off = 0; for (;;) { const r = await fetch(`${url}/rest/v1/${t}?${q}&limit=1000&offset=${off}`, { headers: h }); if (!r.ok) throw new Error(`${t}: HTTP ${r.status} ${await r.text()}`); const a = await r.json(); out = out.concat(a); if (a.length < 1000) break; off += 1000; } return out; };
  const [series, episodes, settings] = await Promise.all([
    get("mp_series", "select=*&published=eq.true&order=id"),
    get("mp_episodes", "select=id,series_id,season,number,title,thumb,details,meta_desc,release_at,created_at&published=eq.true&order=id"),
    get("mp_settings", "select=*")
  ]);
  return { series, episodes, settings };
}

function write(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); if (!fs.existsSync(file) || read(file) !== text) fs.writeFileSync(file, text); }
function syncDir(root, keep) { if (!fs.existsSync(root)) return; for (const d of fs.readdirSync(root)) if (!keep.has(d)) fs.rmSync(path.join(root, d), { recursive: true, force: true }); }

function makePage(tpl, o) {
  let h = tpl;
  h = h.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(o.title)}</title>`);
  h = h.replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${esc(o.desc)}">`);
  h = h.replace('<meta charset="utf-8">', '<meta charset="utf-8"><base href="/">');
  const head = `<link rel="canonical" href="${esc(o.url)}"><meta property="og:site_name" content="${esc(o.site)}"><meta property="og:type" content="website"><meta property="og:title" content="${esc(o.title)}"><meta property="og:description" content="${esc(o.desc)}"><meta property="og:url" content="${esc(o.url)}"><meta property="og:image" content="${esc(o.img)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(o.title)}"><meta name="twitter:description" content="${esc(o.desc)}"><meta name="twitter:image" content="${esc(o.img)}"><script type="application/ld+json">${JSON.stringify(o.ld).replace(/</g, "\\u003c")}</script><script>window.MP_PRE=${JSON.stringify(o.mp)}</script>`;
  h = h.replace("</head>", head + "</head>");
  h = h.replace(/<h1 class="vh">[^<]*<\/h1>/, `<div class="vh">${o.body}</div>`);
  return h;
}

async function main() {
  const D = await load();
  if (!D.series.length) throw new Error("No dramas returned from the database. Stopping so nothing is deleted.");
  const S = {};
  (Array.isArray(D.settings) ? D.settings : Object.entries(D.settings).map(([key, value]) => ({ key, value }))).forEach(r => { if (r.value !== "" && r.value != null) S[r.key] = r.value; });
  S.site_name = String(S.site_name || "").replace(/\s*official\s*$/i, "").trim() || "Muhafiz Playz";
  const sfx = S.title_suffix || " | " + S.site_name + " Official";
  const site = S.site_name + " Official";
  const byDate = (a, b) => String(b.created_at).localeCompare(String(a.created_at));
  const sOf = id => D.series.find(s => s.id === id);
  const eOf = sid => D.episodes.filter(e => e.series_id === sid).sort((a, b) => (a.season - b.season) || (a.number - b.number));
  const eTitle = (e, s) => e.title || `${s.title} Episode ${e.number}`;
  const tplS = read("series.html"), tplW = read("watch.html");

  const pg = { s: {}, e: {} }, sitemap = [[ORIGIN + "/", ""]];
  const keepS = new Set(), keepE = new Set();

  // Readable episode links (only for episodes added after the first run of this feature)
  const FROM_FILE = "readable-from.json";
  let from;
  if (fs.existsSync(FROM_FILE)) from = JSON.parse(read(FROM_FILE)).fromId;
  else { from = Math.max(0, ...D.episodes.map(x => x.id)) + 1; write(FROM_FILE, JSON.stringify({ fromId: from })); }
  const rsMap = {}, used = new Set();
  for (const e of D.episodes) {
    const s = sOf(e.series_id); if (!s || !okSlug(s.slug) || e.id < from) continue;
    let rs = `${s.slug}-season-${e.season || 1}-episode-${e.number}-with-urdu-subtitles`.toLowerCase();
    if (used.has(rs)) rs += "-" + e.id;
    used.add(rs); rsMap[e.id] = rs;
  }
  const epPath = x => `/episode/${rsMap[x.id] || x.id}/`;

  for (const s of D.series) {
    if (!okSlug(s.slug)) continue;
    const eps = eOf(s.id), url = `${ORIGIN}/drama/${s.slug}/`;
    const intro = String(s.description || "").split(/\n\s*##/)[0];
    const desc = (s.meta_desc && s.meta_desc.length >= 20 ? s.meta_desc : "") || plain(intro, 155) || `Watch all episodes of ${s.title} with Urdu subtitles.`;
    const title = s.meta_title || `${s.title} Urdu Subtitles All Episodes${sfx}`;
    const img = ogImg(s.banner || s.poster, !!s.banner);
    const body = `<h1>${esc(s.title)} with Urdu Subtitles</h1><p>${esc(plain(s.description, 600))}</p><ul>${eps.map(e => `<li><a href="${epPath(e)}">${esc(eTitle(e, s))}</a></li>`).join("")}</ul>`;
    const ld = { "@context": "https://schema.org", "@type": "TVSeries", name: s.title, description: plain(intro, 300), image: ogImg(s.poster || s.banner, false), url, numberOfEpisodes: eps.length, inLanguage: "ur" };
    write(`drama/${s.slug}/index.html`, makePage(tplS, { title, desc, url, img, ld, mp: { s: s.slug }, body, site }));
    keepS.add(s.slug); pg.s[s.slug] = 1;
    const last = eps.map(e => e.created_at).concat([s.created_at]).filter(Boolean).sort().pop();
    sitemap.push([url, last]);
  }

  for (const e of D.episodes) {
    const s = sOf(e.series_id); if (!s || !okSlug(s.slug)) continue;
    const rs = rsMap[e.id], numUrl = `${ORIGIN}/episode/${e.id}/`, url = rs ? `${ORIGIN}/episode/${rs}/` : numUrl, t = eTitle(e, s);
    const auto = `Watch ${t} online with Urdu subtitles on ${site}. Choose a server to play the episode on this page, and use the download buttons when they are available.`;
    const txt = e.details || auto;
    const desc = (e.meta_desc && e.meta_desc.length >= 20 ? e.meta_desc : "") || plain(txt, 155);
    const title = `${t} with Urdu Subtitles${sfx}`;
    const img = ogImg(e.thumb || s.banner || s.poster, !!(e.thumb || s.banner));
    const sib = eOf(s.id), i = sib.findIndex(x => x.id === e.id), pv = sib[i - 1], nx = sib[i + 1];
    const body = `<h1>${esc(t)} with Urdu Subtitles</h1><p>${esc(plain(txt, 600))}</p><p><a href="/drama/${s.slug}/">All episodes of ${esc(s.title)}</a></p>${pv ? `<p><a href="${epPath(pv)}">Previous Episode</a></p>` : ""}${nx ? `<p><a href="${epPath(nx)}">Next Episode</a></p>` : ""}`;
    const ld = { "@context": "https://schema.org", "@type": "TVEpisode", name: t, episodeNumber: e.number, seasonNumber: e.season, image: ogImg(e.thumb || s.banner || s.poster, true), datePublished: e.created_at, description: plain(txt, 300), url, inLanguage: "ur", partOfSeries: { "@type": "TVSeries", name: s.title } };
    const html = makePage(tplW, { title, desc, url, img, ld, mp: { id: String(e.id) }, body, site });
    write(`episode/${e.id}/index.html`, html); keepE.add(String(e.id));
    if (rs) { write(`episode/${rs}/index.html`, html); keepE.add(rs); }
    pg.e[e.id] = rs || 1;
    sitemap.push([url, e.created_at]);
  }

  syncDir("drama", keepS); syncDir("episode", keepE);
  write("pages.json", JSON.stringify(pg));
  write("sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + sitemap.map(([l, d]) => `<url><loc>${esc(l)}</loc>${d ? `<lastmod>${String(d).slice(0, 10)}</lastmod>` : ""}</url>`).join("\n") + "\n</urlset>\n");
  console.log(`Pages: ${keepS.size} dramas, ${keepE.size} episodes.`);

}

main().catch(e => { console.error("BUILD FAILED: " + e.message); process.exit(1); });

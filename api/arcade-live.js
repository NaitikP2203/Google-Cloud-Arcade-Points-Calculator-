// Real-time multi-source sync from go.skills.google/arcade & discuss.google.dev
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ARCADE_URL = 'https://go.skills.google/arcade?utm_source=qwiklabs&utm_medium=lp&utm_campaign=old-site';
let cachedSkillBadges = null;
function loadSkillBadges() {
  if (cachedSkillBadges) return cachedSkillBadges;
  try {
    const file = path.join(__dirname, 'skill-badges.json');
    const raw = fs.readFileSync(file, 'utf8');
    const arr = JSON.parse(raw);
    cachedSkillBadges = Array.isArray(arr) ? arr : [];
  } catch (_) {
    cachedSkillBadges = [];
  }
  return cachedSkillBadges;
}
const RETIRED_GAME_RE = /^(sprint\s+\d+:|arcade\s+certification\s+zone\b)/i;
const SEASON_END_DATE = '2026-12-25';

function parseOfficialGameBadges(unesc, seasonEnded) {
  const games = [];
  const seen = new Set();
  let retiredCount = 0;
  const re = /<img[^>]+src="(https:\/\/services\.google\.com\/fh\/files\/misc\/[^"]+)"[^>]*id="game-over-image"[^>]*>[\s\S]{0,220}?<p[^>]*>([^<]+)<\/p>(?:[\s\S]{0,60}?<br\s*\/?>)?[\s\S]{0,120}?Arcade\s*points:\s*([\d.]+)/gi;
  let m;
  while ((m = re.exec(unesc)) !== null) {
    const img = m[1];
    const title = stripTags(m[2]).replace(/\s+/g, ' ').trim();
    const pts = parseFloat(m[3]);
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    if (RETIRED_GAME_RE.test(title)) {
      retiredCount++;
      continue;
    }
    let category = 'ARCADE GAME';
    if (/trivia/i.test(title)) category = 'TRIVIA GAME';
    else if (/base\s*camp/i.test(title)) category = 'BASE CAMP';
    else if (/simulator/i.test(title)) category = 'SIMULATOR';
    else if (/adventure/i.test(title)) category = 'ADVENTURE';
    else if (/voyage/i.test(title)) category = 'VOYAGE';
    else if (/trail/i.test(title)) category = 'TRAIL';
    else if (/level\s*\d/i.test(title)) category = 'LEVEL GAME';
    else if (/work|wmp/i.test(title)) category = 'WORK MEETS PLAY';
    const monthM = title.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s*(\d{4})?\b/i);
    const period = monthM ? `${monthM[1][0].toUpperCase()}${monthM[1].slice(1).toLowerCase()} ${monthM[2] || '2026'}` : '2026 Season';
    games.push({
      id: 'game-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      title,
      kind: 'game',
      category,
      period,
      status: 'ended',
      closed: true,
      img,
      pts: Number.isFinite(pts) ? pts : 1,
      url: ARCADE_URL
    });
  }
  return { games: games.reverse(), retiredCount };
}
const FORUM_FEEDS = [
  'https://discuss.google.dev/tag/learning/l/latest.json',
  'https://discuss.google.dev/search.json?q=%40Yugali%20arcade%20order%3Alatest',
  'https://discuss.google.dev/search.json?q=google%20skills%20arcade%202026%20order%3Alatest',
  'https://discuss.google.dev/search.json?q=build-a-thon%20order%3Alatest'
];

const OFFICIAL_AUTHORS = new Set(['yugali', 'arcade_team', 'google_cloud', 'qwiklabs']);
const OFFICIAL_TITLE_RE = /(swag\s*drop|fade\s*to\s*black|prize\s*counter|arcade\s*build-a-thon|build-a-thon\s*(?:giveaway|faq)|google\s*skills\s*arcade|agents\s*for\s*impact|riding\s*the\s*waterfall|facilitator\s*2026|new\s*address|arcade\s*2026)/i;
const BROAD_TOPIC_RE = /(arcade|swag|prize\s*counter|build-a-thon|waterfall|facilitator|agents\s*for\s*impact|skills\s*arcade)/i;
const USER_HELP_RE = /(unable\s+to|cannot|can't|help\s+me|issue\s+with|problem\s+with|error|not\s+received|missing\s+points|didn't\s+receive|doubt|please\s+help|learning\s+skills|\?$)/i;

const TTL_MS = 10 * 1000;
const DETAIL_TTL_MS = 5 * 60 * 1000;

let cache = { ts: 0, data: null };
let inflight = null;
const topicCache = new Map();

function unescapeHtml(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&rsquo;/g, "'")
    .replace(/&lsquo;/g, "'")
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(s) {
  return unescapeHtml(String(s || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
}

function truncateWords(s, max = 185) {
  const clean = String(s || '').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > 90 ? cut.slice(0, sp) : cut).replace(/[.,;:\-\s]+$/, '') + '…';
}

function inferKicker(title) {
  const t = String(title || '');
  if (/swag\s*drop/i.test(t)) return 'Swag Drop';
  if (/build-a-thon/i.test(t)) return 'Build-a-thon';
  if (/fade\s*to\s*black|prize\s*counter|new\s*address/i.test(t)) return 'Official Update';
  if (/agents\s*for\s*impact|hackathon/i.test(t)) return 'Hackathon';
  if (/waterfall|facilitator|faq/i.test(t)) return 'Program Guide';
  return 'Live Update';
}

function extractFirstContentImage(cooked, fallbackImageUrl) {
  if (fallbackImageUrl && /^https:\/\//i.test(fallbackImageUrl) && !/emoji\.discourse-cdn\.com|avatar|user_avatar/i.test(fallbackImageUrl)) {
    return fallbackImageUrl;
  }
  const matches = [...String(cooked || '').matchAll(/<img[^>]+src="([^"]+)"[^>]*>/gi)];
  for (const m of matches) {
    const src = m[1];
    if (!/^https:\/\//i.test(src)) continue;
    if (/emoji\.discourse-cdn\.com|user_avatar|letter_avatar|gravatar/i.test(src)) continue;
    return src;
  }
  return '';
}

function computeVersion(tiers, refreshedAt, statusNotice, tiersBlocked, tierBanner, seasonEnded, forumTopics, gameCount, skillCount) {
  const sig = JSON.stringify({
    tiers,
    refreshedAt,
    statusNotice,
    tiersBlocked: Boolean(tiersBlocked),
    tierBanner: tierBanner || '',
    seasonEnded: Boolean(seasonEnded),
    gameCount: gameCount || 0,
    skillCount: skillCount || 0,
    topics: forumTopics.map(t => [t.id, t.createdAt, t.title, t.img || '', (t.excerpt || '').slice(0, 60)])
  });
  return crypto.createHash('sha1').update(sig).digest('hex').slice(0, 16);
}

async function fetchJsonSafe(url, headers, timeoutMs = 8000) {
  const r = await fetch(url, {
    headers: { ...headers, 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!r.ok) return null;
  return r.json();
}

async function hydrateTopic(topic, headers) {
  const id = topic.id;
  const cached = topicCache.get(id);
  const now = Date.now();
  const stamp = String(topic.last_posted_at || topic.bumped_at || topic.created_at || '');

  if (cached && cached.stamp === stamp && now - cached.ts < DETAIL_TTL_MS) {
    return cached.data;
  }

  let detail = null;
  try {
    detail = await fetchJsonSafe(`https://discuss.google.dev/t/${id}.json`, headers, 7000);
  } catch (_) {}

  if (!detail) {
    return cached ? cached.data : {
      id,
      title: topic.title,
      date: String(topic.created_at || '').slice(0, 10),
      createdAt: String(topic.created_at || ''),
      updatedAt: stamp,
      author: '',
      staff: false,
      kicker: inferKicker(topic.title),
      img: topic.image_url && !/emoji/i.test(topic.image_url) ? topic.image_url : '',
      excerpt: '',
      url: `https://discuss.google.dev/t/${topic.slug || 'topic'}/${id}`
    };
  }

  const p0 = (detail.post_stream && detail.post_stream.posts && detail.post_stream.posts[0]) || {};
  const author = String((p0.username || (detail.details && detail.details.created_by && detail.details.created_by.username)) || '');
  const staff = Boolean(p0.staff || p0.admin || p0.moderator || OFFICIAL_AUTHORS.has(author.toLowerCase()));
  const rawCooked = String(p0.cooked || '');
  const excerpt = truncateWords(stripTags(rawCooked), 185);
  const img = extractFirstContentImage(rawCooked, detail.image_url || topic.image_url || '');

  const data = {
    id,
    title: String(detail.title || topic.title || '').trim(),
    date: String(detail.created_at || topic.created_at || '').slice(0, 10),
    createdAt: String(detail.created_at || topic.created_at || ''),
    updatedAt: String(detail.last_posted_at || stamp),
    author,
    staff,
    kicker: inferKicker(detail.title || topic.title),
    img,
    excerpt,
    url: `https://discuss.google.dev/t/${detail.slug || topic.slug || 'topic'}/${id}`
  };

  topicCache.set(id, { ts: now, stamp, data });
  return data;
}

async function runFetch() {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (compatible; BadgeOrbitLiveSync/2.0)',
    'Accept-Language': 'en-US,en;q=0.9',
    'Cache-Control': 'no-cache'
  };

  const [arcadeRes, ...feedResults] = await Promise.allSettled([
    fetch(ARCADE_URL, { headers, signal: AbortSignal.timeout(10000) }),
    ...FORUM_FEEDS.map(u => fetchJsonSafe(u, headers, 8000))
  ]);

  const tiers = {};
  let refreshedAt = '';
  let statusNotice = '';
  let tiersBlocked = false;
  let tierBanner = '';
  let arcadePortalOk = false;
  let gameBadges = [];
  let retiredGamesExcluded = 0;
  let seasonEnded = new Date().toISOString().slice(0, 10) > SEASON_END_DATE;

  if (arcadeRes.status === 'fulfilled' && arcadeRes.value.ok) {
    arcadePortalOk = true;
    const raw = await arcadeRes.value.text();
    const unesc = unescapeHtml(raw);

    const fallbackTotals = {
      Trooper: 6000,
      Ranger: 4000,
      Champion: 3000,
      Legend: 2500
    };

    const tierNames = ['Trooper', 'Ranger', 'Champion', 'Legend'];
    for (const name of tierNames) {
      const openRe = new RegExp(`Arcade\\s+${name}[\\s\\S]{0,2400}?(\\d[\\d,]*)\\s*/\\s*(\\d[\\d,]*)\\s*spots\\s*left`, 'i');
      const openM = unesc.match(openRe);
      if (openM) {
        const remaining = parseInt(openM[1].replace(/,/g, ''), 10);
        const total = parseInt(openM[2].replace(/,/g, ''), 10);
        tiers[name] = { mode: 'open', remaining, total };
        continue;
      }

      const cardSliceMatch = unesc.match(new RegExp(`tier-card-title">\\s*Arcade\\s+${name}\\s*<[\\s\\S]{0,1800}?tier-points">\\s*([\\d,]+)\\s+${name}s`, 'i'));
      const winM = cardSliceMatch || unesc.match(new RegExp(`Arcade\\s+${name}[\\s\\S]{0,1800}?tier-points">\\s*([\\d,]+)\\s+${name}s`, 'i'));
      const slice = winM ? winM[0] : '';
      const pctM = slice.match(/tier-percent-text">\s*(\d+)\s*%/i);
      const widthM = slice.match(/width:\s*([\d.]+)\s*%/i);

      if (winM) {
        const winners = parseInt(winM[1].replace(/,/g, ''), 10);
        const pct = pctM ? parseInt(pctM[1], 10) : Math.round((winners / fallbackTotals[name]) * 100);
        const widthPct = widthM ? parseFloat(widthM[1]) : pct;
        tiers[name] = {
          mode: 'final',
          winners,
          pct,
          widthPct,
          total: fallbackTotals[name]
        };
      }
    }

    tiersBlocked = /Final\s+tiers\s+are\s+now\s+blocked/i.test(unesc)
      || Object.values(tiers).some(t => t && t.mode === 'final');
    if (tiersBlocked) {
      const banMatch = unesc.match(/Final\s+tiers\s+are\s+now\s+blocked[\s\S]{0,180}?winners!/i);
      tierBanner = banMatch
        ? stripTags(banMatch[0]).replace(/\s+/g, ' ').trim()
        : 'Final tiers are now blocked — congratulations to all the winners!';
    }

    if (tiersBlocked || /that'?s\s+a\s+wrap|reached\s+its\s+finale/i.test(unesc)) {
      seasonEnded = true;
    }

    const finalDateMatch = unesc.match(/Final\s+update(?:\s+made)?\s+on\s*(?:<[^>]+>\s*)*([^<\n".]{4,40})/i);
    const refMatch = unesc.match(/Last\s+(?:refreshed|updated):\s*([^<\n"]+)/i);
    if (finalDateMatch) {
      refreshedAt = stripTags(finalDateMatch[1]).replace(/\.\s*$/, '').trim();
    } else if (refMatch) {
      refreshedAt = stripTags(refMatch[1]);
    }

    const wrapMatch = unesc.match(/GG,\s*everyone![\s\S]{0,900}?invit(?:e|ation)\.?/i)
      || unesc.match(/Fade\s+to\s+Black[\s\S]{0,600}?\./i);
    if (wrapMatch) statusNotice = stripTags(wrapMatch[0]);

    const parsedGames = parseOfficialGameBadges(unesc, seasonEnded);
    gameBadges = parsedGames.games;
    retiredGamesExcluded = parsedGames.retiredCount;
  }

  // Merge candidates from all official Google Developer forum feeds
  const candidateMap = new Map();
  let forumFeedOk = false;
  for (const res of feedResults) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    forumFeedOk = true;
    const j = res.value;
    const list = (j.topic_list && j.topic_list.topics) || j.topics || [];
    for (const t of list) {
      if (!t || !t.id || !t.title) continue;
      if (!BROAD_TOPIC_RE.test(t.title)) continue;
      const existing = candidateMap.get(t.id);
      if (!existing || (t.image_url && !existing.image_url)) {
        candidateMap.set(t.id, t);
      }
    }
  }

  // Pre-filter obvious user support threads before hydrating
  const candidates = [...candidateMap.values()]
    .filter(t => OFFICIAL_TITLE_RE.test(t.title) || !USER_HELP_RE.test(t.title))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .slice(0, 18);

  const hydrated = await Promise.allSettled(candidates.map(t => hydrateTopic(t, headers)));
  const forumTopics = [];
  for (const h of hydrated) {
    if (h.status !== 'fulfilled' || !h.value) continue;
    const item = h.value;
    // Keep official team posts or clear announcement titles
    if (item.staff || (OFFICIAL_TITLE_RE.test(item.title) && !USER_HELP_RE.test(item.title))) {
      forumTopics.push(item);
    }
  }

  forumTopics.sort((a, b) => String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || '')));

  const skillBadges = loadSkillBadges();
  const catalog = {
    games: gameBadges,
    skills: skillBadges,
    total: seasonEnded ? skillBadges.length : gameBadges.length + skillBadges.length,
    meta: {
      activeSkills: skillBadges.length,
      endedGames: gameBadges.filter(g => g.closed).length,
      excludedDeprecatedSkills: 9,
      retiredGamesExcluded,
      seasonEnded,
      seasonEnd: SEASON_END_DATE
    }
  };
  const version = computeVersion(tiers, refreshedAt, statusNotice, tiersBlocked, tierBanner, seasonEnded, forumTopics, gameBadges.length, skillBadges.length);
  const payload = {
    source: ARCADE_URL,
    fetchedAt: new Date().toISOString(),
    refreshedAt,
    statusNotice,
    tiersBlocked,
    tierBanner,
    seasonEnded,
    seasonEnd: SEASON_END_DATE,
    tiers,
    forumTopics,
    catalog,
    version,
    sources: {
      arcadePortal: arcadePortalOk,
      googleForum: forumFeedOk
    }
  };

  if (Object.keys(tiers).length > 0 || forumTopics.length > 0) {
    cache = { ts: Date.now(), data: payload };
  }
  return payload;
}

async function fetchLiveArcadeData(force = false) {
  const now = Date.now();
  if (!force && cache.data && now - cache.ts < TTL_MS) {
    return { ...cache.data, cached: true };
  }
  if (!force && inflight) {
    return inflight;
  }
  inflight = runFetch().finally(() => { inflight = null; });
  return inflight;
}

function getCachedArcadeData() {
  return cache.data;
}

module.exports = async (req, res) => {
  try {
    const force = String((req.query && req.query.refresh) || '') === '1';
    const data = await fetchLiveArcadeData(force);
    res.status(200).json(data);
  } catch (e) {
    res.status(502).json({ error: 'Could not sync live Google Arcade data' });
  }
};
module.exports.fetchLiveArcadeData = fetchLiveArcadeData;
module.exports.getCachedArcadeData = getCachedArcadeData;

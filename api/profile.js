// Vercel function: reads any public Google Skills profile
module.exports = async (req, res) => {
  const m = String(req.query.url || '').match(/^https:\/\/(?:www\.)?(skills\.google|cloudskillsboost\.google)\/public_profiles\/([0-9a-f-]{36})/i);
  if (!m) return res.status(400).json({ error: 'Not a public profile link' });
  try {
    const r = await fetch(`https://www.${m[1]}/public_profiles/${m[2]}`, { headers: { 'Accept-Language': 'en-US' } });
    if (!r.ok) return res.status(502).json({ error: 'Profile not available' });
    const html = await r.text();
    const clean = s => s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '\n')
      .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\n\s*\n/g, '\n').trim();
    const h = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const images = {};
    for (const [tag] of html.matchAll(/<img[^>]*>/gi)) {
      const alt = tag.match(/alt=["']Badge for ([^"']+)/i), src = tag.match(/src=["'](https:[^"']+)/i);
      if (alt && src) images[clean(alt[1])] = src[1];
    }
    const av = html.match(/<ql-avatar[^>]*src=["'](https:[^"']+)/i);
    res.status(200).json({ images, avatar: av ? av[1] : '', name: h ? clean(h[1]) : '', text: clean(html) });
  } catch (e) {
    res.status(502).json({ error: 'Could not reach Google Skills' });
  }
};

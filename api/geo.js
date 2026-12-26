const COUNTRY_LANG = {
  ID: 'id',
  ES: 'es', MX: 'es', AR: 'es', CO: 'es', CL: 'es', PE: 'es', VE: 'es', EC: 'es',
  UY: 'es', PY: 'es', BO: 'es', CR: 'es', PA: 'es', DO: 'es', GT: 'es', HN: 'es',
  SV: 'es', NI: 'es',
  BR: 'pt', PT: 'pt', AO: 'pt', MZ: 'pt',
  FR: 'fr', MC: 'fr',
  DE: 'de', AT: 'de', LI: 'de',
  JP: 'ja',
  CN: 'zh', TW: 'zh', HK: 'zh', MO: 'zh'
};

export default function handler(req, res) {
  const raw = String(req.headers['x-vercel-ip-country'] || '').trim().toUpperCase();
  const country = /^[A-Z]{2}$/.test(raw) ? raw : '';
  const lang = COUNTRY_LANG[country] || 'en';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).end(JSON.stringify({ country, lang }));
}

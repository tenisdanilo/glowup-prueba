const { createHash, timingSafeEqual } = require('node:crypto');
const { authUser } = require('../lib/supabase');
const { reserveDurably } = require('../lib/generation-results');

const branch = 'codex/creditos-stripe-pruebas';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const secretFormat = /^[0-9a-f]{64}$/;
const modes = new Set(['normal', 'stored', 'confirmed']);
const fixture = Object.freeze({ story: 'Resultado ficticio de la prueba HTTP de GlowUp.', synthetic: true });

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const { VERCEL_ENV, VERCEL_GIT_COMMIT_REF, GLOWUP_HTTP_TEST_USER_ID, GLOWUP_HTTP_TEST_SECRET } = process.env;
  if (VERCEL_ENV !== 'preview' || VERCEL_GIT_COMMIT_REF !== branch ||
      !uuid.test(GLOWUP_HTTP_TEST_USER_ID || '') || !secretFormat.test(GLOWUP_HTTP_TEST_SECRET || '')) {
    return res.status(404).json({ error: 'Ruta no disponible.' });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido.' });

  try {
    const user = await authUser(req);
    if (!user?.id) return res.status(401).json({ error: 'Sesión requerida.' });
    const presented = req.headers['x-glowup-test-authorization'];
    const digest = value => createHash('sha256').update(value).digest();
    if (user.id !== GLOWUP_HTTP_TEST_USER_ID || !user.email_confirmed_at ||
        typeof presented !== 'string' || !secretFormat.test(presented) ||
        !timingSafeEqual(digest(presented), digest(GLOWUP_HTTP_TEST_SECRET))) {
      return res.status(403).json({ error: 'Acceso denegado.' });
    }
    const { body } = req;
    if (!body || Object.keys(body).length !== 1 || !modes.has(body.scenario)) {
      return res.status(400).json({ error: 'Escenario inválido.' });
    }

    const reservation = await reserveDurably(req, res, user, 'image', undefined,
      stage => body.scenario === stage);
    if (reservation) return await reservation.deliver(fixture);
  } catch {
    return res.status(503).json({ error: 'Prueba temporal no disponible.' });
  }
};

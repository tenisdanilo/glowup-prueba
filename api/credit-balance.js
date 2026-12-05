const { authUser, rpc } = require('../lib/supabase');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Método no permitido' });

  try {
    const user = await authUser(req);
    if (!user?.id) return res.status(401).json({ error: 'Inicia sesión para consultar el saldo.' });
    const credits = await rpc('glowup_credit_balance', { p_user_id: user.id });
    if (!Number.isInteger(credits) || credits < 0) throw new Error('Invalid credit balance');
    return res.status(200).json({ credits });
  } catch {
    return res.status(503).json({ error: 'El saldo no está disponible en este momento.' });
  }
};

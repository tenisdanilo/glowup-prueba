const { randomUUID } = require('node:crypto');
const { authUser, rpc } = require('./supabase');

module.exports = async function reserveCredit(req, res, kind = 'narrative', diagnose) {
  let failureStage = 'auth_unavailable';
  try {
    const user = await authUser(req);
    if (!user?.id) {
      diagnose?.('auth_required', 401);
      res.status(401).json({ error: 'Inicia sesión para utilizar esta herramienta.' });
      return null;
    }
    if (!user.email_confirmed_at) {
      diagnose?.('auth_unconfirmed', 403);
      res.status(403).json({ error: 'Confirma tu cuenta antes de utilizar esta herramienta.' });
      return null;
    }

    failureStage = 'credit_reservation_unavailable';
    const args = { p_user_id: user.id, p_request_id: randomUUID() };
    if (await rpc('glowup_reserve_typed_credit', { ...args, p_credit_kind: kind }) !== true) {
      diagnose?.('credit_unavailable', 402);
      res.status(402).json({ error: 'No tienes créditos disponibles.' });
      return null;
    }

    return async function refund() {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const refunded = await rpc('glowup_refund_credit', args);
          diagnose?.(refunded === true ? 'credit_refund_completed' : 'credit_refund_no_change');
          return;
        } catch {
          if (!diagnose) console.error('Error devolviendo crédito de IA', args.p_request_id);
        }
      }
      diagnose?.('credit_refund_failed');
    };
  } catch {
    if (diagnose) diagnose(failureStage, 503);
    else console.error('Error reservando crédito de IA');
    res.status(503).json({ error: 'No se pudo comprobar el saldo. Inténtalo más tarde.' });
    return null;
  }
};

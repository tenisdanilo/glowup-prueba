const { createHash, randomUUID } = require('node:crypto');
const { rpc } = require('./supabase');

const bucket = 'glowup-generation-results';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function enabled(env = process.env) {
  return env.VERCEL_ENV === 'preview' &&
    env.VERCEL_GIT_COMMIT_REF === 'codex/creditos-stripe-pruebas' &&
    env.ENABLE_GENERATION_RECOVERY === 'true';
}

async function objectRequest(key, method, body) {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) throw new Error('Storage configuration');
  const headers = { apikey: SUPABASE_SECRET_KEY, 'Content-Type': 'application/json' };
  if (SUPABASE_SECRET_KEY.startsWith('eyJ')) headers.Authorization = 'Bearer ' + SUPABASE_SECRET_KEY;
  const path = key.split('/').map(encodeURIComponent).join('/');
  const access = method === 'GET' ? 'authenticated/' : '';
  const response = await fetch(SUPABASE_URL.replace(/\/$/, '') + '/storage/v1/object/' + access + bucket + '/' + path,
    { method, headers, body, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Storage HTTP ' + response.status);
  if (method === 'GET') return response.json();
}

async function reserveDurably(req, res, user, kind, diagnose, checkpoint) {
  const operation = req.headers['x-glowup-operation-id'];
  if (typeof operation !== 'string' || !uuid.test(operation)) {
    res.status(400).json({ error: 'Falta un identificador de operación válido.' });
    return null;
  }

  const worker = randomUUID();
  const args = { p_user: user.id, p_operation: operation, p_worker: worker };
  const path = new URL(req.url, 'https://glowup.invalid').pathname;
  const hash = createHash('sha256').update(JSON.stringify([path, req.body])).digest('hex');
  const result = await rpc('glowup_generation_begin', { ...args, p_kind: kind, p_hash: hash });
  if (result.state === 'completed') {
    const payload = await objectRequest(result.key, 'GET');
    res.setHeader('X-GlowUp-Operation-State', 'completed');
    res.status(200).json(payload);
    return null;
  }
  if (result.state !== 'started') {
    const failures = {
      pending: [409, 'La solicitud sigue pendiente. Vuelve a intentarlo con los mismos datos para consultar su estado.'],
      refunded: [409, 'La operación anterior se cerró con el crédito devuelto. Puedes iniciar una nueva.'],
      conflict: [409, 'El identificador ya se usó con otros datos.'],
      result_expired: [410, 'El resultado guardado ha caducado.'],
      insufficient: [402, 'No tienes créditos disponibles.']
    };
    const [status, error] = failures[result.state] ?? [503, 'No se pudo comprobar el estado de la operación.'];
    res.setHeader('X-GlowUp-Operation-State', result.state);
    diagnose?.(result.state === 'insufficient' ? 'credit_unavailable' : 'operation_' + result.state, status);
    res.status(status).json({ error });
    return null;
  }

  const refund = async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (await rpc('glowup_generation_refund', args) === true) {
          res.setHeader('X-GlowUp-Operation-State', 'refunded');
          diagnose?.('credit_refund_completed');
        }
        return;
      } catch {
        // The operation remains recoverable if both refund attempts fail.
      }
    }
    console.error('generation_refund_unavailable', { operation });
    diagnose?.('credit_refund_failed');
  };

  refund.deliver = async payload => {
    try {
      await objectRequest(user.id + '/' + operation + '/' + worker + '.json', 'POST', JSON.stringify(payload));
    } catch {
      await refund();
      return res.status(502).json({ error: 'No se pudo guardar el resultado de la generación.' });
    }

    if (checkpoint?.('stored')) return res.status(503).json({ error: 'Interrupción ficticia tras guardar.' });

    // A lost response from the confirmation RPC leaves its outcome unknown.
    // The next request with the same ID recovers a committed result without charging anew.
    let completed;
    try {
      completed = await rpc('glowup_generation_complete', args);
    } catch {
      return res.status(503).json({ error: 'No se pudo confirmar la operación. Vuelve a intentarlo con los mismos datos.' });
    }
    if (completed !== true) {
      return res.status(409).json({ error: 'La operación venció antes de poder entregar el resultado.' });
    }
    if (checkpoint?.('confirmed')) return res.status(503).json({ error: 'Interrupción ficticia tras confirmar.' });
    res.setHeader('X-GlowUp-Operation-State', 'completed');
    diagnose?.('image_delivered', 200);
    return res.status(200).json(payload);
  };
  return refund;
}

module.exports = { enabled, reserveDurably };

const { randomBytes } = require('node:crypto');
const runRecoveryTest = require('./test-credit-recovery');

const previewOrigin = 'https://glowup-prueba-git-codex-creditos-stripe-pruebas-content-flow5.vercel.app';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const { VERCEL_ENV, VERCEL_GIT_COMMIT_REF, GLOWUP_HTTP_TEST_USER_ID, GLOWUP_HTTP_TEST_SECRET, SUPABASE_URL } = process.env;
  if (VERCEL_ENV !== 'preview' || VERCEL_GIT_COMMIT_REF !== 'codex/creditos-stripe-pruebas' ||
      !uuid.test(GLOWUP_HTTP_TEST_USER_ID || '') || !/^[0-9a-f]{64}$/.test(GLOWUP_HTTP_TEST_SECRET || '')) {
    return res.status(404).json({ error: 'Ruta no disponible.' });
  }

  if (req.method === 'POST') {
    if (req.headers.origin !== previewOrigin ||
        !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return res.status(403).json({ error: 'Solicitud rechazada.' });
    }
    // The existing handler verifies the Supabase session and the exact user ID.
    // Replace any caller-provided value. The server secret never reaches the browser.
    req.headers['x-glowup-test-authorization'] = GLOWUP_HTTP_TEST_SECRET;
    return runRecoveryTest(req, res);
  }
  if (req.method !== 'GET') return res.status(405).json({ error: 'Método no permitido.' });
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL || '')) {
    return res.status(503).json({ error: 'Configuración de prueba incompleta.' });
  }

  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
    "form-action 'none'", "script-src 'nonce-" + nonce + "' https://esm.sh",
    "connect-src 'self' " + new URL(SUPABASE_URL).origin,
  ].join('; '));
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(page(nonce));
};

function page(nonce) {
  return `<!doctype html>
<html lang="es">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Prueba de recuperación de créditos</title>
<h1>Prueba de recuperación de créditos</h1>
<p>Usa la sesión de la cuenta ficticia en <a href="/cuenta.html">Mi cuenta</a>.</p>
<p>Cada escenario usa el mismo identificador al reintentar en esta pestaña.</p>
<fieldset id="cases">
  <legend>Escenarios</legend>
  <button type="button" data-case="normal">Reserva y recuperación</button>
  <button type="button" data-case="stored">Interrupción después de guardar</button>
  <button type="button" data-case="confirmed">Interrupción después de confirmar</button>
  <button type="button" data-case="unauthorized">Comprobar rechazos</button>
</fieldset>
<pre id="result" aria-live="polite"></pre>
<script type="module" nonce="${nonce}">
  const fields = document.querySelector('#cases');
  const result = document.querySelector('#result');
  const configResponse = await fetch('/api/supabase-public-config', {cache: 'no-store'});
  if (!configResponse.ok) {
    fields.disabled = true;
    result.textContent = 'Configuración pública no disponible.';
  }
  if (configResponse.ok) {
    const config = await configResponse.json();
    const {createClient} = await import('https://esm.sh/@supabase/supabase-js@2');
    const client = createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: {persistSession: true, autoRefreshToken: true, detectSessionInUrl: false}
    });
    fields.addEventListener('click', async event => {
      const mode = event.target.dataset.case;
      if (!mode) return;
      fields.disabled = true;
      try {
        const {data: {session}} = await client.auth.getSession();
        const scenario = mode === 'unauthorized' ? 'normal' : mode;
        const key = 'glowup-recovery-test:' + scenario;
        const operation = sessionStorage.getItem(key) || crypto.randomUUID();
        if (mode !== 'unauthorized') sessionStorage.setItem(key, operation);
        const headers = {'Content-Type': 'application/json', 'X-GlowUp-Operation-Id': operation};
        const send = async (path, token) => {
          const response = await fetch(path, {
            method: 'POST', cache: 'no-store', redirect: 'error',
            headers: token ? {...headers, Authorization: 'Bearer ' + token} : headers,
            body: JSON.stringify({scenario})
          });
          const payload = await response.json();
          return 'HTTP ' + response.status +
            (response.headers.get('X-GlowUp-Operation-State') ? ' · ' + response.headers.get('X-GlowUp-Operation-State') : '') +
            (payload.synthetic === true ? ' · JSON ficticio recibido' : '') +
            (typeof payload.error === 'string' ? ' · ' + payload.error : '');
        };
        let report;
        if (mode === 'unauthorized') {
          report = 'Sin sesión: ' + await send(location.pathname);
          if (session?.access_token) report += '\\nSin secreto: ' +
            await send('/api/test-credit-recovery', session.access_token);
        } else {
          report = session?.access_token ? await send(location.pathname, session.access_token) :
            'Inicia sesión con la cuenta ficticia en Mi cuenta.';
        }
        result.textContent = (result.textContent + '\\n' + mode + ' · ' + operation + '\\n' + report).trim();
      } catch {
        result.textContent += '\\nNo se pudo completar la solicitud de prueba.';
      } finally {
        fields.disabled = false;
      }
    });
  }
</script>
</html>`;
}

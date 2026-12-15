const { randomUUID } = require('node:crypto');
const reserveCredit = require('../lib/ai-credits');

const model = 'gemini-3.1-flash-lite-image';

module.exports = async function handler(req, res) {
  const requestId = randomUUID();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-GlowUp-Request-Id', requestId);

  function diagnose(event, status, geminiStatus) {
    console.info('image_generation', { requestId, event, status, geminiStatus });
  }

  function reject(event, status, error, geminiStatus) {
    diagnose(event, status, geminiStatus);
    return res.status(status).json({ error });
  }

  if (req.method !== 'POST') {
    return reject('method_not_allowed', 405, 'Método no permitido');
  }

  diagnose('request_received');
  if (process.env.ENABLE_IMAGE_GENERATION !== 'true') {
    return reject('generation_disabled', 503, 'Generación desactivada para evitar costes.');
  }

  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  if (!prompt || prompt.length > 1200) {
    return reject('invalid_prompt', 400, 'Escribe una descripción de 1 a 1200 caracteres.');
  }

  const key = (process.env.GEMINI_API_KEY || '').replace(/\s+/g, '');
  if (!key) {
    return reject('gemini_key_missing', 503, 'Falta GEMINI_API_KEY en la configuración.');
  }
  if (!/^[\x21-\x7E]+$/.test(key)) {
    return reject('gemini_key_invalid', 503, 'La clave de Gemini contiene caracteres no válidos. Revísala en Vercel.');
  }

  const refund = await reserveCredit(req, res, 'image', diagnose);
  if (!refund) return;
  diagnose('credit_reserved');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  let response;
  let data;
  try {
    diagnose('gemini_requested');
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['IMAGE'] }
      }),
      signal: controller.signal
    });
    if (response.ok) data = await response.json().catch(() => null);
  } catch {
    await refund();
    return reject(controller.signal.aborted ? 'gemini_timeout' : 'gemini_network_error', 502,
      'La conexión con Gemini falló. Consulta los registros de Vercel para ver el motivo técnico.');
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    await refund();
    return reject('gemini_http_error', 502, `Gemini respondió HTTP ${response.status}. Revisa modelo, permisos o cuota.`,
      response.status);
  }

  const inline = data?.candidates?.[0]?.content?.parts?.find(part => part.inlineData?.data)?.inlineData;
  if (typeof inline?.data !== 'string' || !inline.data.trim()) {
    await refund();
    return reject('gemini_no_image', 502, 'Gemini respondió, pero no devolvió ninguna imagen.');
  }

  const mime = inline.mimeType || 'image/png';
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
    await refund();
    return reject('gemini_unsupported_image', 502, 'Formato de imagen no compatible.');
  }

  diagnose('image_delivered', 200);
  return res.status(200).json({ image: `data:${mime};base64,${inline.data}` });
};

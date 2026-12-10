const Stripe = require('stripe');
const { rpc } = require('../lib/supabase');
const { testPackage } = require('../lib/test-packages');

const paymentEvents = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded'
]);

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET } = process.env;
  if (!STRIPE_SECRET_KEY?.startsWith('sk_test_') || !STRIPE_WEBHOOK_SECRET) {
    return res.status(503).json({ error: 'Configuración de pruebas incompleta' });
  }

  const stripe = new Stripe(STRIPE_SECRET_KEY);
  let event;
  try {
    const signature = req.headers['stripe-signature'];
    if (!signature) return res.status(400).json({ error: 'Falta la firma de Stripe' });

    // Keep the original bytes. Serializing parsed JSON invalidates the Stripe signature.
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 1024 * 1024) return res.status(413).json({ error: 'Notificación demasiado grande' });
      chunks.push(bytes);
    }
    event = stripe.webhooks.constructEvent(Buffer.concat(chunks), signature, STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).json({ error: 'Firma de Stripe no válida' });
  }

  if (!paymentEvents.has(event.type)) return res.status(200).json({ received: true });

  const incoming = event.data.object;
  if (event.livemode || !incoming?.id?.startsWith('cs_test_')) {
    return res.status(400).json({ error: 'Pago de pruebas no válido' });
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(incoming.id, { expand: ['line_items'] });
    if (session.payment_status !== 'paid') return res.status(200).json({ received: true });

    const packageCode = session.metadata?.package_code;
    const product = testPackage(packageCode);
    if (!product) return res.status(200).json({ received: true });
    if (!product.priceId) return res.status(503).json({ error: 'Precio de pruebas sin configurar' });

    const userId = session.client_reference_id;
    const validUser = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(userId || '');
    const items = session.line_items?.data || [];
    // La compra de prueba anterior al nuevo sistema no lleva la etiqueta.
    // La excepción se limita a la sesión original configurada en Vercel.
    const expectedLedger = session.metadata?.credit_ledger === 'test_v1';
    const originalTestPurchase = packageCode === 'guionista' && session.metadata?.credit_ledger == null &&
      session.id === process.env.STRIPE_LEGACY_TEST_SESSION_ID;

    if (session.livemode || session.mode !== 'payment' || session.currency !== 'eur' ||
        session.amount_total !== product.amount || session.line_items?.has_more || items.length !== 1 ||
        items[0].quantity !== 1 || items[0].price?.id !== product.priceId ||
        (!expectedLedger && !originalTestPurchase) || session.metadata.user_id !== userId || !validUser) {
      return res.status(200).json({ received: true });
    }

    const credited = await rpc('glowup_credit_test_package', {
      p_user_id: userId,
      p_stripe_session_id: session.id,
      p_package_code: packageCode
    });
    if (typeof credited !== 'boolean') throw new Error('Unexpected credit RPC response');
    return res.status(200).json({ received: true, credited });
  } catch {
    console.error('Error procesando el pago de pruebas', event.id);
    return res.status(500).json({ error: 'No se pudieron acreditar los créditos' });
  }
};

module.exports.config = { api: { bodyParser: false } };

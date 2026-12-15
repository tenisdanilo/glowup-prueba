const packages = new Map([
  ['guionista', { amount: 990, priceEnv: 'STRIPE_PRICE_GUIONISTA' }],
  ['creador_visual', { amount: 1490, priceEnv: 'STRIPE_PRICE_CREADOR_VISUAL' }],
  ['proyecto_completo', { amount: 1990, priceEnv: 'STRIPE_PRICE_PROYECTO_COMPLETO' }]
]);

function testPackage(code) {
  const product = packages.get(code);
  if (!product) return null;
  return { ...product, priceId: process.env[product.priceEnv] };
}

module.exports = { testPackage };

const packages = new Map([
  ['guionista', { amount: 990, priceEnv: 'STRIPE_PRICE_GUIONISTA' }],
  ['creador_visual', { amount: 1490, priceEnv: 'STRIPE_PRICE_CREADOR_VISUAL' }]
]);

function testPackage(code) {
  const product = packages.get(code);
  if (!product) return null;
  return { ...product, priceId: process.env[product.priceEnv] };
}

module.exports = { testPackage };

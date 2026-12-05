const generateText = require('./generate-text');
const generateImage = require('./generate-image');

// Preserve the old response shape while using the authenticated generation handlers.
module.exports = function handler(req, res) {
  const image = req.body?.type === 'image';
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body.error) return json(body);
    return json({ result: image ? body.image : body.text });
  };
  return (image ? generateImage : generateText)(req, res);
};

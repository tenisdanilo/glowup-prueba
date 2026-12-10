function withoutVisualSections(story) {
  let visual = false;
  return story.split(/\r?\n/).filter(line => {
    const heading = line.trim().replace(/\*\*/g, '');
    if (/^(?:IMAGEN EN PANTALLA|PROMPT VISUAL)\b/i.test(heading)) visual = true;
    if (/^(?:ESCENA\s+\d+|NARRACI[ÓO]N|VOZ EN OFF|HECHOS A VERIFICAR|FUENTES A CONSULTAR|NOTA DE RIGOR)\b/i.test(heading)) visual = false;
    return !visual;
  }).join('\n').trim();
}

module.exports = { withoutVisualSections };

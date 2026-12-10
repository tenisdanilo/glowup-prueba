const reserveCredit = require('../lib/ai-credits');
const { authUser } = require('../lib/supabase');

// GlowUp Studio AI — Idea a video V9. CommonJS para Vercel.
// Mantener ENABLE_PUBLIC_AI=false fuera de pruebas controladas.
const respond = (res, status, payload) => res.status(status).json(payload);
const ranges = {3:[360,450],5:[600,750],10:[1200,1500],15:[1800,2200]};

// Cuenta exclusivamente la narracion, nunca las descripciones visuales.
function extractNarration(story) {
  const lines = story.split(/\r?\n/);
  let inNarration = false;
  const paragraphs = [];
  for (const line of lines) {
    const cleaned = line.replace(/\*\*/g,'').trim();
    if (/^(?:NARRACI[ÓO]N|VOZ EN OFF)\s*:/i.test(cleaned)) {
      inNarration = true;
      const after = cleaned.replace(/^(?:NARRACI[ÓO]N|VOZ EN OFF)\s*:/i,'').trim();
      if (after) paragraphs.push(after);
      continue;
    }
    if (/^(?:IMAGEN EN PANTALLA|PROMPT VISUAL|ESCENA\s+\d+|HECHOS A VERIFICAR|COMPROBACI[ÓO]N FINAL|T[ÍI]TULO|NOTA DE RIGOR|FUENTES A CONSULTAR)\b/i.test(cleaned)) {
      inNarration = false;
    }
    if (inNarration && cleaned && !/^[-=]{3,}$/.test(cleaned)) paragraphs.push(cleaned);
  }
  return paragraphs.join(' ');
}
function countWords(value) {
  return (value.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu) || []).length;
}

// Comprobaciones locales: no generan llamadas adicionales a la API.
function auditStory(story, words, minimum, maximum) {
  const checks=[];
  const matches=(pattern)=>[...story.matchAll(pattern)].length;
  const scenes=matches(/^\s*\*{0,2}ESCENA\s+\d+/gim);
  const narrations=matches(/^\s*\*{0,2}(?:NARRACI[ÓO]N|VOZ EN OFF)\s*:/gim);
  const images=matches(/^\s*\*{0,2}IMAGEN EN PANTALLA\s*:/gim);
  const prompts=matches(/^\s*\*{0,2}PROMPT VISUAL\s*:/gim);
  if (words===0) checks.push('No se han podido identificar los bloques de narración.');
  else if (words<minimum) checks.push(`Narración insuficiente: ${words} palabras; objetivo mínimo ${minimum}.`);
  else if (words>maximum) checks.push(`Narración demasiado larga: ${words} palabras; máximo ${maximum}.`);
  if (!scenes) checks.push('No se detectaron escenas numeradas.');
  if (scenes && narrations!==scenes) checks.push(`Estructura: ${scenes} escenas y ${narrations} encabezados de narración.`);
  if (scenes && images!==scenes) checks.push(`Estructura: ${scenes} escenas y ${images} secciones de imagen.`);
  if (scenes && prompts!==scenes) checks.push(`Estructura: ${scenes} escenas y ${prompts} prompts visuales.`);
  if (!/HECHOS A VERIFICAR/i.test(story)) checks.push('Falta la sección de hechos a verificar.');
  if (!/FUENTES A CONSULTAR/i.test(story)) checks.push('Falta la sección de fuentes a consultar.');
  if (!/CONTEXTO Y RECREACIONES/i.test(story)) checks.push('Falta identificar el contexto y las recreaciones.');
  const suspicious=[
    [/campanas? de (?:la )?iglesia|iglesia medieval/i,'Posible anacronismo religioso: verifica iglesia/campanas para el periodo.'],
    [/tel[eé]fono|autom[oó]vil|electricidad|fotograf[ií]a|ferrocarril/i,'Tecnología moderna mencionada: revisa la época.']
  ];
  for (const [re,message] of suspicious) if (re.test(story)) checks.push(message);
  return checks;
}

module.exports = async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'POST') return respond(res,405,{error:'Método no permitido'});
  const trial = process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'codex/creditos-stripe-pruebas' &&
    Date.now() < Date.parse("2026-12-10T10:12:53.079Z");
  if (!trial && process.env.ENABLE_PUBLIC_AI !== 'true') return respond(res,503,{error:'Generación desactivada. Activa temporalmente la IA solo para pruebas protegidas.'});
  const apiKey=(process.env.CLAVE_API_DE_OPENAI || '').trim();
  if (!apiKey) return respond(res,503,{error:'Falta configurar CLAVE_API_DE_OPENAI en Vercel.'});

  const body=typeof req.body==='string' ? (()=>{try{return JSON.parse(req.body)}catch{return {}}})() : (req.body || {});
  const topic=typeof body.topic==='string' ? body.topic.trim() : '';
  if (topic.length < 10 || topic.length > 1800) return respond(res,400,{error:'Escribe una idea entre 10 y 1800 caracteres.'});
  const format=['documental','historia','educativo','short'].includes(body.format)?body.format:'documental';
  const tone=['cinematografico','cercano','sereno','dinamico'].includes(body.tone)?body.tone:'cinematografico';
  const duration=[3,5,10,15].includes(Number(body.duration))?Number(body.duration):5;
  const [minimum,maximum]=ranges[duration];
  const mode=body.mode==='creativo'?'creativo':'riguroso';
  const sceneCount=({3:3,5:4,10:7,15:10})[duration];
  // Apuntar al 85 % de la banda evita quedar justo en el mínimo al redactar.
  const sceneTarget=Math.ceil((minimum + (maximum-minimum)*0.55)/sceneCount);
  const sceneLower=Math.floor(minimum/sceneCount);
  const sceneUpper=Math.ceil(maximum/sceneCount);
  const scenePlan=Array.from({length:sceneCount},(_,i)=>`ESCENA ${i+1}: escribe DOS párrafos de NARRACIÓN de unas ${Math.round(sceneTarget/2)} palabras cada uno. Objetivo ${sceneTarget} palabras en la escena; mínimo ${sceneLower}, máximo ${sceneUpper}.`).join('\n');

  const modeInstructions=mode==='riguroso'
    ? 'MODO DOCUMENTAL RIGUROSO: Separa hechos contrastables y recreaciones. No inventes instituciones, citas, eventos o bibliografía. No afirmes que has consultado fuentes externas; ofrece fuentes concretas solo si conoces con alta confianza el título/autor y marca toda referencia para verificación.'
    : 'MODO NARRACIÓN CREATIVA: Prioriza tensión narrativa, personajes y estructura emocional. Señala claramente qué personajes o sucesos son ficticios; no presentes como históricos detalles inventados.';
  const instructions=`Eres guionista documental y editor de rigor factual para creadores de YouTube en español. Entrega un GUION COMPLETO LISTO PARA NARRAR, nunca un esquema. Respeta estos requisitos:\n${modeInstructions}\n

1. APERTURA: las primeras 35-55 palabras de la primera escena deben contener una situación humana específica con una consecuencia clara (riesgo, dilema, descubrimiento o contraste comprobable). Evita abrir con vistas panorámicas, amanecer, el foro bullicioso, "cómo era realmente", "imagina esto", "detente un segundo", "en este vídeo" y preguntas genéricas. El conflicto de apertura debe resolverse o retomarse antes del cierre, sin suspenso artificioso.
2. NARRACIÓN: escribe EXACTAMENTE ${sceneCount} escenas. Usa DOS párrafos sustanciales por cada encabezado NARRACIÓN:; el segundo debe contener un suceso nuevo, evidencia, consecuencia o decisión, NUNCA un resumen o moraleja. Cada escena necesita entre ${sceneLower} y ${sceneUpper} palabras de NARRACIÓN, con objetivo de ${sceneTarget}; total objetivo ${sceneTarget*sceneCount}, banda obligatoria ${minimum}-${maximum}. No cuentes IMAGEN EN PANTALLA ni PROMPT VISUAL como narración. Cuenta SOLO las palabras de los bloques NARRACIÓN. Cada escena debe mostrar una acción o decisión concreta, cambiar la situación y pasar a la siguiente con una transición natural. Al menos dos escenas deben incluir un detalle material o costumbre históricamente defendible que sorprenda al espectador. Evita resúmenes, moralejas abstractas, generalidades y repeticiones.
3. RIGOR: si es historia, delimita lugar y periodo. No mezcles instituciones, edificios, espectáculos ni costumbres de épocas distintas sin explicarlo; evita nombrar lugares o prácticas cuya existencia o fecha no puedas sostener con alta confianza. No atribuyas a personajes ficticios cargos o privilegios incompatibles con su condición ni presentes diálogos recreados como citas. Distingue hechos documentados, inferencias y dramatización. No inventes referencias, autores, fechas ni citas.
4. PERSONAJES: declara antes de la primera escena cuáles son recreaciones ficticias. Limita el número de protagonistas y fija para cada uno edad aproximada, oficio, condición social, vestuario y aspecto; mantenlos sin contradicciones en todo el guion. No conviertas casos particulares en experiencias universales ni presentes sentimientos inventados como hechos históricos.
5. VISUALES: en IMAGEN EN PANTALLA describe una toma realmente filmable y una acción visible. Cada PROMPT VISUAL debe ser autónomo y utilizable para imagen 16:9: lugar y fecha, sujeto principal con rasgos consistentes, acción, objetos y materiales, arquitectura y vestuario propios del contexto, composición de cámara, iluminación realista y textura cinematográfica. Para cada escena especifica un plano general y un detalle cercano que puedan ilustrar la acción. No escribas etiquetas vagas como "vida cotidiana", "ambiente vibrante" o "calidez familiar" sin detalles visibles. No añadas elementos anacrónicos, texto superpuesto, marcas de agua ni prometas que ya se han generado imágenes.
6. FORMATO FIJO (sin tablas): TÍTULO; CONTEXTO Y RECREACIONES (1-3 líneas); luego escenas numeradas y temporizadas. En CADA escena coloca exactamente los encabezados 'NARRACIÓN:', 'IMAGEN EN PANTALLA:' y 'PROMPT VISUAL:' en líneas propias, seguidos de sus párrafos. Finaliza con 'HECHOS A VERIFICAR:' incluyendo afirmaciones específicas y 'FUENTES A CONSULTAR:' con tipos de fuentes, sin inventar referencias. NO declares tu propio recuento de palabras; el sistema lo calculará.
7. PLAN OBLIGATORIO DE ESCENAS: ${sceneCount} escenas. Objetivo por escena: ${sceneTarget} palabras de voz en off (admisible ${sceneLower}-${sceneUpper}); total objetivo ${sceneTarget*sceneCount}. El encabezado NARRACIÓN: debe ir seguido de DOS párrafos desarrollados y diferentes antes de IMAGEN EN PANTALLA. Mantén los bloques de imagen más breves que la narración. Revisa la extensión de cada escena mentalmente antes de concluir. No reduzcas la longitud para ahorrar texto.\n8. Escribe todo en español. No incluyas código, instrucciones de API ni explicaciones técnicas. Prioriza la narración sobre los prompts si el espacio es limitado. Evita menciones anacrónicas y no inventes títulos de libros o citas. Elige una escena que cambie concretamente las circunstancias del protagonista, otra que revele un detalle histórico específico y un cierre que retome y resuelva el asunto inicial sin moralejas genéricas.`;
  const prompt=`IDEA: ${topic}\nFORMATO: ${format}\nMODALIDAD: ${mode}\nPLAN DE EXTENSIÓN POR ESCENA:\n${scenePlan}\nDURACIÓN SOLICITADA: ${duration} minutos\nESTILO: ${tone}\nEXTENSIÓN OBLIGATORIA DE NARRACIÓN: ${minimum}-${maximum} palabras (solo bloques NARRACIÓN); apunta a ${sceneTarget*sceneCount}. Narra lo suficiente para ese tiempo. Si el tema es histórico, delimita el periodo y marca claramente las recreaciones.`;

  if (trial) {
    if (topic !== "Un documental breve sobre el faro de Alejandría y cómo guiaba a los navegantes en la Antigüedad." || duration !== 3) {
      return respond(res,503,{error:'Fuera de la prueba temporal de guiones.'});
    }
    try {
      const user = await authUser(req);
      if (!user?.email_confirmed_at) return respond(res,401,{error:'Inicia sesión con tu cuenta confirmada.'});
      const model = await fetch('https://api.openai.com/v1/models/gpt-4o-mini', {
        headers: { Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(8000)
      });
      if (!model.ok) return respond(res,502,{error:'OpenAI rechazó la comprobación previa del modelo (HTTP ' + model.status + ').'});
      const modelInfo = await model.json();
      if (modelInfo.id !== 'gpt-4o-mini') return respond(res,502,{error:'OpenAI no confirmó gpt-4o-mini.'});
    } catch {
      return respond(res,502,{error:'No se pudo verificar el acceso a gpt-4o-mini.'});
    }
  }
  const refund = await reserveCredit(req, res);
  if (!refund) return;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),90000);
  try {
    const response=await fetch('https://api.openai.com/v1/chat/completions',{
      method:'POST',
      headers:{'Authorization':`Bearer ${apiKey}`,'Content-Type':'application/json'},
      body:JSON.stringify({model:'gpt-4o-mini',temperature:0.45,max_tokens:({3:3400,5:5100,10:9300,15:13500})[duration],messages:[{role:'system',content:instructions},{role:'user',content:prompt}]}),
      signal:controller.signal
    });
    const data=await response.json().catch(()=>null);
    if (!response.ok) {
      console.error('OpenAI story failed',{status:response.status,code:data?.error?.code||'unknown'});
      await refund();
      return respond(res,502,{error:response.status===429?'Límite o cuota de OpenAI alcanzado. Revisa el saldo y los límites.':`OpenAI no pudo preparar el guion (HTTP ${response.status}). Revisa los registros de Vercel.`});
    }
    const story=data?.choices?.[0]?.message?.content;
    if (typeof story!=='string'||!story.trim()) {
      await refund();
      return respond(res,502,{error:'OpenAI no devolvió un guion válido.'});
    }
    const narration=extractNarration(story);
    const words=countWords(narration);
    const footer=words===0?'AVISO DE CONTROL: No se pudieron identificar los bloques NARRACIÓN para contar las palabras.':
      words<minimum?`AVISO DE DURACIÓN: se han contado ${words} palabras de narración, menos de las ${minimum} mínimas previstas. El guion probablemente será demasiado corto.`:
      words>maximum?`AVISO DE DURACIÓN: se han contado ${words} palabras de narración, más de las ${maximum} máximas previstas. El guion probablemente será demasiado largo.`:
      `CONTROL DE DURACIÓN: ${words} palabras de narración contadas por el servidor; dentro del objetivo de ${minimum}-${maximum} palabras.`;
    const checks=auditStory(story,words,minimum,maximum);
    const sceneTexts=story.split(/^\s*\*{0,2}ESCENA\s+\d+[^\n]*/gim).slice(1);
    const sceneWordCounts=sceneTexts.map(section=>countWords(extractNarration(section)));
    sceneWordCounts.forEach((n,i)=>{if(n<sceneLower) checks.push(`Escena ${i+1}: ${n} palabras narradas, mínimo orientativo ${sceneLower}.`)});
    if(sceneWordCounts.length!==sceneCount) checks.push(`Se esperaban ${sceneCount} escenas y se encontraron ${sceneWordCounts.length}.`);
    const audit=checks.length ? `CONTROL DE CALIDAD (revisión necesaria):\n- ${checks.join('\n- ')}` : 'CONTROL DE CALIDAD: estructura y extensión superan las comprobaciones automáticas.';
    const result=`${story.trim()}\n\n---\n${footer}\n\n${audit}\nNota: Estas comprobaciones no certifican la exactitud histórica ni la calidad literaria; contrasta el contenido con fuentes fiables antes de publicar.`;
    return respond(res,200,{story:result,quality:{words,minimum,maximum,mode,scenesExpected:sceneCount,issues:checks}});
  } catch(error) {
    console.error('Story connection failed',{type:error?.name||'unknown'});
    await refund();
    return respond(res,502,{error:error?.name==='AbortError'?'La generación superó el tiempo máximo de espera.':'Error de conexión al generar el guion. Consulta los registros de Vercel.'});
  } finally {clearTimeout(timer);}
};

const PREFERRED_MODEL_ORDER = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-1.5-flash"
];

const TIPOS = ["image/jpeg", "image/png", "image/webp"];

function normalizeLevel(val, allowed, fallback) {
  const clean = String(val || "").toLowerCase().trim();
  return allowed.includes(clean) ? clean : fallback;
}

function toStringArray(arr, fallbackItem) {
  if (Array.isArray(arr) && arr.length > 0) {
    return arr
      .map((x) => (typeof x === "string" ? x : JSON.stringify(x)))
      .filter(Boolean);
  }
  return fallbackItem ? [fallbackItem] : [];
}

function buildFallbackResponse({ cultivo, descripcion }) {
  const planta =
    cultivo && cultivo.trim() ? cultivo.trim() : "Planta no especificada";
  const obs =
    descripcion && descripcion.trim()
      ? ` Observación reportada: ${descripcion.trim()}.`
      : "";

  return {
    planta_identificada: planta,
    diagnostico: "Orientación preliminar",
    confianza: "baja",
    gravedad: "no_aplica",
    sintomas_observados: [
      "Revisa hojas, tallos o frutos en busca de manchas, decoloración, bordes secos o presencia de plagas." +
        obs
    ],
    causas_probables: [
      "Posible variación de riego, exposición a la luz o inicio de afección localizada por confirmar."
    ],
    recomendaciones: [
      "Toma una foto cercana y con buena iluminación de la parte afectada y revisa la humedad del sustrato.",
      "Consulta a un especialista o agrónomo ante dudas o si los síntomas avanzan."
    ],
    consultar_especialista: true,
    aviso: "Es una orientación preliminar y no sustituye a un agrónomo."
  };
}

function normalizeModelId(name) {
  if (!name || typeof name !== "string") return "";
  return name.replace(/^models\//i, "").trim();
}

function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== "string") return null;
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

async function listAvailableModels(apiKey) {
  const url =
    "[https://generativelanguage.googleapis.com/v1beta/models?key=](https://generativelanguage.googleapis.com/v1beta/models?key=)" +
    encodeURIComponent(apiKey);
  const response = await fetch(url, { method: "GET" });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const msg = data?.error?.message || `HTTP ${response.status}`;
    throw new Error(`ListModels (${response.status}): ${msg}`);
  }

  const models = Array.isArray(data?.models) ? data.models : [];
  const supported = models
    .filter((m) => {
      const methods = Array.isArray(m.supportedGenerationMethods)
        ? m.supportedGenerationMethods
        : [];
      const id = normalizeModelId(m.name).toLowerCase();
      return (
        methods.includes("generateContent") &&
        id.includes("gemini") &&
        !id.includes("embedding") &&
        !id.includes("imagen") &&
        !id.includes("veo")
      );
    })
    .map((m) => normalizeModelId(m.name));

  const ordered = [];
  for (const pref of PREFERRED_MODEL_ORDER) {
    for (const id of supported) {
      if ((id === pref || id.startsWith(pref)) && !ordered.includes(id)) {
        ordered.push(id);
      }
    }
  }
  for (const id of supported) {
    if (!ordered.includes(id)) ordered.push(id);
  }
  return ordered;
}

async function callGemini(model, apiKey, mimeType, base64Data, prompt) {
  const cleanModel = normalizeModelId(model);
  const url =
    "[https://generativelanguage.googleapis.com/v1beta/models/](https://generativelanguage.googleapis.com/v1beta/models/)" +
    encodeURIComponent(cleanModel) +
    ":generateContent?key=" +
    encodeURIComponent(apiKey);

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64Data } }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json"
      }
    })
  });

  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Método no permitido." });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  body = body || {};

  let rawImg = body.imagen || body.imageBase64 || body.image || "";
  let tipoImagen = body.tipoImagen || body.mimeType || "image/jpeg";

  if (typeof rawImg === "string" && rawImg.includes(";base64,")) {
    const [head, part] = rawImg.split(";base64,");
    const detected = head.replace(/^data:/i, "").trim();
    if (detected) tipoImagen = detected;
    rawImg = part || "";
  }

  const imagen =
    typeof rawImg === "string" ? rawImg.replace(/\s+/g, "").trim() : "";
  if (!imagen) {
    return res
      .status(400)
      .json({ error: "Selecciona una foto para continuar." });
  }
  if (!TIPOS.includes(tipoImagen)) {
    tipoImagen = "image/jpeg";
  }

  const cultivo = String(body.cultivo || "").slice(0, 80);
  const descripcion = String(body.descripcion || "").slice(0, 300);

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("Falta GEMINI_API_KEY en el entorno.");
    return res
      .status(200)
      .json(buildFallbackResponse({ cultivo, descripcion }));
  }

  const prompt = [
    "Eres un asistente de sanidad vegetal en español para AgroVisión IA.",
    "Analiza la imagen de la planta y responde SOLO con un objeto JSON válido con estas claves exactas:",
    '{ "planta_identificada": "string", "diagnostico": "string breve", "confianza": "alta|media|baja", "gravedad": "leve|moderada|grave|no_aplica", "sintomas_observados": ["string"], "causas_probables": ["string"], "recomendaciones": ["string"], "consultar_especialista": true, "aviso": "Es una orientación preliminar y no sustituye a un agrónomo." }',
    cultivo ? `Cultivo indicado: ${cultivo}.` : "Cultivo no especificado.",
    descripcion ? `Descripción del usuario: ${descripcion}.` : ""
  ].join("\n");

  let candidates = [...PREFERRED_MODEL_ORDER];

  try {
    const found = await listAvailableModels(apiKey);
    if (found.length > 0) candidates = found;
  } catch (e) {
    console.error("Error consultando modelos:", e?.message || e);
  }

  for (const model of candidates) {
    try {
      const r = await callGemini(model, apiKey, tipoImagen, imagen, prompt);
      if (r.ok) {
        const text =
          r.data?.candidates?.[0]?.content?.parts
            ?.map((p) => p.text || "")
            .join("") || "";
        const parsed = extractJsonObject(text);
        if (parsed && typeof parsed === "object") {
          const planta =
            typeof parsed.planta_identificada === "string" &&
            parsed.planta_identificada.trim()
              ? parsed.planta_identificada.trim()
              : cultivo || "Planta analizada";

          const diag =
            typeof parsed.diagnostico === "string" &&
            parsed.diagnostico.trim()
              ? parsed.diagnostico.trim()
              : "Análisis visual completado";

          const confianza = normalizeLevel(
            parsed.confianza,
            ["alta", "media", "baja"],
            "media"
          );
          const gravedad = normalizeLevel(
            parsed.gravedad,
            ["leve", "moderada", "grave", "no_aplica"],
            "leve"
          );

          return res.status(200).json({
            planta_identificada: planta,
            diagnostico: diag,
            confianza,
            gravedad,
            sintomas_observados: toStringArray(
              parsed.sintomas_observados,
              "Sin síntomas evidentes reportados."
            ),
            causas_probables: toStringArray(
              parsed.causas_probables,
              "Sin causas específicas identificadas."
            ),
            recomendaciones: toStringArray(
              parsed.recomendaciones,
              "Mantén observación y buen manejo del cultivo."
            ),
            consultar_especialista:
              typeof parsed.consultar_especialista === "boolean"
                ? parsed.consultar_especialista
                : gravedad === "moderada" ||
                  gravedad === "grave" ||
                  confianza === "baja",
            aviso:
              typeof parsed.aviso === "string" && parsed.aviso.trim()
                ? parsed.aviso.trim()
                : "Es una orientación preliminar y no sustituye a un agrónomo."
          });
        }
        console.error(`JSON inválido en ${model}`);
      } else {
        console.error(
          `Error en ${model} (${r.status}):`,
          r.data?.error?.message || "error"
        );
      }
    } catch (e) {
      console.error(`Fallo llamando a ${model}:`, e?.message || e);
    }
  }

  return res
    .status(200)
    .json(buildFallbackResponse({ cultivo, descripcion }));
}

const PREFERRED_MODEL_ORDER = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
  "gemini-1.5-flash"
];

function buildFallbackDiagnosis({ cultivo, descripcion, reason }) {
  const plantaDetectada =
    cultivo && cultivo !== "No sé / otro"
      ? cultivo
      : "Planta / hoja enviada (verificación visual)";

  const detalleExtra = descripcion
    ? ` Observación reportada: ${descripcion}.`
    : "";

  return {
    planta: plantaDetectada,
    confianza: "Baja (respaldo)",
    gravedad: "Baja",
    resumen:
      "Se generó una orientación preliminar de respaldo porque el servicio externo de IA no devolvió una respuesta válida en este momento." +
      detalleExtra,
    sintomas: [
      "Revisar coloración de hojas, bordes secos, manchas o alteraciones en flores y tallos.",
      "Confirmar si el síntoma está localizado en una hoja o avanza hacia brotes nuevos."
    ],
    causas_probables: [
      "Estrés hídrico (exceso o falta de riego) o cambios bruscos de luz.",
      "Posible inicio de mancha foliar o plaga localizada que requiere inspección cercana.",
      reason ? `Motivo técnico del respaldo: ${reason}` : "Respuesta temporal no disponible del modelo."
    ],
    recomendaciones: [
      "Mantén la planta en buena iluminación sin sol directo extremo si está estresada y riega solo cuando el sustrato lo requiera.",
      "Aísla o poda con herramienta limpia las partes muy dañadas si notas avance.",
      "Vuelve a intentar el análisis en unos minutos o con una foto más nítida y con buena luz."
    ],
    aviso:
      "Resultado de orientación preliminar. No sustituye la revisión de un especialista o ingeniero agrónomo."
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
  const url = `[https://generativelanguage.googleapis.com/v1beta/models?key=$](https://generativelanguage.googleapis.com/v1beta/models?key=$){encodeURIComponent(apiKey)}`;
  const response = await fetch(url, { method: "GET" });
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const msg = data?.error?.message || `HTTP ${response.status}`;
    throw new Error(`ListModels falló (${response.status}): ${msg}`);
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
  for (const preferred of PREFERRED_MODEL_ORDER) {
    const exactMatch = supported.find((id) => id === preferred);
    if (exactMatch && !ordered.includes(exactMatch)) {
      ordered.push(exactMatch);
    }
    const prefixMatches = supported.filter(
      (id) => id.startsWith(preferred) && !ordered.includes(id)
    );
    for (const match of prefixMatches) {
      ordered.push(match);
    }
  }

  for (const id of supported) {
    if (!ordered.includes(id)) {
      ordered.push(id);
    }
  }

  return ordered;
}

async function callGeminiWithModel(model, apiKey, mimeType, base64Data, prompt) {
  const cleanModel = normalizeModelId(model);
  const url = `[https://generativelanguage.googleapis.com/v1beta/models/$](https://generativelanguage.googleapis.com/v1beta/models/$){encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: mimeType,
                data: base64Data
              }
            }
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

  const { imageBase64, mimeType, cultivo, descripcion } = req.body || {};

  if (!imageBase64 || !mimeType) {
    return res.status(400).json({ error: "Falta la imagen o su tipo de archivo." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(200).json({
      diagnostico: buildFallbackDiagnosis({
        cultivo,
        descripcion,
        reason: "Variable GEMINI_API_KEY no configurada"
      })
    });
  }

  const prompt = [
    "Analiza esta imagen de una planta en español para la aplicación AgroVisión IA.",
    `Cultivo indicado por el usuario: ${cultivo || "No especificado"}.`,
    `Descripción del usuario: ${descripcion || "Sin descripción adicional"}.`,
    "Responde ÚNICAMENTE con un objeto JSON válido con esta estructura exacta:",
    '{"planta":"string","confianza":"Alta | Media | Baja","gravedad":"Baja | Media | Alta","resumen":"string","sintomas":["string"],"causas_probables":["string"],"recomendaciones":["string"],"aviso":"Esta es una orientación preliminar y no sustituye la visita de un especialista o agrónomo."}'
  ].join("\n");

  let candidateModels = [...PREFERRED_MODEL_ORDER];
  let lastFailureReason = "";

  try {
    const discovered = await listAvailableModels(apiKey);
    if (discovered.length > 0) {
      candidateModels = discovered;
    } else {
      lastFailureReason = "ListModels no devolvió modelos compatibles con generateContent";
    }
  } catch (err) {
    lastFailureReason = err?.message || "Error al consultar modelos disponibles";
    console.error("Error consultando modelos de Gemini:", lastFailureReason);
  }

  for (const model of candidateModels) {
    try {
      const result = await callGeminiWithModel(model, apiKey, mimeType, imageBase64, prompt);

      if (result.ok) {
        const text =
          result.data?.candidates?.[0]?.content?.parts
            ?.map((p) => p.text || "")
            .join("") || "";
        const parsed = extractJsonObject(text);

        if (parsed && typeof parsed === "object") {
          return res.status(200).json({
            diagnostico: {
              planta: parsed.planta || cultivo || "Planta analizada",
              confianza: parsed.confianza || "Media",
              gravedad: parsed.gravedad || "Baja",
              resumen: parsed.resumen || "Análisis completado con Gemini.",
              sintomas: Array.isArray(parsed.sintomas) ? parsed.sintomas : [],
              causas_probables: Array.isArray(parsed.causas_probables)
                ? parsed.causas_probables
                : [],
              recomendaciones: Array.isArray(parsed.recomendaciones)
                ? parsed.recomendaciones
                : [],
              aviso:
                parsed.aviso ||
                "Esta es una orientación preliminar y no sustituye la visita de un especialista o agrónomo."
            }
          });
        }
        lastFailureReason = `Respuesta no JSON del modelo ${model}`;
      } else {
        const msg = result.data?.error?.message || `HTTP ${result.status}`;
        lastFailureReason = `${model} (${result.status}): ${msg}`;
        console.error("Error de la API:", result.status, lastFailureReason);
      }
    } catch (err) {
      lastFailureReason = `${model}: ${err?.message || "Error de red"}`;
      console.error("Error de la API:", lastFailureReason);
    }
  }

  return res.status(200).json({
    diagnostico: buildFallbackDiagnosis({
      cultivo,
      descripcion,
      reason: lastFailureReason
    })
  });
}

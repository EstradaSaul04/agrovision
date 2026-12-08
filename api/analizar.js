// Backend serverless: POST /api/analizar
// Recibe { imagen (base64), tipoImagen, cultivo, descripcion } y devuelve el diagnóstico en JSON usando Gemini.

const TIPOS = ["image/jpeg", "image/png", "image/webp"];
const MAX_BASE64 = 7_000_000; // ~5 MB de imagen
const MODELO = "gemini-2.5-flash";

const SISTEMA = `Eres un asistente de sanidad vegetal que orienta a productores agrícolas en México.
Analiza la imagen de una planta u hoja y responde SOLO con un objeto JSON válido, sin texto extra ni markdown, con esta forma:
{
  "planta_identificada": string,
  "diagnostico": string,
  "confianza": "alta" | "media" | "baja",
  "gravedad": "leve" | "moderada" | "grave" | "no_aplica",
  "sintomas_observados": string[],
  "causas_probables": string[],
  "recomendaciones": string[],
  "consultar_especialista": boolean,
  "aviso": string
}
Reglas: escribe en español sencillo; no inventes certeza, usa "posible" cuando dudes; si la imagen no muestra una planta o es muy borrosa, usa diagnostico "No se pudo analizar la imagen", confianza "baja", gravedad "no_aplica" y pide una mejor foto en recomendaciones; prefiere medidas culturales y de bajo riesgo, y si mencionas productos, recomienda leer la etiqueta y consultar a un técnico; pon consultar_especialista en true si la gravedad es moderada o grave o la confianza es baja. El aviso debe decir que es una orientación preliminar y no sustituye a un agrónomo.`;

function responder(res, status, cuerpo) {
  res.status(status).json(cuerpo);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return responder(res, 405, { error: "Método no permitido." });

  const clave = process.env.GEMINI_API_KEY;
  if (!clave) {
    console.error("Falta GEMINI_API_KEY");
    return responder(res, 500, { error: "El servicio no está configurado." });
  }

  const { imagen, tipoImagen, cultivo = "", descripcion = "" } = req.body || {};

  // Validaciones
  if (!imagen || typeof imagen !== "string") return responder(res, 400, { error: "Selecciona una foto para continuar." });
  if (!TIPOS.includes(tipoImagen)) return responder(res, 400, { error: "Usa una imagen JPG, PNG o WebP." });
  if (imagen.length > MAX_BASE64) return responder(res, 413, { error: "La imagen es muy grande. Intenta con otra de menos de 5 MB." });

  const texto = [
    "Analiza esta planta.",
    cultivo ? `Cultivo indicado por el usuario: ${String(cultivo).slice(0, 80)}.` : "",
    descripcion ? `Descripción del usuario: ${String(descripcion).slice(0, 300)}.` : "",
  ].filter(Boolean).join(" ");

  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), 25000);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODELO}:generateContent?key=${encodeURIComponent(clave)}`;
    const r = await fetch(url, {
      method: "POST",
      signal: controlador.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SISTEMA }] },
        contents: [{
          role: "user",
          parts: [
            { inline_data: { mime_type: tipoImagen, data: imagen } },
            { text: texto },
          ],
        }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      }),
    });

    if (r.status === 429) return responder(res, 429, { error: "Hay muchas consultas. Espera un minuto e inténtalo de nuevo." });
    if (r.status === 400 || r.status === 401 || r.status === 403) {
      console.error("Error de autenticación con Gemini:", r.status);
      return responder(res, 500, { error: "El servicio no está disponible por ahora." });
    }
    if (!r.ok) {
      console.error("Error de la API:", r.status, await r.text());
      return responder(res, 502, { error: "El servicio de IA no está disponible por ahora." });
    }

    const datos = await r.json();
    const bruto = datos.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const limpio = bruto.replace(/```json|```/g, "").trim();

    let resultado;
    try {
      resultado = JSON.parse(limpio);
    } catch {
      return responder(res, 502, { error: "No pudimos interpretar el resultado. Inténtalo otra vez." });
    }
    if (!resultado.diagnostico) return responder(res, 502, { error: "No pudimos interpretar el resultado. Inténtalo otra vez." });

    return responder(res, 200, resultado);
  } catch (e) {
    if (e.name === "AbortError") return responder(res, 504, { error: "El análisis tardó demasiado. Intenta nuevamente." });
    console.error(e);
    return responder(res, 500, { error: "Ocurrió un error inesperado. Inténtalo de nuevo." });
  } finally {
    clearTimeout(temporizador);
  }
};

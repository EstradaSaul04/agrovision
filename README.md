# AgroVisión IA

Estructura:
- public/index.html  -> frontend (HTML, CSS y JS en un solo archivo)
- api/analizar.js    -> backend serverless (protege la API key y llama al modelo)

## Despliegue en Vercel
1. Sube la carpeta a un repositorio de GitHub.
2. En vercel.com: Add New > Project > importa el repositorio.
3. Settings > Environment Variables: crea ANTHROPIC_API_KEY con tu clave.
4. Deploy. Vercel sirve /public y convierte /api/analizar.js en endpoint.

## Prueba local
npm i -g vercel
vercel dev   (usa un archivo .env con ANTHROPIC_API_KEY)

# Porra Atlético de Madrid Forever

Quiniela para un grupo de amigos: cada uno pronostica los partidos oficiales del Atlético de Madrid y la clasificación
se calcula sola. Es una web pensada para el móvil, sin instalar nada.

![Pronósticos, clasificación y detalle de un partido](docs/capturas.png)

*Los jugadores y pronósticos de las capturas son inventados.*

## Qué hace

- Para apuntarse basta un nombre y un PIN, más un código que solo conoce el grupo.
- El calendario y los resultados llegan solos de ESPN: cada 3 horas, y cada 15 minutos mientras hay partido.
- Los pronósticos se pueden cambiar hasta que empieza el partido. Hasta ese momento nadie ve los de los demás.
- Clasificación con desempates e historial de cada jugador.
- El administrador puede corregir resultados y fechas, añadir u ocultar partidos y poner un PIN nuevo a quien lo olvide.

## Puntos

| Acierto | Puntos |
| --- | --- |
| Signo (1X2) | 1 |
| Goles del Atleti | 2 |
| Resultado exacto | 4 |

Todo suma: clavar el resultado son 7 puntos.

## Cómo está hecho

Funciona en el plan gratuito de Cloudflare (Workers y la base de datos D1), sin servidor propio y sin dependencias:
`wrangler` solo se usa para probar y publicar.

- `src/worker.js`: la API y la tarea programada que consulta ESPN.
- `public/`: la app, en HTML, CSS y JavaScript sin frameworks.
- `migrations/`: el esquema de la base de datos.
- `test/`: pruebas del servidor con una base de datos en memoria y un ESPN simulado.

De los PIN y de las sesiones solo se guarda su hash (los PIN, con PBKDF2 y sal). Los intentos fallados están limitados
por jugador y por conexión.

## Probarlo

Probado con Node 24.

```
npm install
npm run db:local
npm run dev
```

La app queda en http://localhost:8788. El primero que se apunta es el administrador.

Las pruebas se lanzan con `npm test`.

## Publicarlo en tu cuenta de Cloudflare

1. `npx wrangler login`
2. `npx wrangler d1 create porra-atleti`, y copia el `database_id` que te dé en `wrangler.jsonc`.
3. `npm run db:remote`
4. `npm run deploy`
5. Abre la web y apúntate antes que nadie, porque el primero es el administrador. En la pestaña Admin, pon el código
   del grupo.

---

Hecho por [directsop.es](https://directsop.es). Sin relación con el Atlético de Madrid ni con ESPN.

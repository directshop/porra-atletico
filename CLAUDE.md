# PORRA ATLÉTICO DE MADRID FOREVER

Quiniela de un grupo de amigos del Atleti. Entran todos los partidos oficiales: signo 1X2 = 1 punto, goles del Atleti = 2,
resultado exacto = 4. **Todo suma** (un pleno son 7). Textos en castellano.

- **Hosting:** Cloudflare Workers (plan gratuito) + base de datos D1. Nada en servidores ni dominios propios.
- **Repositorio público:** https://github.com/directshop/porra-atletico. Aquí no se escribe nunca nada del grupo real:
  ni nombres, ni la dirección de la web, ni el código del grupo.
- **Notas privadas:** en `CLAUDE.local.md`, que git ignora: la dirección de la web y cuándo se puede publicar.
- **La web es privada:** no se indexa (`noindex` + `robots.txt`) y para apuntarse hace falta el **código del grupo**,
  que pone el administrador desde la pestaña Admin (se guarda en D1, no en el código).

## Cómo funciona

- `src/worker.js`: API en `/api/*` y cron cada 15 min que sincroniza con ESPN
  (`site.api.espn.com/.../soccer/all/teams/1068/schedule`, sin clave). Solo va a ESPN si hace
  más de 3 h de la última vez o si hay un partido empezado sin resultado final. Se descartan amistosos.
  El mismo cron borra los contadores de intentos y las sesiones caducados.
- `public/`: la app (HTML + JS sin frameworks). `_headers` pone CSP y `noindex`.
- `migrations/`: esquema de D1. Cambios de esquema = migración nueva, nunca editar una ya aplicada.
- `test/`: pruebas del servidor (`npm test`), con D1 en memoria y ESPN simulado.
- Acceso: nombre + PIN (4–8 cifras, PBKDF2). 5 PIN fallados bloquean 15 min. El **primero que se apunta es admin**.
  El nombre vale con o sin acentos y mayúsculas.
- Los intentos (PIN y código del grupo) se cuentan **antes** de comprobarlos y en una sola consulta, para que el límite
  valga también con peticiones simultáneas.
- Los pronósticos se cierran al empezar el partido (lo comprueba el servidor) y los de los demás se ven a partir de ahí.
- El admin puede corregir resultado/fecha (queda "a mano" y la sincronización ya no lo pisa), ocultar partidos,
  añadir partidos a mano, cambiar PIN, renombrar, dar admin y borrar jugadores.
- Si ESPN acaba trayendo un partido creado a mano, se enlaza con él: conserva los pronósticos y la fecha pasa a ser la de ESPN.

## Probar en local

```
npm install
npm test
npx wrangler d1 migrations apply porra-atleti --local
npx wrangler dev --port 8788 --test-scheduled
```
Configuración `porra` en `.claude/launch.json`. La base local vive en `.wrangler/` (ignorada por git).
El cron se lanza a mano con `http://localhost:8788/__scheduled?cron=*/15+*+*+*+*`.

## Subir a producción

Solo cuando el usuario lo pida con la frase que está en `CLAUDE.local.md`. Sin esa frase no se sube nada.

1. `npm test`, `git add -A` y commit.
2. Si hay migraciones nuevas: `npx wrangler d1 migrations apply porra-atleti --remote`.
3. `npx wrangler deploy`
4. Comprobar que la web da 200 y que `/api/me` responde JSON; luego `git push`.

## No tocar

- La base de datos remota (jugadores, pronósticos) es la buena: no se borra ni se resetea.
- Credenciales de Cloudflare: las guarda `wrangler login` en el perfil del usuario, no en el proyecto.

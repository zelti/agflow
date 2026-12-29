# Instalación

[English](../en/installation.md) · **Español** · [Volver al README](../../README.es.md)

## Paso a paso

### 1. Bajas agflow una sola vez

```bash
git clone https://github.com/zelti/agflow.git ~/agflow
```

Esta carpeta es la **fuente**. No se trabaja dentro de ella: desde aquí se instala en los proyectos, y la primera instalación también deja los scripts del kit en esta máquina (paso 4).

### 2. Miras qué haría, sin tocar nada

```bash
~/agflow/install.sh --dry-run ~/ruta/al/proyecto
```

Muestra la lista de archivos que crearía o cambiaría, con las diferencias. Revisas antes de que se escriba nada.

### 3. Lo instalas

```bash
~/agflow/install.sh ~/ruta/al/proyecto
```

La primera vez hace unas preguntas, casi todas con la respuesta adivinada:

| Pregunta | Ejemplo | Cómo la adivina |
|---|---|---|
| Repositorio de GitHub | `acme/tienda` | lee el `origin` de git |
| Tablero | `github-projects` | GitHub Projects si hay repo en GitHub; `local` si no |
| Número del Project | `4` | lo das tú (`gh project list --owner acme`) |
| Adaptador de stack | `laravel-phpdevforge` | si existe `artisan`, es Laravel; si no, Node |
| Nombre del sitio | `tienda` | el nombre de la carpeta principal |
| Ramas | `develop` / `main` | valores por defecto |

Las respuestas quedan en **`.agflow.json`**. Desde ese momento ese archivo es del proyecto: el instalador no lo vuelve a tocar (una excepción: la actualización a 2.8 convierte un `.agflow.conf` antiguo en este JSON, con los mismos valores). Para cambiar una respuesta, lo editas a mano.

Las respuestas también pueden venir de variables de entorno (`REPO`, `BOARD`, `BOARD_PROJECT`, `STACK_ADAPTER`, `SITE_NAME`, `INTEGRATION_BRANCH`, `RELEASE_BRANCH`). Con `--yes` usa el valor por defecto para todo lo demás y no pregunta nada.

### 4. Qué escribe en el proyecto

```
proyecto/
├── .agflow.json          ← tus respuestas (del proyecto)
├── .agflow/
│   ├── crew                   ← punto de entrada: reenvía al kit instalado en esta máquina
│   └── MANIFEST               ← los archivos que agflow administra aquí
├── .claude/settings.json      ← bloqueos + hook al terminar para Claude Code
├── .agents/hooks.json         ← lo mismo para Antigravity
├── .claude/skills/ y .agents/skills/   ← coordinate, plan, verify
├── AGENTS.md / CLAUDE.md      ← las reglas del flujo para los agentes
├── .gitignore                 ← agrega .worktrees/ y carpetas temporales
└── .dockerignore / .gitattributes   ← solo si el proyecto los tiene: dejan los archivos de agentes fuera de producción
```

Los scripts mismos (`crew`, los comandos de tickets y worktrees, los hooks, los adaptadores de stack y de tablero) **no** se copian en el proyecto. `install.sh` corre `install-kit.sh`, que los instala una sola vez por máquina en `~/.local/share/agflow/kit/<versión>/` y deja `current` apuntando ahí. Todos los proyectos usan `current`, así que un arreglo de los scripts llega a todos tus proyectos al actualizar agflow, sin un pull request en cada uno.

Desde la 2.3 pasa lo mismo con las skills de agflow (`agflow-coordinate`, `agflow-plan`, `agflow-verify`) y sus hooks (la revisión al terminar y el guard de comandos de Antigravity): `install-kit.sh` los instala en tu configuración de usuario de Claude Code (`~/.claude/`) y de Antigravity (`~/.gemini/config/`). Solo agrega las entradas de agflow y guarda una copia de cada archivo de configuración que cambia (`<archivo>.agflow-backup-<fecha>`). Los hooks no hacen nada en repositorios sin `.agflow.conf`. `./install-kit.sh --remove-global` los vuelve a quitar. Para dejarlos dentro de un proyecto (así corren dondequiera que se clone), pon `AGENT_SETUP=project` en su `.agflow.conf`.

Detalles importantes:

- **`AGENTS.md`:** el instalador solo escribe dentro de un bloque marcado `<!-- agflow:start -->` … `<!-- agflow:end -->`. Lo que escribiste fuera de las marcas se queda.
- **`CLAUDE.md`** pasa a ser la línea `@AGENTS.md` (Claude Code la importa) solo si no existe o si ya es esa línea.
- **Proyectos con Laravel Boost** (`boost.json`): Boost genera `AGENTS.md`, `CLAUDE.md` o `GEMINI.md` a partir de `.ai/guidelines/`. agflow escribe `.ai/guidelines/agflow.md` y la primera vez te avisa que corras `php artisan boost:update`. Desde ahí, cada actualización del kit también pone las reglas nuevas en la sección de agflow de esos archivos, así que basta un PR.
- **Si ya tenías un `.claude/settings.json` propio**, no se pierde: queda en `.agflow/extra-claude-settings.json` y se combina con el administrado. Lo mismo con `.agents/hooks.json`.
- **Producción:** ninguno de estos archivos hace falta para que la app funcione. Si el proyecto tiene `.dockerignore`, el instalador agrega un bloque (`# agflow:start` … `# agflow:end`) que los deja fuera de la imagen Docker; si tiene `.gitattributes`, pone la misma lista con `export-ignore`, para los despliegues con `git archive`. Tus líneas fuera del bloque se quedan. Un despliegue que hace `git pull` en el servidor no puede saltarse archivos versionados; están fuera de `public/`, así que la web nunca los sirve.
- **Plantilla de issues:** con un tablero de GitHub agrega `.github/ISSUE_TEMPLATE/task.yml`, salvo que el proyecto ya tenga plantillas propias.

### Instalar en la rama de un ticket

A `install.sh` o `update.sh` les puedes dar un worktree en vez de la carpeta principal, por ejemplo para instalar o actualizar agflow con un ticket y mergearlo como cualquier otro cambio. Los valores por defecto (nombre del sitio) salen de la carpeta principal; haces commit de los archivos en la rama del worktree.

### 5. Commit en `develop`

En `develop`, por una razón concreta:

- **los hooks se leen desde la carpeta principal**, que queda en `develop`;
- **los cuartos de cada ticket (worktrees) nacen de `develop`**, así que también necesitan los scripts.

`main` lo recibe en la próxima publicación; agflow no lo necesita ahí antes.

### 6. Actualizar después

```bash
cd ~/agflow && git pull
./update.sh --dry-run ~/ruta/al/proyecto
./update.sh ~/ruta/al/proyecto
```

`update.sh` primero instala el kit nuevo en la máquina (`install-kit.sh`): con eso solo, cualquier arreglo de los scripts llega a todos los proyectos. Después reescribe los archivos de agflow del proyecto, que cambian solo cuando cambian las reglas, las skills o las entradas de los hooks; lleva una lista (`.agflow/MANIFEST`) para borrar los que una versión nueva ya no use. Si lo corres dos veces seguidas, la segunda no cambia nada. `update.sh --check` no escribe nada y sale con 3 si el proyecto tiene cambios pendientes (0 si está al día).

Para actualizar solo el kit, sin tocar ningún proyecto: `./install-kit.sh`. Para volver a un kit anterior: `ln -sfn 2.1.0 ~/.local/share/agflow/kit/current`.

**De 2.0 a 2.1.** Los scripts salen del proyecto: `update.sh` instala el kit en la máquina, cambia `.agflow/crew` por el reenvío y borra `.agflow/lib.sh`, `adapter.sh`, `board.sh`, `VERSION` y el resto. Durante la 2.1.x quedan dos reenvíos pequeños en `.agflow/hooks/`, para los worktrees abiertos antes de actualizar (su configuración todavía llama a esa ruta). Cada proyecto necesita este último pull request; después, solo los cambios de reglas o skills lo necesitan.

**Desde 1.x.** `update.sh` también migra un proyecto 1.x (`.agents-flow/`, `.agents-flow.conf`, `flow`) directo al formato actual: primero mueve a los nombres nuevos tu conf, tus archivos `extra-*.json` y el tablero local. Los worktrees abiertos con 1.x conviene terminarlos o volver a crearlos.

### ¿Por qué instala los scripts por máquina en vez de copiarlos en cada proyecto?

- **Una actualización para todos los proyectos:** un arreglo de `crew`, del guardia o de un adaptador no necesita un pull request por proyecto.
- **Más seguro:** los scripts viven fuera de todos los repositorios, así que un agente no puede editar el guardia ni el hook de término desde su cuarto.
- **El costo:** el proyecto necesita agflow instalado en la máquina. Sin él, `.agflow/crew` lo dice, y el guardia bloquea todos los comandos en vez de dejarlos pasar. Cada proyecto declara el kit más viejo con que funciona (`AGFLOW_KIT_MIN` en `.agflow/crew`), así que un kit viejo en otra máquina falla con un mensaje claro.

## Qué necesita y por qué

### Siempre

| Herramienta | Para qué | Por qué esa |
|---|---|---|
| **bash 4+** | todos los scripts | está en cualquier Linux y los agentes lo ejecutan sin instalar nada |
| **git** | ramas y, sobre todo, **worktrees** | los worktrees dan varias copias de trabajo, cada una en su rama, con un mismo historial: la base de "un cuarto por ticket" |
| **agflow** (el programa del panel, `~/.local/bin/agflow`) | todo el kit: guardia de comandos, tickets, tableros, worktrees, el chequeo, el gancho de parada, los adaptadores de stack y el instalador (desde 2.7) | un solo programa tipado en vez de bash con python3; `.agflow/crew` le reenvía. Sin él, el guardia rechaza todos los comandos y `crew` dice que lo instales |

### Según el tablero

| Tablero | Requiere | Por qué |
|---|---|---|
| `github-projects` / `github-issues` | **`gh`** (GitHub CLI) con sesión iniciada | crea y edita issues y etiquetas, mueve tarjetas del Project, abre PRs |
| `local` | nada extra | es un archivo JSON en tu máquina |

`gh` también se usa para los PRs (`publish` y el resumen del tablero): en la v1 el código siempre vive en GitHub.

### Según el adaptador de stack

| Adaptador | Requiere | Por qué |
|---|---|---|
| `laravel-phpdevforge` | **PHP DevForge (`forge`)** y **Docker** con Postgres | PHP, Composer y pnpm viven dentro de los contenedores de DevForge, no en tu máquina (`forge run`); `forge link` crea el sitio de cada ticket; la base se copia con `pg_dump \| psql` dentro del contenedor de Postgres |
| `node` | **node** + **pnpm, npm o yarn** | instala, prueba y compila; cada ticket usa su propio puerto (3000 + número del ticket) |
| `go-phpdevforge` | **PHP DevForge 0.6.0+** con Go encendido (`forge go on <carpeta>`), y el proyecto dentro de esa carpeta | Go vive dentro del contenedor de Go de DevForge, no en tu máquina (`forge run --go`); `go vet` + `go test`, `gofmt` y `go build`; cada ticket usa su propio puerto, en `PORT` (8100 + número del ticket). el programa de cada ticket corre en su propia dirección, `https://<proyecto>-t<n>.phpforge.dev` |

### Los agentes

| Agente | Qué usa |
|---|---|
| **Claude Code** | `.claude/settings.json`: bloqueos y hook al terminar |
| **Antigravity** | `.agents/hooks.json`: hook al terminar y guardia de comandos (Antigravity no permite bloqueos en el repo, por eso se hace con un hook) |

### Opcional: la terminal del teléfono

**herdr**, y el panel por HTTPS. Mira [la terminal del teléfono](commands.md#la-terminal-del-teléfono).

### Opcional: el panel con tu propio dominio

Además de Tailscale, el panel puede ir detrás de tu propio proxy HTTPS. Anota los nombres a los que puede responder en `~/.config/agflow/config.json` y reinicia el servicio:

```json
{ "web": { "hosts": ["agflow.phpforge.dev"] } }
```

El panel escucha entonces también en `~/.local/share/agflow/web/web.sock`, con el mismo login. Comparte esa carpeta con el proxy, **nunca la de arriba**: ahí está `agflow.sock`, que no pide contraseña. El proxy debe conservar `Host`, poner `X-Forwarded-Proto` y agregar la dirección del cliente al final de `X-Forwarded-For`.

**Con PHP DevForge**, cuyo Apache solo habla con sus propios contenedores, un contenedor pequeño reenvía el tráfico. Agrégalo al `docker-compose.local.yml` de DevForge:

```yaml
services:
  agflowdev:
    image: alpine/socat:latest
    container_name: agflowdev
    user: "1000:1000"   # los tuyos: id -u, id -g
    command: TCP-LISTEN:7777,fork,reuseaddr UNIX-CONNECT:/run/agflow/web.sock
    volumes:
      - type: bind
        source: ${HOME}/.local/share/agflow/web
        target: /run/agflow
        bind:
          create_host_path: false
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    restart: unless-stopped
```

Luego, con agflow ya reiniciado (crea la carpeta compartida), desde la carpeta de DevForge: `docker compose up -d --no-deps agflowdev` y `echo agflowdev:7777 > custom/proxy/agflow`. El panel abre en `https://agflow.<tu dominio de desarrollo>`; el teléfono debe resolver ese nombre a este PC y confiar en el certificado de DevForge. Es una dirección nueva: ahí hay que iniciar sesión, instalar la app y registrar las notificaciones y la huella otra vez.

### Sistema operativo

Hecho y probado en **Linux**. En Windows, usa **WSL**. macOS todavía no es compatible: trae bash 3.2 y le faltan `flock`, `sha1sum` y el `stat` de GNU. Son arreglos pequeños que aún no están hechos. Ver [preguntas](faq.md).

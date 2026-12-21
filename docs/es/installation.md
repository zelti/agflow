# Instalación

[English](../en/installation.md) · **Español** · [Volver al README](../../README.es.md)

## Paso a paso

### 1. Bajas agflow una sola vez

```bash
git clone https://github.com/zelti/agflow.git ~/agflow
```

Esta carpeta es la **fuente**. No se trabaja dentro de ella: desde aquí se instala en los proyectos.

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

Las respuestas quedan en **`.agflow.conf`**. Desde ese momento ese archivo es del proyecto: el instalador no lo vuelve a tocar. Para cambiar una respuesta, lo editas a mano.

Las respuestas también pueden venir de variables de entorno (`REPO`, `BOARD`, `BOARD_PROJECT`, `ADAPTER`, `SITE_NAME`, `INTEGRATION_BRANCH`, `RELEASE_BRANCH`). Con `--yes` usa el valor por defecto para todo lo demás y no pregunta nada.

### 4. Qué escribe en el proyecto

```
proyecto/
├── .agflow.conf          ← tus respuestas (del proyecto)
├── .agflow/              ← copia de los scripts (no se edita a mano)
│   ├── flow, ticket.sh, worktree.sh, check.sh, lib.sh
│   ├── hooks/on-stop.sh, hooks/command-guard.sh
│   ├── adapter.sh             ← el adaptador de stack elegido
│   └── board.sh               ← el tablero elegido
├── .claude/settings.json      ← bloqueos + hook al terminar para Claude Code
├── .agents/hooks.json         ← lo mismo para Antigravity
├── .claude/skills/ y .agents/skills/   ← coordinate, plan, verify
├── AGENTS.md / CLAUDE.md      ← las reglas del flujo para los agentes
├── .gitignore                 ← agrega .worktrees/ y carpetas temporales
└── .dockerignore / .gitattributes   ← solo si el proyecto los tiene: dejan los archivos de agentes fuera de producción
```

Detalles importantes:

- **`AGENTS.md`:** el instalador solo escribe dentro de un bloque marcado `<!-- agflow:start -->` … `<!-- agflow:end -->`. Lo que escribiste fuera de las marcas se queda.
- **`CLAUDE.md`** pasa a ser la línea `@AGENTS.md` (Claude Code la importa) solo si no existe o si ya es esa línea.
- **Proyectos con Laravel Boost** (`boost.json`): no toca `AGENTS.md`/`CLAUDE.md`. Escribe `.ai/guidelines/agflow.md` y te avisa que corras `php artisan boost:update`, porque Boost es quien genera esos archivos.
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

Reescribe solo los archivos de agflow, y lleva una lista (`.agflow/MANIFEST`) para borrar los que una versión nueva ya no use. Si lo corres dos veces seguidas, la segunda no cambia nada.

**De 1.x a 2.0.** La versión 2.0 renombró el kit dentro de los proyectos: `.agents-flow/` → `.agflow/`, `.agents-flow.conf` → `.agflow.conf`, y el script `flow` → `crew` (`.agflow/crew ticket take 12`). `update.sh` migra el proyecto solo y en un orden seguro: primero mueve tu conf, tus archivos `extra-*.json` y el tablero local; después escribe los archivos nuevos; luego deja en `.agents-flow/` copias que reenvían `flow` y los dos hooks; y solo al final borra los archivos viejos. Esas copias existen para las sesiones y los worktrees abiertos antes de actualizar; se quedan toda la serie 2.0.x y se van en la 2.1. Los hooks además buscan los scripts 1.x cuando la carpeta principal todavía no tiene la 2.0, así que puedes actualizar con un ticket en `develop` antes de publicarlo en `main`.

### ¿Por qué copia los scripts en vez de llamarlos desde `~/agflow`?

- **El proyecto funciona solo:** cualquier agente, otra computadora o un clon nuevo tiene todo sin instalar nada aparte.
- **Versión fija:** cada proyecto usa la versión que instalaste. Una actualización de agflow no rompe todos tus proyectos de golpe; tú decides cuándo correr `update.sh` en cada uno.

## Qué necesita y por qué

### Siempre

| Herramienta | Para qué | Por qué esa |
|---|---|---|
| **bash 4+** | todos los scripts | está en cualquier Linux y los agentes lo ejecutan sin instalar nada |
| **git** | ramas y, sobre todo, **worktrees** | los worktrees dan varias copias de trabajo, cada una en su rama, con un mismo historial: la base de "un cuarto por ticket" |
| **python3** | leer y escribir JSON, rellenar plantillas, el guardia de comandos, el tablero local | bash es malo con JSON y separando bien una línea de comandos; python viene en casi todo Linux y no necesita librerías extra |
| **flock** | solo para el tablero `local` | si dos agentes toman el mismo ticket en el mismo segundo, hace que uno espere y gane solo uno |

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

### Los agentes

| Agente | Qué usa |
|---|---|
| **Claude Code** | `.claude/settings.json`: bloqueos y hook al terminar |
| **Antigravity** | `.agents/hooks.json`: hook al terminar y guardia de comandos (Antigravity no permite bloqueos en el repo, por eso se hace con un hook) |

### Sistema operativo

Hecho y probado en **Linux**. En Windows, usa **WSL**. macOS todavía no es compatible: trae bash 3.2 y le faltan `flock`, `sha1sum` y el `stat` de GNU. Son arreglos pequeños que aún no están hechos. Ver [preguntas](faq.md).

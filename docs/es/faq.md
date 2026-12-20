# Preguntas frecuentes

[English](../en/faq.md) · **Español** · [Volver al README](../../README.es.md)

## Nombres de sesión

**¿Para qué sirve el nombre de sesión?** Marca en el tablero qué conversación tiene un ticket (`agent:<nombre>`), para que nadie más lo tome y para que sepas quién hace qué.

**¿De dónde sale?** Un agente no puede leer el título de la pestaña de tu terminal ni el nombre que le pusiste con `/rename`. Por eso:

1. **Si le das un nombre**, se usa ese. Normalmente el de tu pestaña: "eres `logo-pdf`".
2. **Si no**, se arma solo: `<agente>-<4 caracteres del id de sesión>-t<ticket>`, por ejemplo `claude-fd71-t12`.
   - El agente sale del entorno: Claude Code define `CLAUDECODE=1` y `AI_AGENT`.
   - El id de sesión sale de `CLAUDE_CODE_SESSION_ID`, que se mantiene igual durante toda la conversación.
3. Después de `take`, el agente te dice su nombre para que renombres la pestaña igual.

**¿Por qué incluye el ticket?** Hay una sesión por ticket, así que `claude-fd71-t12` te dice de un vistazo qué pestaña trabaja en qué.

**¿Y Antigravity?** Funciona igual: Antigravity define `ANTIGRAVITY_AGENT=1` y `ANTIGRAVITY_CONVERSATION_ID` en cada comando que ejecuta (comprobado con `agy` 1.6.1), así que sus nombres son como `antigravity-8d12-t12`. Igual puedes cambiarlos con `AF_AGENT` y `AF_SESSION_ID`.

## Sistemas: Linux, macOS, Windows

| Sistema | Estado |
|---|---|
| Linux | ✅ hecho y probado ahí |
| Windows | ✅ a través de **WSL** |
| macOS | ❌ todavía no: trae bash 3.2 y le faltan `flock`, `sha1sum` y el `stat` de GNU. Son arreglos pequeños que aún no están hechos |

## ¿Por qué bash y python, y no solo python?

- **Bash** es el pegamento: casi cada paso **llama a otro programa** (`git worktree`, `gh issue`, `forge run`, `docker exec`, `pnpm`), y los agentes y hooks ya ejecutan comandos de terminal.
- **Python** cubre lo que bash hace mal: JSON (lo que reciben los hooks, el tablero local, la combinación de settings), separar bien una línea de comandos (el guardia tiene que entender `git -C x push origin main`, o un `"git reset --hard"` escrito dentro de un mensaje de commit) y rellenar plantillas.

**¿Reescribirlo todo en Python lo haría portable?** Solo en parte. Arreglaría macOS, pero Windows seguiría tropezando con otras cosas:

- los hooks ejecutan `bash "…"` (Claude Code en Windows usa Git Bash);
- las herramientas del stack (DevForge, Docker) no dependen del lenguaje;
- el comando muchas veces es `python` o `py` en vez de `python3`.

El plan: seguir en bash, hacer los arreglos de macOS cuando hagan falta, y usar WSL en Windows.

## ¿Funciona con otros agentes (Codex, Cursor…)?

En parte:

- `AGENTS.md` lo leen muchos agentes, así que recibirían las reglas, y los comandos `flow` funcionan para cualquiera.
- La **imposición automática** (hook al terminar, bloqueos) solo está conectada para Claude Code y Antigravity.
- Los nombres de sesión aceptan cualquier tipo de agente (`AF_AGENT=codex`).

## ¿Y si un agente ignora las reglas?

Por eso lo importante no son solo instrucciones:

- la revisión al terminar corre quiera o no el agente;
- los comandos peligrosos están bloqueados;
- los tickets no se pueden tomar dos veces.

Lo que queda como instrucción (trabajar dentro de su cuarto, escribir el plan) lo refuerza el hook, que encuentra el ticket por la carpeta del cuarto.

## ¿Funciona en sesiones en la nube?

No del todo. Una sesión en la nube necesita el stack instalado (PHP, Postgres…) y no carga igual los hooks y bloqueos del repositorio. Está en la lista de ideas.

## ¿Cuánto cuesta en tokens?

El costo agregado es pequeño:

- el bloque de reglas de `AGENTS.md`, que se lee una vez por sesión;
- las skills, que se cargan solo cuando se usan;
- el resumen del tablero, una llamada en vez de abrir ticket por ticket.

Lo que más ahorra es el hábito de **una sesión por ticket**, que se cierra al terminar: las conversaciones largas reenvían todo su contexto en cada mensaje.

## ¿Puedo cambiar las etiquetas, las ramas o el formato de sesión?

Sí, en `.agents-flow.conf`: `LABEL_AGENT_PREFIX`, `LABEL_BLOCKED`, `LABEL_READY`, `INTEGRATION_BRANCH`, `RELEASE_BRANCH`, `SESSION_REGEX`… Ver la [referencia](../reference.md#conf-keys) (en inglés).

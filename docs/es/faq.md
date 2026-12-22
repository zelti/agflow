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
| macOS | ❌ sin probar: la lógica del kit está en el binario agflow (TypeScript sobre Bun, que corre en macOS); lo que queda en bash son unos reenvíos cortos |

## ¿Por qué TypeScript, y por qué queda algo de bash?

Desde el kit 2.7 la lógica del kit (tickets, tableros, worktrees, el chequeo, los hooks, los adaptadores de stack y el instalador) es TypeScript en el mismo binario `agflow` que el panel: un solo programa tipado, probado con `bun test`, sin python3 ni jq. Lo que queda en bash es a propósito: las pocas líneas de cada proyecto (`.agflow/crew`) y de los hooks del kit que buscan el binario y le reenvían, porque los agentes y los hooks igual ejecutan comandos de terminal.

## ¿Funciona con otros agentes (Codex, Cursor…)?

En parte:

- `AGENTS.md` lo leen muchos agentes, así que recibirían las reglas, y los comandos `flow` funcionan para cualquiera.
- La **imposición automática** (hook al terminar, bloqueos) solo está conectada para Claude Code y Antigravity.
- Los nombres de sesión aceptan cualquier tipo de agente (`AF_AGENT=codex`).

## Antigravity dice que no ve el repositorio, el kit o internet

En modo auto (el que usan los ejecutores de agflow) Antigravity corre los comandos en un sandbox que solo ve la carpeta de trabajo y no tiene internet, Docker ni `~/.local/bin`. agflow suma el repositorio principal y el kit a la carpeta de trabajo (`--add-dir`), y las reglas del kit (2.9 en adelante) le indican al agente correr `.agflow/crew`, `gh`, `git fetch/pull/push` y las herramientas del stack (`forge`, `docker`) fuera del sandbox, cada uno por separado. El guardia de comandos aplica igual dentro y fuera. Si un ejecutor de un proyecto con un kit más viejo se detiene por esto, actualiza el kit del proyecto.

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

Sí, en `.agflow.json`: `labels`, `integrationBranch`, `releaseBranch`, `sessionRegex`… Ver la [referencia](../reference.md#conf-keys) (en inglés).

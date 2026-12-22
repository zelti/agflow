# Hooks

[English](../en/hooks.md) · **Español** · [Volver al README](../../README.es.md)

## Qué es un hook

Un hook es un script que **el programa del agente** (Claude Code o Antigravity) ejecuta solo, en un momento fijo. No depende de que la IA se acuerde de ejecutarlo ni de que esté de acuerdo: lo dispara el programa, no el modelo. Por eso agflow usa hooks para los controles que no conviene dejar a la buena voluntad del modelo.

agflow instala **dos hooks**. En Claude Code además agrega una **lista de permisos**, que hace el trabajo del segundo.

| Pieza | Cuándo corre | Agentes | Qué hace |
|---|---|---|---|
| `on-stop.sh`, el inspector | cuando el agente va a terminar su turno | Claude Code, Antigravity | ejecuta `crew check` del ticket y no deja terminar mientras falle |
| `command-guard.sh`, el guardia | antes de cada comando de terminal | Antigravity | bloquea comandos destructivos o prohibidos |
| `permissions` en `.claude/settings.json` | antes de cada herramienta | Claude Code | los mismos bloqueos que el guardia, incluidos en Claude Code; además te pregunta antes de tocar los archivos del propio flujo |

```mermaid
flowchart LR
    A[El agente quiere ejecutar un comando] --> G{Guardia / permisos}
    G -- permitido --> R[El comando corre]
    G -- denegado --> M[El agente recibe el motivo y cambia de plan]
    S[El agente quiere terminar su turno] --> H{Inspector: crew check}
    H -- pasa --> E[Termina]
    H -- falla --> K[Tiene que seguir trabajando]
```

## 1. El inspector (`on-stop.sh`)

Desde el kit 2.4, `on-stop.sh` le pasa el evento al binario agflow (`agflow hook stop <agente>`, `app/src/hooks/stop.ts`); sin el binario deja terminar al agente.

### Qué hace, paso a paso

1. **Averigua en qué ticket está el agente.** Primero por la carpeta actual: si es `.worktrees/t12`, el ticket es el 12. Si no, busca la última mención de `.worktrees/t<n>` en el historial de la conversación.
2. **¿No hay ticket?** Deja terminar y no hace nada más. Una conversación normal nunca se ve afectada.
3. **Encontró ticket:** ejecuta `crew check 12`, que:
   - mira solo los archivos que cambiaron respecto a `develop`, incluidos los nuevos;
   - corre, según el adaptador del stack, el formato (Pint, Prettier…), el build y los tests que corresponden a esos archivos;
   - guarda una huella de esos archivos: si nada cambió desde el último check que pasó, no repite el trabajo.
4. **El check pasa:** el agente termina su turno.
5. **El check falla:** el hook **no lo deja terminar**. Le entrega la salida del error y le dice "intento 1 de 3: arregla esto antes de terminar".

### El freno anti-bucle

Un test que no se puede arreglar, o una falla que no viene del cambio del agente, no debe dejarlo girando y gastando tokens. Por eso el inspector cuenta los intentos:

```mermaid
flowchart TD
    C[crew check falla] --> N{Intento}
    N -- 1 a 3 --> F[Sigue trabajando: arréglalo]
    N -- 4 --> R[Deja de arreglar: comenta en el ticket qué falla, avisa al usuario y termina]
    N -- 5 --> L[Lo deja terminar sí o sí]
    P[crew check pasa] --> Z[Contador a cero, termina]
```

El contador se guarda por cuarto, en la carpeta privada de git (`git rev-parse --git-path check-tries`): no se sube en ningún commit y cada ticket tiene el suyo.

### Diferencias entre los dos agentes

| | Claude Code | Antigravity |
|---|---|---|
| Dónde se configura | `.claude/settings.json` → `hooks.Stop` | `.agents/hooks.json` → `agflow-on-stop` |
| Cómo dice "sigue trabajando" | código de salida 2, mensaje por stderr | siempre sale con 0, JSON `{"decision":"continue","reason":"…"}` |
| Cómo dice "puedes terminar" | código de salida 0 | JSON `{"decision":"stop"}` |
| Ruta del script | `on-stop.sh` del kit instalado en la máquina (`~/.local/share/agflow/kit/current/hooks/`) | la misma |

La ruta es el kit instalado en la máquina, fuera de todos los repositorios: un agente abierto en `.worktrees/t12` carga la configuración y los hooks de ese cuarto, pero no tiene una copia del script que editar, así que no puede apagarse su propio inspector. El proyecto se deduce de la carpeta del agente. Si el kit no está instalado, el hook deja terminar al agente.

El tiempo máximo es de 15 minutos, porque una suite de tests puede ser lenta.

## 2. El guardia (`command-guard.sh`, solo Antigravity)

### Cuándo corre

Justo **antes** de que Antigravity ejecute un comando de terminal: el evento `PreToolUse`, para la herramienta `run_command`. Recibe el comando, responde `allow` o `deny` con un motivo, y Antigravity obedece. El agente lee el motivo y busca otro camino.

### Qué bloquea

| Bloqueado | Por qué |
|---|---|
| `cat .env` (`.env.example` sí se permite) | los secretos no deben terminar en la conversación |
| `git reset --hard`, `git clean` | borran trabajo sin commit, quizá el de otro agente |
| `git stash drop`, `git stash clear` | lo mismo, con el trabajo guardado en el stash |
| `git push --force`, `git push -f` | reescriben historia compartida |
| push directo a `main` o `develop` | todo cambio va por PR; los nombres de las ramas salen de `.agflow.conf` |

### Cómo lee un comando

Separa la línea como lo haría la terminal. Así detecta casos escondidos:

- `npm test && git push -f origin x`: también revisa la segunda parte;
- `git -C otra/carpeta reset --hard`: se salta las opciones de git que van antes del subcomando;
- `git push origin HEAD:refs/heads/main`: normaliza la rama de destino;
- `git commit -m "no hagas git reset --hard"`: el texto entre comillas es un mensaje, no un comando, así que se permite.

### Por qué solo en Antigravity

Claude Code ya trae esto de fábrica: la lista `permissions.deny` de `.claude/settings.json`. Antigravity no tiene una lista así por repositorio, y el hook llena ese hueco. Las dos listas bloquean lo mismo, y `tests/command-guard.sh` lo comprueba con 32 comandos.

### También vigila las ediciones a los archivos del flujo

El guardia tiene una segunda entrada en `.agents/hooks.json` para las herramientas con que Antigravity escribe archivos (`write_file`, `edit_file` y los nombres antiguos del IDE). Si el archivo es de agflow (`.agflow/`, `.agflow.conf`, `.agents/hooks.json`, `.claude/settings.json`, también las copias dentro de un cuarto), responde `force_ask`: Antigravity te pregunta antes de editarlo. Es la misma lista que Claude Code tiene en `ask`. Cualquier otro archivo pasa.

### Sesiones de solo lectura (agflow)

Cuando el servicio agflow abre una consulta de solo lectura ("Solo consultar") o una sesión de planificación, le pone `AGFLOW_READ_ONLY=1` al entorno del agente. El guardia entonces niega todas las herramientas que escriben archivos, y deja pasar un comando solo si todas sus partes solo leen: `ls`, `cat`, `grep`, `find` sin `-delete` ni `-exec`, `git status`, `git log`, `git diff` y similares. Las redirecciones (`>`) y la sustitución de comandos (`$(…)`) se niegan. Esto importa porque Antigravity en modo auto puede editar sin preguntar, así que agflow no puede depender de responder los pedidos de permiso. Fuera de agflow la variable no existe y nada cambia.

### Si el propio guardia falla, bloquea

Antigravity deja pasar el comando cuando un hook se cae, se demora más que su tiempo límite, termina con error o responde algo que no es JSON, y no hay ninguna opción para cambiarlo. Por eso el guardia lo resuelve él mismo: si no puede leer el comando, tiene un error interno, o falta el programa `agflow` o es muy antiguo (desde 2.2 las reglas del guardia viven en él), responde **deny**, con un mensaje que le pide al agente que te avise. Un guardia roto frena los comandos del agente hasta que lo arregles, en vez de dejar pasar todo sin avisar. (Un comando vacío se permite: no hay nada que ejecutar.)

## 3. Los permisos de Claude Code

No son un hook, pero hacen el mismo trabajo. `.claude/settings.json` tiene dos listas:

- **`deny`**: los mismos bloqueos que el guardia. Claude ni siquiera puede intentar esos comandos.
- **`ask`**: Claude te pide confirmación antes de:
  - editar los archivos del propio flujo (`.agflow/`, `.agflow.conf`, `.claude/settings.json`, `.agents/hooks.json`, también dentro de los cuartos), para que un agente no pueda apagar su propio inspector sin que te enteres;
  - ejecutar `git restore` o `git checkout --`, que descartan cambios.

## Conviene saber

- **Es una red de seguridad, no un muro.** El guardia protege contra errores del agente, no contra alguien malicioso: un agente decidido podría escribir un script que haga el `reset --hard` por dentro. Y si el guardia se demora más de sus 10 segundos, Antigravity deja pasar el comando; eso no se puede evitar desde el script.
- **El inspector solo conoce los tests que conoce el adaptador.** Si un ticket no tiene tests, el check pasa igual. Comprobar que la funcionalidad realmente funcione es trabajo de la skill `verify`.
- **Los scripts se ejecutan desde el kit instalado en la máquina**, fuera de todos los repositorios, así que no hay copia que editar en un cuarto. Si falta el kit, el guardia bloquea todos los comandos en vez de dejarlos pasar. Lo que un agente en un cuarto *sí* podría hacer es editar el `.agents/hooks.json` o el `.claude/settings.json` del cuarto para quitar el hook. Los dos agentes te piden confirmación antes: Claude Code con sus permisos `ask` y Antigravity con el guardia (más abajo). Un comando de terminal como `sed -i` sobre esos archivos no se detecta; el guardia es una red de seguridad, no un muro.
- **Tus propios hooks y permisos se conservan.** Ponlos en `.agflow/extra-claude-settings.json` y `.agflow/extra-agents-hooks.json`. `update.sh` los combina con los de agflow en vez de sobrescribirlos. Si el proyecto ya tenía un `.claude/settings.json` o un `.agents/hooks.json` antes de instalar, se mueven solos a esos archivos.

## Probarlos a mano

```bash
# El guardia: pásale un comando como lo haría Antigravity
echo '{"toolCall":{"args":{"CommandLine":"git push -f origin x"}}}' | bash ~/.local/share/agflow/kit/current/hooks/command-guard.sh
# → {"decision": "deny", "reason": "..."}

# El inspector: lo que correría para el ticket 12
.agflow/crew check 12
```

Los detalles técnicos (comandos exactos, entradas, la búsqueda en el historial) están en la [referencia](../reference.md#hooks), en inglés.

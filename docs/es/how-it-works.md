# Cómo funciona

[English](../en/how-it-works.md) · **Español** · [Volver al README](../../README.es.md)

## El problema

Tienes **varios asistentes de IA programando en el mismo proyecto a la vez**: por ejemplo, dos ventanas de Claude Code y una de Antigravity. Sin reglas:

- dos agentes editan el mismo archivo y se borran el trabajo;
- uno cambia de rama y el otro queda en la rama equivocada;
- uno borra datos de la base que el otro usaba para probar;
- uno sube a producción sin que lo pidas;
- uno dice "listo" y deja los tests rotos.

**agflow es un conjunto de reglas y scripts que se instala en un proyecto para que nada de eso pase.** Imagina una obra con un tablero de tareas, un cuarto para cada obrero, un inspector en la puerta y un jefe de obra.

## Las piezas

### 1. El tablero de tareas (tickets)

Hay una lista de tareas: "arreglar el botón", "agregar el PDF"… Cada agente **toma** una y queda marcada con su nombre (`agent:claude-fd71-t12`). Si otro intenta tomar la misma, se le rechaza. Aunque dos la tomen en el mismo segundo, gana solo uno.

El tablero puede vivir en:

- **GitHub Projects**, las columnas Todo / In Progress / Done;
- **GitHub Issues**, solo con etiquetas;
- **un archivo local**, si trabajas solo o sin internet.

```mermaid
stateDiagram-v2
    [*] --> Todo: ticket new
    Todo --> EnCurso: ticket take
    EnCurso --> Todo: ticket release
    EnCurso --> Bloqueado: ticket block (pregunta para ti)
    Bloqueado --> EnCurso: ticket unblock
    EnCurso --> EnDevelop: PR juntado en develop + ticket done
    EnDevelop --> Hecho: dijiste "publica" + merge a main
    Hecho --> [*]
```

### 2. Un cuarto por tarea (worktree)

Tomar el ticket #12 crea una **copia aparte del proyecto** en `.worktrees/t12`, con:

- su propia rama de git;
- su propia base de datos (copia de la tuya) y su propia base de pruebas vacía;
- su propio sitio local, por ejemplo `miapp-t12.phpforge.dev`, o su propio puerto si es Node.

Cada agente trabaja en su cuarto y no toca el de los demás. En la carpeta principal del proyecto **no se trabaja ningún ticket**: queda en `develop`, al día con todo lo que ya se integró (es lo que muestra tu sitio local de desarrollo).

```mermaid
flowchart TB
    subgraph main["proyecto/ (carpeta principal, en develop, sin tickets)"]
        direction TB
        cfg[".agflow/ · AGENTS.md · .claude/ · .agents/"]
        subgraph wt[".worktrees/ (ignorada por git)"]
            t12["t12 · rama feat/12-…<br/>base miapp_t12 · sitio miapp-t12"]
            t13["t13 · rama fix/13-…<br/>base miapp_t13 · sitio miapp-t13"]
        end
    end
```

Por debajo es **git worktree**: varias copias de trabajo, cada una en su rama, que comparten el mismo historial.

### 3. Un plan antes de programar

Apenas toma el ticket, el agente escribe **su plan en el ticket**: enfoque, archivos, riesgos y cómo lo va a verificar. Si el ticket es **delicado** (dinero, numeración, seguridad, borrado de datos), se detiene ahí y espera tu aprobación. Ver [roles](roles.md).

### 4. El inspector en la puerta (revisión + hook al terminar)

Cuando un agente quiere decir "terminé", corre sola una **revisión** de lo que cambió ese ticket: tests, formato del código, compilación y sintaxis de los scripts.

```mermaid
sequenceDiagram
    participant A as Agente
    participant H as Hook al terminar
    participant C as crew check 12
    A->>H: quiere terminar
    H->>C: revisa el ticket 12
    alt algo falla (intentos 1 a 3)
        C-->>H: qué falló + últimas líneas del registro
        H-->>A: sigue trabajando, corrige esto
    else 4.ª falla
        H-->>A: deja de corregir, comenta en el ticket, avisa al usuario
    else todo pasa
        C-->>H: OK
        H-->>A: puedes terminar
    end
```

El tope de 3 intentos existe para que un agente no quede atrapado en un ciclo infinito.

### 5. Los guardias (bloqueos)

Los comandos peligrosos están **prohibidos**: leer contraseñas (`.env`), tirar trabajo (`git reset --hard`, `git clean`, `git stash drop`), forzar un push y subir directo a `main` o `develop`.

- En Claude Code se bloquean con los permisos de `.claude/settings.json`.
- En Antigravity, que no admite permisos dentro del repo, un hook revisa cada comando antes de que corra.

Los dos hooks, paso a paso: [hooks](hooks.md).

### 6. Nada sale sin tu sí

- Cada tarea terminada se junta en la rama de integración (`develop`). Eso **no publica nada**.
- Cuando **tú** dices "publica", un agente junta todo lo pendiente en **un solo** PR de `develop` a `main` (producción), espera el CI y hace el merge.

Menos despliegues, ninguna sesión preguntando "¿despliego?", y nada llega a producción por accidente.

### 7. Las instrucciones para los agentes

El instalador escribe en `AGENTS.md` y `CLAUDE.md` (los archivos que los agentes leen al empezar) cómo funciona todo: qué comandos usar y en qué orden. Las skills (`coordinate`, `plan`, `verify`) llevan las instrucciones largas y se cargan solo cuando hacen falta.

## Tres capas, más un tablero

| Capa | Dueño | Qué contiene |
|---|---|---|
| 1. Flujo | agflow | tickets, cuartos, plan, revisión, guardias, publicación |
| 2. Adaptador de stack | agflow, uno por stack | cómo instalar, probar, formatear, compilar y servir un cuarto |
| 3. Proyecto | cada proyecto | qué es, reglas de negocio, idioma de commits e interfaz |

Más el **adaptador de tablero**, que se elige por proyecto y no depende del stack. Los tableros son parte del binario agflow (ver [boards.md](../boards.md)); al cargar un adaptador de stack, `lib.sh` valida que estén definidas todas las funciones obligatorias de su contrato (`AF_ADAPTER_API`, ver [adapters.md](../adapters.md)) y falla al instante si falta alguna. Cuando mejoras el flujo corres `update.sh` en cada proyecto y solo cambian las partes del flujo.

## Por qué un repositorio aparte

Todo esto nació dentro de un proyecto, amarrado a sus nombres, sus IDs y su stack. agflow lo saca afuera para que cualquier proyecto lo instale con un comando, mantenga sus propias reglas y se actualice cuando tú decidas.

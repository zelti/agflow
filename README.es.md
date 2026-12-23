# agflow

[English](README.md) · **Español**

**Permite que varios agentes de IA programen en el mismo proyecto a la vez sin pisarse, y sin publicar nada que tú no hayas pedido.**

agflow tiene dos partes:

- **El kit del proyecto:** un conjunto pequeño de scripts, hooks y reglas. Los scripts se instalan una vez por máquina; cada proyecto recibe las reglas, las entradas de los hooks y un `.agflow/crew` pequeño. Funciona con Claude Code y Antigravity, con una o varias sesiones de cada uno. Este README habla sobre todo de él.
- **El panel** (en construcción, en `app/`): un servicio local y el comando `agflow`, que lanzan los agentes por ti, muestran lo que hacen y te dejan responder sus pedidos de permiso desde la terminal o, más adelante, desde el celular. Usa el kit; el kit funciona sin él.

(El kit se llamaba agents-flow. Desde la 2.0 sus archivos en un proyecto son `.agflow/` y `.agflow.conf`, y los agentes lo usan como `.agflow/crew`; `update.sh` migra un proyecto 1.x. Desde la 2.8 la configuración es `.agflow.json`.)

## El problema

Abre dos o tres sesiones de agentes en el mismo repositorio y, tarde o temprano:

- dos agentes editan el mismo archivo y uno borra el trabajo del otro;
- uno cambia de rama y el otro sigue trabajando en la rama equivocada;
- uno borra los datos de prueba que el otro estaba usando;
- uno dice "listo" con los tests en rojo;
- uno sube cambios a producción sin preguntar.

Escribir "por favor no hagas eso" en las instrucciones no alcanza. agflow pone las reglas **en el entorno**: un tablero de tareas, un espacio de trabajo separado por ticket, una revisión que corre cada vez que un agente intenta terminar y comandos que directamente están bloqueados.

## Cómo funciona, en un dibujo

Piensa en una obra: un **tablero de tareas**, **un cuarto por obrero**, un **inspector en la puerta** y un **jefe de obra** que organiza pero no pone ladrillos.

```mermaid
flowchart LR
    U([Tú]) -->|"coordina"| C[Sesión coordinadora]
    C -->|escribe tickets| B[(Tablero de tickets)]
    B -->|toma #12| S1["Sesión claude-fd71-t12"]
    B -->|toma #13| S2["Sesión antigravity-9c2e-t13"]
    S1 --> W1[".worktrees/t12<br/>rama · base de datos · sitio propios"]
    S2 --> W2[".worktrees/t13<br/>rama · base de datos · sitio propios"]
    W1 -->|PR| D[develop]
    W2 -->|PR| D
    D -->|"solo cuando dices 'publica'"| M[main = producción]
```

1. **Tablero de tickets.** Cada tarea es un ticket. Un agente *toma* uno y queda marcado con el nombre de su sesión; nadie más puede tomarlo.
2. **Un cuarto por ticket.** Tomar el ticket #12 crea `.worktrees/t12`: una copia aparte del proyecto en su propia rama, con su propia base de datos y su propio sitio local. En la carpeta principal, que queda en `develop`, no se trabaja ningún ticket.
3. **Primero un plan.** Antes de programar, el agente escribe su plan en el ticket. Los tickets delicados esperan tu aprobación.
4. **El inspector.** Cada vez que el agente intenta terminar, corren los tests, el formateador y la compilación sobre lo que cambió. Si algo falla, tiene que seguir corrigiendo (hasta 3 intentos; después avisa en el ticket).
5. **Guardias.** Leer `.env`, `git reset --hard`, forzar un push o subir directo a `main`/`develop` está bloqueado.
6. **Tú decides qué sale.** Los tickets terminados se juntan en `develop`, que no publica nada. Cuando dices "publica", una sesión abre un solo PR de `develop` a `main` con todo lo pendiente.

## La vida de un ticket

```mermaid
flowchart TD
    A["ticket available"] --> B["ticket take 12 feat/12-logo-pdf<br/>→ crea .worktrees/t12"]
    B --> P["Plan escrito en el ticket"]
    P --> S{¿Delicado?}
    S -->|sí| AP["Bloqueado hasta que apruebes el plan"] --> K
    S -->|no| K["Programar y probar dentro de .worktrees/t12"]
    K --> F["El agente intenta terminar"]
    F --> H{"Revisión: tests, formato, compilación"}
    H -->|falla| K
    H -->|pasa| PR["PR contra develop → CI en verde → merge"]
    PR --> DN["ticket done 12 → 'in-develop'"]
    DN --> FI["ticket finish 12 → se borra el cuarto"]
```

Y las ramas:

```mermaid
gitGraph
    commit id: "producción"
    branch develop
    branch feat-12
    commit id: "ticket #12"
    checkout develop
    merge feat-12
    branch fix-13
    commit id: "ticket #13"
    checkout develop
    merge fix-13
    checkout main
    merge develop id: "dijiste: publica"
```

## Empezar rápido

Requisitos: Linux (o WSL), bash 4+, git, bun y pnpm (el kit corre en el binario `agflow`); `gh` para los tableros de GitHub; las herramientas de tu stack (por ejemplo PHP DevForge para Laravel, node para JavaScript).

```bash
curl -fsSL https://raw.githubusercontent.com/zelti/agflow/main/bootstrap.sh | bash   # clona, compila, enlaza agflow e instala el kit
# o a mano:
git clone https://github.com/zelti/agflow.git ~/agflow
(cd ~/agflow/app && pnpm install && pnpm build) && ln -sf ~/agflow/app/dist/agflow ~/.local/bin/agflow
~/agflow/install.sh --dry-run ~/ruta/al/proyecto   # muestra qué escribiría
~/agflow/install.sh ~/ruta/al/proyecto             # hace 5 o 6 preguntas e instala
```

Haz commit de los archivos nuevos en `develop`, abre una sesión de agente en el proyecto y dile: *"toma un ticket disponible"*. Para actualizar después: `~/agflow/update.sh ~/ruta/al/proyecto`; un arreglo de los scripts solo necesita `~/agflow/install-kit.sh`, para todos los proyectos a la vez.

## Piezas intercambiables

| Capa | Qué decide | Opciones hoy |
|---|---|---|
| **Flujo** | tickets, cuartos, plan, revisión, guardias, publicación | igual en todos los proyectos |
| **Adaptador de stack** | cómo instalar, probar, compilar y servir un cuarto | `laravel-phpdevforge`, `node`, `go-phpdevforge` |
| **Tablero** | dónde viven los tickets | `github-projects`, `github-issues`, `local` (un archivo en tu máquina) |
| **Tu proyecto** | qué es, reglas de negocio, idioma | tu propio texto en `AGENTS.md` |

## Documentación

| Guía | Español | English |
|---|---|---|
| Cómo funciona: las piezas y por qué | [cómo funciona](docs/es/how-it-works.md) | [how it works](docs/en/how-it-works.md) |
| Instalación y requisitos | [instalación](docs/es/installation.md) | [installation](docs/en/installation.md) |
| Cada comando, con ejemplos | [comandos](docs/es/commands.md) | [commands](docs/en/commands.md) |
| Roles: coordinador, planificación, skills | [roles](docs/es/roles.md) | [roles](docs/en/roles.md) |
| Hooks: el inspector y el guardia | [hooks](docs/es/hooks.md) | [hooks](docs/en/hooks.md) |
| Preguntas: nombres de sesión, sistemas, por qué bash | [preguntas](docs/es/faq.md) | [faq](docs/en/faq.md) |

Para quien mantiene o extiende el proyecto (en inglés): [referencia](docs/reference.md) (claves de configuración, dueño de cada archivo, hooks), [escribir un adaptador de stack](docs/adapters.md), [escribir un tablero](docs/boards.md), [notas de diseño](docs/design.md).

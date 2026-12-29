# Roles: coordinador, planificación y skills

[English](../en/roles.md) · **Español** · [Volver al README](../../README.es.md)

Cada sesión de agente cumple un rol, y las skills le dicen cómo. Una **skill** es una carpeta con un archivo `SKILL.md`. El agente siempre ve su nombre y su descripción de una línea, y carga las instrucciones completas solo cuando la tarea coincide o tú la pides por nombre. Así las instrucciones largas no viajan en cada mensaje, y se ahorran tokens.

agflow instala tres skills, iguales para Claude Code (`.claude/skills/`) y Antigravity (`.agents/skills/`):

| Skill | Rol | Cuándo |
|---|---|---|
| `coordinate` | jefe de obra: organiza, no programa | dices "coordina", "reparte este trabajo", "¿cómo va el tablero?", "prepara un despliegue" |
| `plan` | la sesión que programa, antes de programar | apenas toma un ticket |
| `verify` | la sesión que programa, antes del PR | el ticket toca pantallas, componentes o estilos |

Tu proyecto puede tener otras skills. Por ejemplo, Laravel Boost instala `laravel-best-practices` o `tailwindcss-development`. Esas les enseñan a los agentes **a programar bien en un stack**; las de agflow les enseñan **a trabajar en equipo**. Conviven sin problema.

## Quién planifica qué

```mermaid
flowchart LR
    U([Tú]) -->|pedido| C["Coordinador<br/>(coordinate)"]
    C -->|"QUÉ: Qué / Dónde / Terminado cuando /<br/>Depende de / Delicado"| T[(Ticket)]
    T --> S["Sesión que programa<br/>(plan)"]
    S -->|"CÓMO: enfoque, archivos,<br/>riesgos, verificación"| T
    T -->|¿delicado?| U
    S -->|programa + verify| PR[PR]
```

- **El coordinador define el *qué*.** No lee el código a fondo, a propósito, para quedar liviano.
- **La sesión que programa decide el *cómo*.** Escribe el plan en el ticket antes de tocar código.
- **Tú apruebas** solo cuando el ticket es delicado.

## El coordinador (`coordinate`)

Una sesión que **organiza en vez de programar**. Se usa a pedido: abres una sesión y le dices "coordina".

**1. Revisa el estado** con un solo comando, `ticket board`, y te avisa de las señales de problema:

- un ticket en curso hace más de un día y sin PR;
- un ticket bloqueado (te repite la pregunta pendiente);
- dos tickets en curso que tocan los mismos archivos;
- un PR con el CI en rojo.

**2. Convierte tus pedidos en tickets.** "Quiero duplicar presupuestos y el logo nuevo en el PDF" se vuelve dos tickets: cada uno es un resultado que puedes comprobar y publicar por separado, y que una sesión puede terminar sola en un PR. Dos tickets que tocan los mismos archivos quedan separados y se hacen en orden. Si el pedido tiene varias partes, te muestra cómo lo separaría antes de crear nada. Cada ticket tiene:

- **Qué:** el resultado que vas a ver;
- **Dónde:** archivos o pantallas probables, con una búsqueda rápida;
- **Terminado cuando:** criterios que se puedan comprobar;
- **Depende de #n**, si corresponde;
- **Delicado**, si toca lógica sensible: entonces la sesión que programa necesita tu aprobación de su plan, y una revisión cruzada antes del merge.

Revisa que no exista un ticket parecido y lo crea con `ticket new`. En el panel, su sesión muestra después los tickets que creó: **Planificar** cierra la sesión y abre ese ticket con el selector de modelo, y **Terminar sesión** solo la cierra.

**3. Publica, solo si se lo pides:** `ticket pending` → te confirma qué sale → `ticket publish` → espera el CI → merge → `ticket published`.

**No** programa tickets, no revisa PRs a fondo y no publica por su cuenta. Responde con un resumen corto: en curso, bloqueados, listo para publicar, tickets creados.

**Por qué es una skill y no un script:** dividir bien un pedido, notar que dos tareas chocan o redactar buenos criterios de terminado requiere criterio. Los comandos son las herramientas; la skill le explica al agente cómo usarlas bien.

| Cómo usarlo | Cómo | Costo | Recomendado |
|---|---|---|---|
| **A pedido** | abres una sesión y le dices "coordina" | bajo | ✅ sí |
| **Periódico mientras trabajas** | en Claude Code, `/loop 30m coordina` | medio | a veces |
| **Automático con temporizador** | `claude -p` lanzado por cron | alto | ❌ riesgoso, y nunca debe desplegar |

**Desde el panel de agflow:** en la página de un proyecto eliges **Coordinar** y le cuentas lo que necesitas. Va paso a paso y te pregunta antes de cada uno:

1. Crea el ticket y te pregunta si lo planifica.
2. Lanza una sesión de planificación (`agflow plan`) y, cuando el plan queda guardado en el ticket, te lo resume y te pregunta quién lo ejecuta: su propio modelo u otro.
3. Lanza una ejecución con ese modelo (`agflow run … --agent … --model …`), que trabaja el ticket en su propio worktree y abre un PR.
4. Cuando la ejecución termina su turno, agflow le avisa al coordinador y él te cuenta qué pasó. En la conversación queda una nota con el enlace a cada sesión que lanzó.

### Quién planifica y quién ejecuta: la sugerencia

El planificador termina su plan con un bloque de estimación (tamaño S/M/L/XL, riesgo, áreas, archivos, delicado). agflow lo lee y sugiere agente y modelo para cada rol, según el nivel del ticket y la cuota que queda en las tres bolsas (Gemini en Antigravity, Claude en Antigravity y Claude Code):

- el nivel sale del tamaño; el riesgo alto, las áreas delicadas (base de datos, login, pagos, seguridad, infraestructura), más de 8 archivos o un ticket delicado lo suben, nunca lo bajan;
- cada bolsa vale lo menor entre su ventana de 5 horas y la semanal: sobre 30% se usa, entre 15% y 30% se evita, bajo 15% queda en reserva (solo a mano);
- Claude Code (una bolsa Pro chica) se cuida en los tickets grandes mientras Claude en Antigravity tenga cuota;
- un ticket que ya tiene plan se construye un nivel más abajo (el plan hizo lo difícil), salvo los de riesgo alto o delicados; tocar la base de datos no lo impide (el planificador marca como riesgo alto una migración peligrosa);
- el planificador trabaja un nivel más arriba, con techo en "alto".

En la página del proyecto, al tocar **Planificar** o **Ejecutar** en un ticket se abre una confirmación con quién lo haría (la sugerencia), su propio selector de modelo y la cuota; nada arranca hasta que confirmas. Si no eliges modelo ahí, se usa la sugerencia; un modelo elegido ahí, o una elección a mano en el ticket (`plan: agy:claude/claude-opus-5-5-medium` o `work: claude-code/sonnet:high` dentro del bloque), manda. Desde la terminal: `agflow suggest <proyecto> <n>`; el coordinador también lo usa y te ofrece primero su sugerencia.

### Si se acaba la cuota, y el freno de seguridad

agflow pausa una ejecución (corta el turno del agente y te avisa en el panel y el celular) cuando se acaba su bolsa, o cuando en una sola corrida hace más de 300 llamadas a herramientas o gasta más del 25% de su bolsa (`"brake": {"toolCalls": 300, "quotaShare": 0.25}` en config.json). Nunca cambia de agente por su cuenta. O esperas y mandas un mensaje (por ejemplo «sigue») cuando vuelva la cuota, o tocas **Pasar el ticket**: la sesión se cierra y otro agente sigue en el mismo worktree, con un resumen (plan, `git status`, `git diff --stat`, el último mensaje) y el mismo nombre de dueño en el tablero. Desde la terminal: `agflow handoff <sesión> --agent <a> --model <id>`.

**Revisión de la otra empresa.** Cuando un ejecutor que agflow inició abre su PR, agflow lo hace revisar antes del merge por un modelo de la otra empresa (Claude revisa lo que hizo Gemini, y al revés; el balanceador elige el modelo según la cuota). El revisor solo lee; agflow deja su revisión en el PR y, si pide cambios, el ejecutor los hace y el PR se revisa de nuevo, hasta 2 rondas; después te avisa. Con la revisión encendida, el ejecutor abre el PR y espera en vez de mergear; cuando el revisor aprueba, mergea en la rama de integración y termina el ticket. Si las rondas se acaban y aún hay cambios pedidos, no se mergea nada y decides tú.

**Tu propia revisión antes del merge.** Para diseño o comportamiento que solo tú puedes juzgar, marca **Quiero revisarlo yo antes del merge** en la confirmación de Ejecutar (viene marcada cuando el plan del ticket toca pantallas; en **Ajustes → Revisión de PRs** eliges siempre, si toca pantallas o nunca; `"review": {"user": "ui"}` en config.json). Después de la revisión del modelo te llega un aviso y una tarjeta en la sesión del ejecutor con el sitio propio del ticket (cada ticket corre en su copia, así que develop no se toca) y su PR: **Aprobar y mergear** deja que el ejecutor mergee y termine; **Pedir cambios** le manda lo que escribas, el ejecutor los hace y la tarjeta vuelve. En **Ajustes → Revisión de PRs** apagas la revisión automática (entonces solo el botón **Revisar PR** de la sesión del ejecutor la pide), eliges quién revisa (cualquier modelo, de cualquier empresa) y las rondas; en config.json: `"review": {"auto": true, "rounds": 2, "agent": "agy", "model": "claude-opus-5-5-medium"}`.

**Cuando un ejecutor se traba.** Un ejecutor que agflow inició y que termina su turno sin terminar el ticket (sin PR, sin estar mergeado en la rama de integración y sin una pregunta para ti) recibe ayuda solo: agflow inicia un planificador de nivel alto, de la otra empresa si su cuota lo permite (Claude revisa lo que hizo Gemini, y al revés), con el estado del ejecutor; el plan revisado queda en el ticket y el ejecutor sigue con él. Como máximo dos veces por ejecutor (`"escalations": 2` en config.json; `0` lo apaga), y después el coordinador te avisa. Un turno que inicias tú, escribiéndole al ejecutor, nunca se escala.

**Permisos que un ejecutor no tiene que pedir.** Antigravity pregunta antes de los comandos de los que no está seguro. Para el ejecutor de un ticket, agflow dice que sí solo a los comandos de `"allow": {"worker": [...]}` en config.json (`~/.config/agflow/config.json`), una regla por línea, palabra por palabra: `{crew}` es el `.agflow/crew` del proyecto, `{n}` el ticket del propio ejecutor, `{num}` cualquier número, y un `*` al final, cualquier palabra más. Si no está, valen estas: `wt test/setup/smoke/url` `check`, `pr open`, `pr checks`, `ticket done` y `ticket finish` de su ticket, `ticket show`, y `wt run` con `go version`, `go build`, `go vet`, `go test` o `gofmt`. Si está, tu lista las reemplaza: agrega una línea (por ejemplo `"{crew} wt run {n} go mod tidy"`) o quita una. agflow la lee en cada pedido, así que un cambio vale al tiro. Los comandos unidos con `;`, `&&` o `|`, los de más de una línea, el texto que la terminal cambiaría (`$`, `` ` ``) y las opciones que corren otro programa (`-exec`, `-toolexec`) siempre preguntan, diga lo que diga la lista.

El coordinador nunca escribe el código él mismo: ejecutar siempre pasa por una sesión de ejecución y un PR. En el panel también están **Solo consultar** (preguntas, solo lectura) y **Puede hacer cambios** (una conversación normal en la carpeta principal, para cosas rápidas como un despliegue). En una carpeta trabaja solo una sesión que puede cambiar archivos a la vez; las consultas y los planes conviven con ella.

## La planificación (`plan`)

Apenas hace `ticket take`, antes de editar nada:

1. **Lee y explora lo justo:** el ticket, y solo los archivos que menciona. Si depende de un ticket que no está juntado, se detiene y te avisa.
2. **Escribe el plan en el ticket:**

   ```
   **Plan**
   - Enfoque: …
   - Diseño: qué reutiliza, cada pieza nueva y qué necesidad cubre, la opción más simple descartada
   - Archivos: …
   - Riesgos: …
   - Verificación: tests, pantallas a revisar, el caso que debe fallar
   ```

3. **¿Ticket delicado?** Lo es si el ticket lo dice o si el plan toca dinero, numeración, seguridad o borrado de datos (ante la duda, es delicado). Entonces:
   - `ticket block 12 "Plan listo, esperando aprobación del usuario"`;
   - te muestra el plan y espera, sin tocar código;
   - cuando apruebas: `ticket unblock 12`, un comentario "Plan aprobado por el usuario", y empieza.

   Si no es delicado, comenta el plan y empieza de inmediato.
4. **Si el plan cambia** en el camino, comenta el cambio. En un ticket delicado, un cambio de enfoque necesita aprobación de nuevo.

**Diseño simple.** El plan parte de la solución más simple que cumple el ticket, con el estilo del proyecto. Un patrón, una capa o una dependencia entra solo por una necesidad que el ticket tiene hoy, y el plan la nombra. El ejecutor lo sigue, y el revisor pide cambios cuando hay algo que el ticket no necesita. Las reglas propias de tu proyecto (`AGENTS.md`) mandan sobre esto.

Por qué se escribe en el ticket: puedes corregirlo antes de que empiece, y cualquier sesión que retome el ticket sabe qué se decidió. La coordinación vive en tickets y PRs, no en chats.

## Revisión en el navegador (`verify`)

Se instala cuando el stack tiene sitio local (Laravel y Node lo tienen). Antes de abrir el PR de un ticket que toca la interfaz:

1. **Celular, 412 px:** cada pantalla que cambió; sin desplazamiento horizontal; botones de al menos 44 px.
2. **Escritorio, 1280 px:** lo mismo.
3. **Consola:** cero errores.
4. **Un caso que debe fallar:** formulario inválido, lista vacía, búsqueda sin resultados. Un mensaje claro, no una pantalla rota.
5. **El flujo principal completo**, no solo abrir la página.

La evidencia va en el PR como texto: pantallas, anchos, consola, el caso que falla. No se suben imágenes al repo.

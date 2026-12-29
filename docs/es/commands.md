# Comandos

[English](../en/commands.md) · **Español** · [Volver al README](../../README.es.md)

Todos los comandos se escriben desde la carpeta del proyecto (o desde dentro de un cuarto) y empiezan con `.agflow/crew`. Hay tres grupos:

- **`ticket`**: el tablero de tareas;
- **`wt`**: los cuartos (worktrees);
- **`check`**: el inspector.

Los ejemplos usan el ticket **#12**.

## Nombres de sesión

Algunos comandos necesitan saber **quién eres**, para marcar el ticket como tuyo en el tablero. Hay dos formas:

- **Le das un nombre**, normalmente el de la pestaña de tu terminal: `ticket take 12 logo-pdf feat/12-logo-pdf`. Mayúsculas y espacios se normalizan (`Logo PDF` → `logo-pdf`).
- **No le das nombre**, y se arma solo con el tipo de agente, parte del id de la sesión y el ticket: `claude-fd71-t12`. Después de `take` el agente te dice el nombre, para que renombres tu pestaña igual.

`ticket whoami 12` muestra el nombre automático. Más detalles en [preguntas](faq.md#nombres-de-sesión).

## 1. `crew ticket`: el tablero

### Para mirar (no cambian nada)

| Comando | Qué hace | Ejemplo de salida |
|---|---|---|
| `ticket available` | tareas libres: sin dueño, no bloqueadas, no terminadas | `#12  Arreglar botón` |
| `ticket mine <sesión>` | tareas que tiene esa sesión | `#12  Arreglar botón` |
| `ticket show 12` | el ticket completo: título, estado, dueño, descripción y comentarios. Sirve sobre todo con el tablero `local`, que no tiene página web | |
| `ticket pending` | lo que ya está en `develop` pero **no publicado** | `#12  Arreglar botón` |
| `ticket board` | todo en una sola llamada: disponibles, en curso (con dueño y fecha), bloqueados, en develop y PRs abiertos con su CI | |
| `ticket whoami [12]` | el nombre automático de la sesión | `claude-fd71-t12` |

`board` existe para que el coordinador vea el panorama completo sin abrir ticket por ticket, y así gasta menos tokens.

### Para trabajar en una tarea

**`ticket take 12 [sesión] feat/12-arreglar-boton`** toma la tarea. Es el comando más importante:

1. resuelve el nombre de la sesión (el tuyo o el automático);
2. revisa que nadie más tenga el ticket; si lo tiene otro, se detiene con un error;
3. pone la etiqueta `agent:<sesión>`, espera 2 segundos y **vuelve a revisar**. Si otra sesión lo tomó en el mismo segundo, la que llegó después se retira. El tablero local usa `flock` en vez de esto;
4. mueve el ticket a **In Progress** y comenta qué rama se usará;
5. **crea el cuarto** `.worktrees/t12` (es `wt create`, ver abajo).

**`ticket release 12 [sesión]`** lo devuelve a **Todo** y quita tu etiqueta. Solo funciona si el ticket es tuyo: nadie puede soltar el de otro. No borra el cuarto; para eso está `finish`.

**`ticket done 12 [sesión]`** se usa **después** de juntar el PR en `develop`. Pone la etiqueta `in-develop` y un comentario. El ticket sigue abierto hasta que se publique en `main`.

**`ticket finish 12`** borra el cuarto, su sitio, sus bases de datos y la rama local (la rama en GitHub se mantiene). **Se niega si hay cambios sin commitear, o commits que no están en GitHub ni fusionados**, para no perder trabajo.

### Para comunicarse

| Comando | Qué hace |
|---|---|
| `ticket comment 12 "texto"` | comenta en el ticket. Así se escribe el plan |
| `ticket block 12 "¿Precios con o sin IVA?"` | escribe la pregunta en el ticket y le pone la etiqueta `blocked`. Después el agente te hace la misma pregunta. Las otras sesiones ven que ese ticket te espera |
| `ticket unblock 12` | quita `blocked` cuando ya respondiste |
| `ticket new "Título" "Descripción"` | crea un ticket en **Todo** y devuelve su número. Lo usa sobre todo el coordinador para convertir tus pedidos en tareas. Con `--number` (antes del título) imprime solo el número, para scripts |
| `ticket edit <n> --title "Título" --body "Descripción"` | reemplaza el título de un ticket, su descripción o ambos; lo que no pongas queda como estaba. Por ejemplo, para separar un ticket en dos |

### Para publicar (solo cuando tú lo pides)

**`ticket publish`** abre **un** PR de `develop` a `main` que lista todos los tickets `in-develop` como `Closes #12 — título`. **No hace el merge**: el agente espera el CI y después lo junta. Si no hay repo de GitHub configurado, te dice que hagas el merge a mano.

**`ticket published`** se usa **después** de ese merge y cierra los tickets publicados. En GitHub normalmente ya se cerraron solos gracias a `Closes #12`, así que solo cierra los que hayan quedado abiertos. En el tablero local los marca como terminados.

## 2. `crew wt`: los cuartos

| Comando | Qué hace |
|---|---|
| `wt create 12 feat/12-boton` | crea `.worktrees/t12` desde `origin/develop` actualizado y lo prepara según el adaptador. **Laravel:** copia tu base, crea una base de pruebas vacía, arma su `.env`, instala Composer y pnpm, compila y publica `https://<sitio>-t12.phpforge.dev`. **Node:** instala, compila y le asigna el puerto 3012. Normalmente no se usa a mano: `take` lo llama |
| `wt setup 12` | repite la preparación del cuarto (dependencias, bases de datos, sitio), para cuando `create` falló a medias, por ejemplo porque DevForge estaba caído. **Laravel:** vuelve a crear las bases del cuarto desde la principal |
| `wt delete 12` | borra el cuarto y todo lo que creó. Lo usa `finish` |
| `wt list` | qué cuartos existen y en qué rama está cada uno |
| `wt test 12` | corre los tests **de ese cuarto** contra **su propia** base de pruebas. Acepta opciones extra: `wt test 12 --filter=Presupuesto` |
| `wt run 12 <comando>` | ejecuta cualquier comando **en el entorno de ese cuarto**: `wt run 12 php artisan migrate`, `wt run 12 pnpm run build`. Con Laravel hace por ti `forge run -C .worktrees/t12 …` |
| `wt url 12 [--json]` | la dirección del sitio del ticket; `--json` agrega su dirección pública y si está publicado. `wt url main`: el sitio de la carpeta principal (develop) |
| `wt smoke 12` | antes de un merge: arranca la app del ticket con su código y revisa que su sitio responda sin error del servidor (no aplica a node, cuyo servidor de desarrollo arranca el agente) |
| `wt publish 12` / `wt unpublish 12` | **Laravel con `tunnelHost`:** pone el sitio del ticket en internet detrás de tu contraseña de DevForge (`forge tunnel add … --protect`), para verlo desde el teléfono, o lo quita. `finish` también lo quita. Lo hace el usuario desde el panel ("Publicar para el teléfono"); los agentes no |

**Por qué existen `wt test` y `wt run`:** si un agente corre `forge run php artisan test` a secas, lo ejecuta en la carpeta principal y contra la base compartida, y podría pisar los datos de otro. Estos comandos aseguran que siempre actúe sobre **su** cuarto.

## 3. `crew check`: el inspector

**`check 12`** revisa solo lo que cambió el ticket 12 respecto de `develop`, y decide qué correr según los archivos tocados. Con Laravel:

| Si cambió… | Corre |
|---|---|
| archivos `.php`, rutas, config, migraciones, tests | tests + Pint (formato) |
| vistas | tests + compilación |
| JS, CSS, Vite | compilación |
| scripts `.sh` | revisión de sintaxis (`bash -n`) |

- **Si todo pasa:** dice OK y guarda una "huella" del estado. Si lo corres otra vez sin cambios, termina al instante.
- **Si algo falla:** dice qué falló y muestra las últimas 40 líneas del registro.

**`check 12 --force`** lo corre aunque la huella diga que ya pasó.

Normalmente **nadie lo llama a mano**: el hook al terminar lo ejecuta cada vez que el agente intenta cerrar su respuesta.

## 4. Otros

| Comando | Qué hace |
|---|---|
| `crew pr open 12 --title '…' --body '…'` | sube la rama del ticket y abre su PR hacia `develop`, con la línea que lo une al ticket (`Closes #12` en un tablero de GitHub). Si el PR ya está abierto, solo sube los commits y muestra su dirección |
| `crew pr checks 12 [--wait]` | cómo va el CI del PR: `pass`, `fail`, `pending` o `none`. `--wait` espera a que termine. Sale con 0, con 1 si falló y con 8 si sigue corriendo |
| `crew pr merge 12` | junta el PR en `develop` como un solo commit y borra su rama en el host. Se niega si el CI sigue corriendo o falló, si el PR va a otra rama, o si el worktree tiene commits que el PR no tiene |
| `crew sync [--rebuild] [--allow-data-loss]` | pone la carpeta principal al día con `origin/develop` después de los merges. Solo avanza, nunca mezcla: se niega si la carpeta está en otra rama, tiene cambios sin commitear o tiene commits locales. Después el adaptador instala y compila. **Go:** reinicia el sitio de develop, `https://<sitio>.phpforge.dev`. **Laravel:** ejecuta las migraciones pendientes, solo en una base local. Si alguna borra una tabla, una columna o filas, o no se puede leer, no ejecuta ninguna y las lista: `--allow-data-loss` las ejecuta, y el panel te pregunta antes. `--rebuild` hace la parte del adaptador aunque no haya nada nuevo. Lo corre el botón **Sincronizar** del panel, y el piloto automático al terminar |
| `crew version` | versión instalada |
| `crew help`, `crew ticket help`, `crew wt help` | ayuda |

Y los comandos de instalación, que viven en `~/agflow`, no dentro del proyecto:

| Comando | Qué hace |
|---|---|
| `install.sh [--dry-run] [--yes] <proyecto>` | instala; `--dry-run` muestra lo que haría sin escribir; `--yes` usa los valores por defecto sin preguntar |
| `update.sh [--dry-run] <proyecto>` | actualiza los archivos de agflow en un proyecto ya instalado |

## Un ticket completo, de principio a fin

```
ticket available                         ¿qué hay libre?
ticket take 12 feat/12-boton             lo tomo → se crea el cuarto, sesión claude-fd71-t12
ticket comment 12 "**Plan** …"           plan en el ticket (delicado: bloquear y esperar aprobación)
cd .worktrees/t12                        entro al cuarto
  …programo, wt test 12, commits…
  (al terminar, el hook corre check 12 solo)
pr open 12 --title '…' --body '…'   abro el PR
  …CI en verde, merge a develop…
ticket done 12                           queda "en develop"
ticket finish 12                         se borra el cuarto

── días después, tú dices "publica" ──
ticket pending                           ¿qué sale?
ticket publish                           un PR develop → main
  …CI en verde, merge…
ticket published                         se cierran los tickets
```

## La terminal del teléfono

El panel puede mostrar tu sesión de **herdr** en el teléfono: los mismos espacios, pestañas y terminales que en la PC. No es una copia: lo que escribes en el teléfono llega a esa terminal de la PC, y lo que muestra la PC aparece en el teléfono.

### Qué necesita

| Requisito | Por qué |
|---|---|
| **herdr** instalado y abierto en la PC (`herdr` en el PATH, con su sesión abierta) | las terminales viven en herdr; agflow lee sus pantallas y escribe en ellas con la línea de comandos de herdr. Si herdr no está abierto, la terminal dice que no hay espacios |
| El panel abierto por **HTTPS** con un nombre fijo (por ejemplo con `tailscale serve`, como en la instalación del panel) | la huella del teléfono (llave de acceso) solo funciona en HTTPS, y queda atada a ese nombre: abierto desde otra dirección no la reconoce |
| Un teléfono con bloqueo por **huella, cara o PIN** (Android 9+ con Chrome, o iPhone con iOS 16+) | ese bloqueo es la llave que abre la terminal |

No hay que instalar nada más: ni SSH, ni llaves, ni abrir puertos.

### Encenderla

Viene apagada hasta que la enciendes **desde la PC**, así la contraseña del panel sola nunca abre una terminal:

1. En la PC: `agflow terminal enable`. Abre 15 minutos para registrar un teléfono.
2. En el teléfono, en el panel: Ajustes → Terminal → **Registrar este teléfono**, y confirma con la huella.
3. Ábrela con el icono de terminal de la barra de arriba, y desbloquéala con la huella.

| Comando | Qué hace |
|---|---|
| `agflow terminal enable` | la enciende y te da 15 minutos para registrar el teléfono |
| `agflow terminal disable [--forget]` | la apaga; `--forget` también olvida los teléfonos registrados |
| `agflow terminal status` | si está encendida y qué teléfonos están registrados |

Para agregar otro teléfono, vuelve a correr `agflow terminal enable`.

### Usarla

- Las **pestañas** del espacio actual van arriba; deslízalas de lado si no caben, y **+** abre una nueva. El **☰** (o deslizar desde el borde izquierdo) lista todos los espacios y todos los agentes, con los puntos de estado de herdr: amarillo trabajando, rosado esperándote, verde listo, un círculo sin hacer nada.
- **Toca la terminal y escribe.** En un prompt (fish esperando un comando, Claude o Antigravity esperando un mensaje) escribes en la línea propia del panel, dibujada donde está la línea de entrada de la terminal: funcionan el cursor, la selección y el pegar del teléfono, y Enter manda la línea completa. Tab, ↑ y ↓ van a la terminal (completar, su historial) y la línea muestra el resultado. Mientras corre un programa (vim, less, `sudo` preguntando) o un agente pide un permiso, cada tecla va directo a la terminal.
- **Sugerencias** sobre el teclado mientras escribes: tu historial de fish (sin las líneas que parecen tener una contraseña, un token o una clave, y al teléfono solo llegan las pocas que coinciden) y los comandos de agflow; en un agente, sus comandos con barra y los mensajes cortos que le mandaste desde el teléfono.
- La barra sobre el teclado tiene Ctrl y Alt (tócalo y luego una letra), Esc, Tab, Inicio y Fin (principio y final de la línea), las flechas, Ctrl-C y Pegar.
- Antes de escribir en una terminal donde un agente está trabajando, pregunta.

Se bloquea sola tras 20 minutos sin uso, y a las 4 horas como máximo. Lo que escribes no se guarda.

## Editar los archivos de un proyecto desde el teléfono

La página de un proyecto tiene **Archivos**: sus carpetas y sus archivos de texto, también los ocultos como `.env`. Toca un archivo para editarlo con el cursor y el teclado del teléfono, y luego **Guardar**; **Nuevo archivo** crea uno en la carpeta que estás mirando. Las líneas van numeradas.

- Se abre con la misma huella que la terminal y se bloquea con ella, así que necesita [la terminal encendida](#encenderla). Lo que dice un archivo nunca se registra ni se guarda en el teléfono.
- Si el archivo cambió en el PC mientras lo editabas, no se pisa nada: eliges entre guardar lo tuyo encima o ver el del PC.
- Solo lo que está dentro de la carpeta principal del proyecto, nunca la carpeta interna de git (`.git`). Archivos de texto de hasta 512 KB. Un `.env` nuevo solo lo puede leer tu usuario.

## Imágenes en una conversación

El cuadro para preguntar de un proyecto y el de cada conversación tienen un botón para adjuntar imágenes (hasta 5 por mensaje, con texto o sin él). En un computador también se pueden pegar. El panel las achica antes de enviarlas (2000 px el lado más largo) y les quita los datos de la foto, como el lugar donde se tomó.

- Se guardan en el PC, en `~/.local/share/agflow/images/`, nunca en el proyecto. Se envían al agente de esa conversación (Claude Code o Antigravity) y gastan cuota.

## Preguntar a dos modelos

En **Preguntar**, con **Solo consultar**, marca **Con segunda opinión** y elige los dos modelos (o deja los sugeridos: el segundo sale de la otra empresa cuando su cuota alcanza). Los dos responden sin verse, y el primero escribe la respuesta final con lo mejor de ambas y con los desacuerdos que queden. Lo que dijo cada uno queda plegado encima.

- **Otra ronda:** el segundo revisa la respuesta final y, si encuentra algo, el primero la corrige.
- Si escribes mientras trabajan, se detienen y te atiende el primero. Si uno no puede responder, queda la respuesta del otro.
- Ninguno cambia archivos. Son tres turnos en vez de uno, así que gasta más cuota.

**El plan de un ticket:** toca **Planificar** y marca **Con segunda opinión**. El primer modelo escribe el plan, el segundo lo revisa contra los archivos del proyecto y el primero lo corrige. Puedes decir en qué quieres que se fije el segundo.

- Al ticket llega solo el plan final. Si el segundo no encuentra nada que corregir o no puede responder, o si detienes la revisión, se guarda el primer plan.
- La conversación termina con una parte escrita para ti, en palabras simples, que no va al ticket: qué se va a hacer y en qué no coincidieron.
- Si el plan necesita una decisión tuya, no se guarda hasta que la respondas en esa conversación. El teléfono te avisa.

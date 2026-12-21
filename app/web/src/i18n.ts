import { ref } from "vue";

export type Locale = "es" | "en";

const es = {
  "app.name": "agflow",
  "login.title": "Acceso al panel",
  "login.password": "Contraseña",
  "login.submit": "Entrar",
  "login.wrong": "Contraseña incorrecta.",
  "login.locked": "Demasiados intentos. Prueba de nuevo en {min} min.",
  "login.noPassword": "Aún no hay contraseña. En el PC, ejecuta: agflow password",
  "login.offline": "No se pudo conectar con agflow en el PC.",
  "nav.settings": "Ajustes",
  "nav.back": "Volver",
  "home.pending": "Tu aprobación",
  "home.pendingNone": "Nada espera tu aprobación",
  "home.sessions": "En obra",
  "home.sessionsNone": "No hay sesiones abiertas. Abre un proyecto para preguntar, planificar o ejecutar un ticket.",
  "home.quota": "Cuota",
  "home.projects": "Proyectos",
  "home.projectsNone": "Sin proyectos. En el PC, dentro del proyecto: agflow project add",
  "kit.version": "kit {v}",
  "kit.unknown": "kit sin versión",
  "kit.newer": "hay {v}",
  "kit.howto": "Para actualizarlo, en un ticket del proyecto: update.sh sobre su worktree, y luego publicar.",
  "home.recent": "Terminadas",
  "perm.approve": "Aprobar",
  "perm.always": "Aprobar siempre",
  "perm.deny": "Denegar",
  "perm.approved": "Aprobado",
  "perm.denied": "Denegado",
  "perm.cancelled": "Cancelado",
  "state.starting": "Arrancando",
  "state.idle": "En espera",
  "state.running": "Trabajando",
  "state.waiting-permission": "Espera tu aprobación",
  "state.waiting-permission.short": "Tu aprobación",
  "state.closed": "Cerrada",
  "state.failed": "Falló",
  "role.chat": "Consulta",
  "role.coordinator": "Coordinación",
  "role.planner": "Plan",
  "role.worker": "Ejecución",
  "quota.5h": "5 h",
  "quota.week": "Semana",
  "quota.resets": "renueva {when}",
  "quota.renewed": "ya renovó",
  "quota.read": "Leída {when}.",
  "quota.claude-note": "Se lee durante las sesiones de Claude en agflow: lo que uses de Claude fuera de agflow no aparece hasta la próxima, así que la cuota real puede ser menor.",
  "quota.none": "Sin lectura todavía.",
  "quota.low": "Cuota baja",
  "pool.agy:gemini": "Antigravity · Gemini",
  "pool.agy:claude": "Antigravity · Claude",
  "pool.claude-code": "Claude Code",
  "project.ask": "Preguntar",
  "project.askHint": "Pregunta sobre el proyecto. Solo lectura: el agente no cambia archivos.",
  "project.tickets": "Tickets disponibles",
  "project.ticketsNone": "No hay tickets disponibles en el tablero.",
  "project.plan": "Planificar",
  "project.run": "Ejecutar",
  "project.runConfirm": "Sí, tomarlo",
  "project.sessions": "Sesiones del proyecto",
  "project.model": "Modelo",
  "project.modelDefault": "Predeterminado",
  "project.notFound": "Ese proyecto no está registrado.",
  "session.placeholder": "Escribe al agente…",
  "session.send": "Enviar",
  "session.stop": "Detener",
  "session.release": "Liberar",
  "session.releaseHint": "Cierra la sesión aquí para continuarla en la app del agente.",
  "session.released": "Sesión liberada. Continúa en {agent} con la sesión {id} en {cwd}.",
  "session.ended": "La sesión terminó.",
  "session.thinking": "Razonamiento",
  "session.turnEnd": "Fin del turno",
  "session.you": "Tú",
  "session.empty": "Aún no hay actividad.",
  "session.busy": "El agente está trabajando. Espera o detén el turno.",
  "settings.title": "Ajustes",
  "settings.language": "Idioma",
  "settings.push": "Avisos en este dispositivo",
  "settings.pushHint": "Recibe un aviso cuando un agente pide permiso, termina o falla.",
  "settings.pushOn": "Activar avisos",
  "settings.pushOff": "Desactivar avisos",
  "settings.pushActive": "Avisos activos en este dispositivo.",
  "settings.pushUnsupported": "Este navegador no admite avisos. En iPhone, añade agflow a la pantalla de inicio primero.",
  "settings.pushDenied": "Los avisos están bloqueados en el navegador para este sitio.",
  "settings.logout": "Cerrar sesión",
  "error.generic": "Algo falló: {message}",
  "time.now": "ahora",
  "kind.read": "Lee",
  "kind.edit": "Edita",
  "kind.delete": "Borra",
  "kind.move": "Mueve",
  "kind.search": "Busca",
  "kind.execute": "Comando",
  "kind.fetch": "Descarga",
  "kind.think": "Piensa",
  "kind.switch_mode": "Cambia de modo",
  "kind.other": "Acción",
} as const;

export type Key = keyof typeof es;

const en: Record<Key, string> = {
  "app.name": "agflow",
  "login.title": "Panel access",
  "login.password": "Password",
  "login.submit": "Sign in",
  "login.wrong": "Wrong password.",
  "login.locked": "Too many attempts. Try again in {min} min.",
  "login.noPassword": "No password yet. On the PC, run: agflow password",
  "login.offline": "Could not reach agflow on the PC.",
  "nav.settings": "Settings",
  "nav.back": "Back",
  "home.pending": "Your approval",
  "home.pendingNone": "Nothing waits for your approval",
  "home.sessions": "On site",
  "home.sessionsNone": "No open sessions. Open a project to ask, plan or run a ticket.",
  "home.quota": "Quota",
  "home.projects": "Projects",
  "home.projectsNone": "No projects. On the PC, inside the project: agflow project add",
  "kit.version": "kit {v}",
  "kit.unknown": "kit version unknown",
  "kit.newer": "{v} available",
  "kit.howto": "To update it, in one of the project's tickets: update.sh on its worktree, then publish.",
  "home.recent": "Finished",
  "perm.approve": "Approve",
  "perm.always": "Always approve",
  "perm.deny": "Deny",
  "perm.approved": "Approved",
  "perm.denied": "Denied",
  "perm.cancelled": "Cancelled",
  "state.starting": "Starting",
  "state.idle": "Waiting",
  "state.running": "Working",
  "state.waiting-permission": "Needs your approval",
  "state.waiting-permission.short": "Your call",
  "state.closed": "Closed",
  "state.failed": "Failed",
  "role.chat": "Question",
  "role.coordinator": "Coordination",
  "role.planner": "Plan",
  "role.worker": "Build",
  "quota.5h": "5 h",
  "quota.week": "Week",
  "quota.resets": "resets {when}",
  "quota.renewed": "already reset",
  "quota.read": "Read {when}.",
  "quota.claude-note": "Read during agflow's Claude sessions: Claude use outside agflow doesn't show until the next one, so the real quota may be lower.",
  "quota.none": "No reading yet.",
  "quota.low": "Low quota",
  "pool.agy:gemini": "Antigravity · Gemini",
  "pool.agy:claude": "Antigravity · Claude",
  "pool.claude-code": "Claude Code",
  "project.ask": "Ask",
  "project.askHint": "Ask about the project. Read-only: the agent changes no files.",
  "project.tickets": "Available tickets",
  "project.ticketsNone": "No tickets available on the board.",
  "project.plan": "Plan",
  "project.run": "Run",
  "project.runConfirm": "Yes, take it",
  "project.sessions": "Project sessions",
  "project.model": "Model",
  "project.modelDefault": "Default",
  "project.notFound": "That project is not registered.",
  "session.placeholder": "Write to the agent…",
  "session.send": "Send",
  "session.stop": "Stop",
  "session.release": "Release",
  "session.releaseHint": "Closes the session here so you can continue it in the agent's own app.",
  "session.released": "Session released. Continue in {agent} with session {id} in {cwd}.",
  "session.ended": "The session ended.",
  "session.thinking": "Reasoning",
  "session.turnEnd": "End of turn",
  "session.you": "You",
  "session.empty": "No activity yet.",
  "session.busy": "The agent is working. Wait or stop the turn.",
  "settings.title": "Settings",
  "settings.language": "Language",
  "settings.push": "Alerts on this device",
  "settings.pushHint": "Get an alert when an agent asks for permission, finishes or fails.",
  "settings.pushOn": "Turn on alerts",
  "settings.pushOff": "Turn off alerts",
  "settings.pushActive": "Alerts are on for this device.",
  "settings.pushUnsupported": "This browser has no alerts. On iPhone, add agflow to the home screen first.",
  "settings.pushDenied": "Alerts are blocked in the browser for this site.",
  "settings.logout": "Sign out",
  "error.generic": "Something failed: {message}",
  "time.now": "now",
  "kind.read": "Read",
  "kind.edit": "Edit",
  "kind.delete": "Delete",
  "kind.move": "Move",
  "kind.search": "Search",
  "kind.execute": "Command",
  "kind.fetch": "Fetch",
  "kind.think": "Think",
  "kind.switch_mode": "Switch mode",
  "kind.other": "Action",
};

const dictionaries: Record<Locale, Record<Key, string>> = { es, en };

function initialLocale(): Locale {
  const saved = localStorage.getItem("agflow.locale");
  if (saved === "es" || saved === "en") return saved;
  return navigator.language.toLowerCase().startsWith("es") ? "es" : "en";
}

export const locale = ref<Locale>(initialLocale());
document.documentElement.lang = locale.value;

export function setLocale(next: Locale): void {
  locale.value = next;
  localStorage.setItem("agflow.locale", next);
  document.documentElement.lang = next;
}

export function t(key: Key, values: Record<string, string | number> = {}): string {
  return dictionaries[locale.value][key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

/** "hace 3 min" / "3 min ago", or a date when it is old. */
export function ago(iso: string): string {
  const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000);
  if (Math.abs(seconds) < 45) return t("time.now");
  const format = new Intl.RelativeTimeFormat(locale.value, { numeric: "auto", style: "short" });
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(hours, "hour");
  return format.format(Math.round(hours / 24), "day");
}

/** A tool kind from ACP in the user's language; unknown kinds stay as the agent sent them. */
export function kindLabel(kind: string): string {
  const key = `kind.${kind}` as Key;
  return key in dictionaries[locale.value] ? t(key) : kind;
}

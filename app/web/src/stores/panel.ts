import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, setCsrf } from "../api.ts";
import { forgetDrafts } from "../drafts.ts";
import type { KitProjectStatus, KitStatus, Status } from "../types.ts";

/** Login state and the daemon's status, polled while the page is visible. */
export const usePanel = defineStore("panel", () => {
  const authenticated = ref(false);
  const hasPassword = ref(true);
  const reachable = ref(true);
  const status = ref<Status>({ projects: [], sessions: [], permissions: [], quota: [] });
  const kit = ref<KitStatus>({ projects: [] });
  const loaded = ref(false);
  let timer: ReturnType<typeof setInterval> | undefined;

  async function checkAuth(): Promise<void> {
    try {
      const result = await api.get<{ authenticated: boolean; csrf?: string; hasPassword: boolean }>("/auth");
      authenticated.value = result.authenticated;
      hasPassword.value = result.hasPassword;
      reachable.value = true;
      if (result.csrf) setCsrf(result.csrf);
    } catch {
      reachable.value = false;
    }
  }

  async function login(password: string): Promise<void> {
    const result = await api.post<{ csrf: string }>("/auth/login", { password });
    setCsrf(result.csrf);
    authenticated.value = true;
  }

  async function logout(): Promise<void> {
    await api.post("/auth/logout").catch(() => {});
    forgetDrafts();
    loggedOut();
  }

  function loggedOut(): void {
    authenticated.value = false;
    stopPolling();
  }

  async function refresh(): Promise<void> {
    if (!authenticated.value) return;
    try {
      // /status lists only open sessions; /sessions adds the recently ended ones (failed ones matter).
      const [current, sessions] = await Promise.all([api.get<Status>("/status"), api.get<Status["sessions"]>("/sessions")]);
      // A second opinion's own session is not one the user talks to: it shows inside the conversation it helps.
      status.value = { ...current, sessions: sessions.filter((s) => !s.helps) };
      reachable.value = true;
      loaded.value = true;
    } catch {
      reachable.value = false;
    }
  }

  function startPolling(): void {
    stopPolling();
    void refresh();
    timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 4000);
  }

  function startPollingOnce(): void {
    if (!timer) startPolling();
  }

  function stopPolling(): void {
    if (timer) clearInterval(timer);
    timer = undefined;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });

  const ended = (state: string) => state === "closed" || state === "failed";
  /** Open sessions: those waiting on the user first, then working, then idle. */
  const openSessions = computed(() => {
    const rank = { "waiting-permission": 0, running: 1, starting: 2, idle: 3, failed: 4, closed: 5 } as const;
    return status.value.sessions
      .filter((s) => !ended(s.state))
      .sort((a, b) => rank[a.state] - rank[b.state] || b.updatedAt.localeCompare(a.updatedAt));
  });
  /** Sessions that ended in the last day, newest first. */
  const endedSessions = computed(() =>
    status.value.sessions
      .filter((s) => ended(s.state) && Date.now() - Date.parse(s.updatedAt) < 86_400_000)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  );

  async function refreshKit(): Promise<void> {
    if (!authenticated.value) return;
    try {
      kit.value = await api.get<KitStatus>("/kit");
    } catch {
      // Keep previous kit reading if the check fails transiently.
    }
  }

  function kitProject(name: string): KitProjectStatus | undefined {
    return kit.value.projects.find((p) => p.name === name);
  }

  function sessionById(id: string) {
    return status.value.sessions.find((s) => s.id === id);
  }

  return { authenticated, hasPassword, reachable, status, kit, loaded, openSessions, endedSessions, checkAuth, login, logout, loggedOut, refresh, refreshKit, kitProject, startPolling, startPollingOnce, stopPolling, sessionById };
});

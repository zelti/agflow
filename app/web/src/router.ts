import { createRouter, createWebHistory } from "vue-router";
import { usePanel } from "./stores/panel.ts";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", component: () => import("./views/HomeView.vue") },
    { path: "/login", component: () => import("./views/LoginView.vue"), meta: { public: true } },
    { path: "/projects/:name", component: () => import("./views/ProjectView.vue"), props: true },
    { path: "/projects/:name/tickets/:n(\\d+)", component: () => import("./views/TicketView.vue"), props: true },
    { path: "/projects/:name/files", component: () => import("./views/FilesView.vue"), props: true },
    { path: "/sessions/:id", component: () => import("./views/SessionView.vue"), props: true },
    { path: "/quota", component: () => import("./views/QuotaView.vue") },
    { path: "/settings", component: () => import("./views/SettingsView.vue") },
    { path: "/terminal", component: () => import("./views/TerminalView.vue") },
    { path: "/:rest(.*)*", redirect: "/" },
  ],
  scrollBehavior: (to, _from, saved) => saved ?? (to.hash ? { el: to.hash } : { top: 0 }),
});

router.beforeEach(async (to) => {
  const panel = usePanel();
  if (!panel.authenticated) await panel.checkAuth();
  if (to.meta.public) return panel.authenticated ? "/" : true;
  if (!panel.authenticated) return { path: "/login", query: to.fullPath === "/" ? {} : { next: to.fullPath } };
  panel.startPollingOnce();
  return true;
});

import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import { router } from "./router.ts";
import "./style.css";

createApp(App).use(createPinia()).use(router).mount("#app");

// The service worker shows push alerts; register it early so alerts work after the first visit.
if ("serviceWorker" in navigator && import.meta.env.PROD) void navigator.serviceWorker.register("/sw.js", { scope: "/" });

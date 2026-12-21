import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";

// In development the daemon's web server answers /api (AGFLOW_DEV_API, default 127.0.0.1:7777).
// AGFLOW_DEV_COOKIE ("agflow_session=…") signs the proxy in, so screenshot tools see the panel without a login.
const target = process.env.AGFLOW_DEV_API ?? "http://127.0.0.1:7777";
const cookie = process.env.AGFLOW_DEV_COOKIE;

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    proxy: {
      "/api": {
        target,
        ...(cookie ? { configure: (proxy) => proxy.on("proxyReq", (req) => req.setHeader("cookie", cookie)) } : {}),
      },
    },
  },
  build: { target: "es2022", assetsInlineLimit: 0 },
});

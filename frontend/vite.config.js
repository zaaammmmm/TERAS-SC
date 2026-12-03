import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiBaseUrl = env.VITE_API_BASE_URL;
  const proxyTarget =
    env.VITE_BACKEND_PROXY_TARGET ||
    (apiBaseUrl && apiBaseUrl.startsWith("http") ? apiBaseUrl : "http://localhost:5000");

  return {
    plugins: [react()],
    base: '/terassc/',
    server: {
      proxy: {
        "/terassc/api": {
          target: proxyTarget,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/terassc\/api/, ""),
        },
        "/auth": proxyTarget,
        "/rooms": proxyTarget,
        "/bookings": proxyTarget,
        "/api": proxyTarget,
      },
    },
  };
});

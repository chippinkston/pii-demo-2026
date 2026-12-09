import { defineConfig } from "vite";

export default defineConfig({
  // Served under /rampart-lab/ by the `edge` nginx container (see
  // ../docker-compose.yml, ../edge/nginx.conf) rather than at its own
  // origin, so its built asset URLs must carry that prefix too.
  base: "/rampart-lab/",
  server: {
    host: true,
    port: 5174,
  },
});

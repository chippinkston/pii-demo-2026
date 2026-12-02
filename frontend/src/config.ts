// All services are published on localhost in docker-compose.yml, so the
// demo page (also served from localhost) can talk to each one directly.
export const GATEWAY_URL = "http://localhost:8081";
export const BACKEND_URL = "http://localhost:8085";

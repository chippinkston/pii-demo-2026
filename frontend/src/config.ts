// Relative paths, routed by the `edge` nginx container (see
// docker-compose.yml) to the right backend container by Docker service
// name. This is what makes the stack reachable from anywhere the `edge`
// container's single published port is reachable - a different device on
// the LAN, a reverse proxy on another domain, etc. - with no per-deployment
// config. See edge/nginx.conf for the actual routing.
export const GATEWAY_URL = "/api/gateway";
export const BACKEND_URL = "/api/backend";
export const RAMPART_LAB_URL = "/rampart-lab/";

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const isDev = process.argv.includes("--dev");
// Hard-pin: `next` must NEVER bind a non-loopback interface directly.
// LAN exposure happens ONLY through the allowlisted reverse proxy below.
const nextHost = "127.0.0.1";
const requestedPort = Number.parseInt(process.env.PORT || "3000", 10) || 3000;

const lanEnabled =
  process.argv.includes("--lan") || process.env.HUD_LAN_MODE === "1";

function getLanIpArg() {
  const argv = process.argv;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--lan-ip" && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith("--lan-ip=")) return argv[i].slice("--lan-ip=".length);
  }
  return process.env.HUD_LAN_HOST?.trim() || null;
}

function canBindPort(port, bindHost) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, bindHost);
  });
}

async function resolvePort(preferred, bindHost) {
  const candidates = [...new Set([preferred, 3200, 19300, 19301])];
  for (const port of candidates) {
    if (await canBindPort(port, bindHost)) {
      return port;
    }
  }
  return preferred;
}

// Passive LAN IPv4 detection (zero network probes) — mirrors src/lib/lan-auth.ts
const VIRTUAL_ADAPTER_RE =
  /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Tailscale|ZeroTier|Docker|Loopback/i;

function detectLanIpv4List() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (!addrs || VIRTUAL_ADAPTER_RE.test(name)) continue;
    for (const addr of addrs) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      const ip = addr.address;
      if (ip.startsWith("127.") || ip.startsWith("169.254.")) continue;
      out.push(ip);
    }
  }
  const rank = (ip) => {
    if (ip.startsWith("192.168.")) return 0;
    if (ip.startsWith("10.")) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    return 3;
  };
  return out.sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true })
  );
}

// Path allowlist for the LAN gateway (mobile companion surface only)
function isLanAllowedPath(pathname) {
  if (pathname === "/mobile") return true;
  if (pathname.startsWith("/_next/")) return true;
  if (pathname === "/icon.svg") return true;
  if (pathname === "/favicon.ico") return true;
  if (pathname === "/api/pair") return true;
  if (pathname.startsWith("/api/pair/claim")) return true;
  if (pathname === "/api/stream") return true;
  if (pathname === "/api/telemetry") return true;
  if (pathname === "/api/bots") return true;
  if (pathname === "/api/aiva/health") return true;
  if (pathname === "/api/dispatch") return true;
  if (pathname === "/api/routines") return true;
  if (/^\/api\/tasks\/[^/]+\/action$/.test(pathname)) return true;
  return false;
}

const port = await resolvePort(requestedPort, nextHost);
const url = `http://localhost:${port}`;

if (!isDev && !fs.existsSync(path.join(rootDir, ".next", "BUILD_ID"))) {
  console.error("[agent-hud] Production build missing (.next/BUILD_ID). Run 'npm run build' first or use 'npm run hud:dev'.");
  process.exit(1);
}

console.log("==============================================================");
console.log(`  AGENT HUD — Hybrid Tactical Monitor (${url})`);
console.log(`  Mode: ${isDev ? "DEV (next dev)" : "PRODUCTION (next start — low RAM)"}`);
if (port !== requestedPort) {
  console.log(`  Note: Port ${requestedPort} unavailable (WinNAT/in-use) -> auto-switched to ${port}`);
}
console.log("==============================================================");

const hudLocalUrl = `http://127.0.0.1:${port}`;
const pyArgs = ["-3", path.join(rootDir, "collector", "aiva_monitor.py")];
const collector = spawn("py", pyArgs, {
  cwd: rootDir,
  stdio: "inherit",
  env: {
    ...process.env,
    PYTHONIOENCODING: "utf-8",
    HUD_PORT: String(port),
    AGENT_HUD_URL: hudLocalUrl,
  },
});

// ---------------------------------------------------------------------------
// LAN gateway (npm run hud:lan / --lan): allowlisted reverse proxy per physical
// LAN IPv4 -> loopback next. The gateway secret is generated per-run and is
// NEVER logged. Bind failures degrade gracefully to local-only.
// ---------------------------------------------------------------------------
const lanServers = [];
let lanSecret = "";

if (lanEnabled) {
  lanSecret = crypto.randomBytes(32).toString("hex");
  const explicitIp = getLanIpArg();
  const lanIps = explicitIp ? [explicitIp] : detectLanIpv4List();

  if (lanIps.length === 0) {
    console.warn(
      "[agent-hud] LAN mode requested but no physical LAN IPv4 detected — continuing local-only."
    );
  }

  for (const ip of lanIps) {
    const server = http.createServer((req, res) => {
      // Strip any client-supplied x-hud-* headers (anti-spoof), then stamp ours
      for (const name of Object.keys(req.headers)) {
        if (name.startsWith("x-hud-")) delete req.headers[name];
      }
      req.headers["x-hud-lan-gateway"] = lanSecret;
      req.headers["x-hud-client-ip"] =
        (req.socket.remoteAddress || "").replace(/^::ffff:/, "") || "lan";

      const rawUrl = req.url || "/";
      const pathname = rawUrl.split("?")[0];

      if (req.method === "GET" && pathname === "/") {
        res.writeHead(302, { Location: "/mobile" });
        res.end();
        return;
      }

      if (!isLanAllowedPath(pathname)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not available over LAN gateway" }));
        return;
      }

      const upstream = http.request(
        {
          host: nextHost,
          port,
          method: req.method,
          path: rawUrl,
          headers: req.headers,
        },
        (upRes) => {
          res.socket?.setNoDelay(true);
          res.writeHead(upRes.statusCode, upRes.headers);
          upRes.pipe(res);
        }
      );

      upstream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "application/json" });
        }
        res.end(JSON.stringify({ error: "Upstream unavailable" }));
      });

      req.on("close", () => upstream.destroy());
      req.pipe(upstream);
    });

    server.timeout = 0;
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 0;

    server.once("listening", () => {
      console.log(`  Mobile LAN URL: http://${ip}:${port}/mobile`);
    });
    server.once("error", (err) => {
      console.warn(
        `[agent-hud] LAN gateway on ${ip}:${port} failed: ${err.message} — continuing local-only.`
      );
    });
    server.listen(port, ip);
    lanServers.push(server);
  }
}

const webEnv = {
  ...process.env,
  HUD_PORT: String(port),
  AGENT_HUD_URL: hudLocalUrl,
};
if (lanEnabled) {
  webEnv.HUD_LAN_MODE = "1";
  webEnv.HUD_LAN_GATEWAY_SECRET = lanSecret;
}

const nextBin = path.join(rootDir, "node_modules", "next", "dist", "bin", "next");
const nextArgs = [nextBin, isDev ? "dev" : "start", "-H", nextHost, "-p", String(port)];
const web = spawn(process.execPath, nextArgs, {
  cwd: rootDir,
  stdio: "inherit",
  env: webEnv,
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[agent-hud] Shutting down (${signal})...`);
  for (const srv of lanServers) {
    try {
      srv.close();
    } catch {
      // ignore
    }
  }
  try {
    collector.kill();
  } catch {
    // ignore
  }
  try {
    web.kill();
  } catch {
    // ignore
  }
  setTimeout(() => process.exit(0), 400);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

web.on("exit", (code) => {
  if (!shuttingDown) shutdown(`next exited ${code}`);
});
collector.on("exit", (code) => {
  if (!shuttingDown) {
    console.warn(`[agent-hud] Collector exited with code ${code}`);
  }
});

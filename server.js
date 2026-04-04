const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { DEVICE_PROFILES, getTraceCapabilities, traceBatch } = require("./tracer");
const { exportTraceResult, getExportCapabilities, normalizeExportFormat } = require("./exporter");
const {
  buildFixtureOrigin,
  getFixtureManifest,
  getFixtureResponse,
  renderFixturePage
} = require("./fixtures");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = path.join(__dirname, "data");
const TRACE_STORE_PATH = path.join(DATA_DIR, "traces.json");

const STATIC_FILES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/bulk-import.js": "bulk-import.js",
  "/app.js": "app.js",
  "/styles.css": "styles.css"
};

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

async function ensureTraceStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(TRACE_STORE_PATH);
  } catch (_error) {
    await fs.writeFile(TRACE_STORE_PATH, "[]\n", "utf8");
  }
}

async function readStoredTraces() {
  await ensureTraceStore();
  try {
    const raw = await fs.readFile(TRACE_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_error) {
    return [];
  }
}

async function writeStoredTraces(traces) {
  await ensureTraceStore();
  await fs.writeFile(TRACE_STORE_PATH, `${JSON.stringify(traces, null, 2)}\n`, "utf8");
}

async function readJsonBody(request) {
  const chunks = [];
  let totalLength = 0;

  for await (const chunk of request) {
    totalLength += chunk.length;
    if (totalLength > 1024 * 1024) {
      throw new Error("Request body is too large.");
    }
    chunks.push(chunk);
  }

  if (!chunks.length) {
    return {};
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function readTextBody(request) {
  const chunks = [];
  let totalLength = 0;

  for await (const chunk of request) {
    totalLength += chunk.length;
    if (totalLength > 1024 * 1024) {
      throw new Error("Request body is too large.");
    }
    chunks.push(chunk);
  }

  return chunks.length ? Buffer.concat(chunks).toString("utf8") : "";
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  response.writeHead(statusCode, {
    "Content-Type": CONTENT_TYPES[".json"],
    "Cache-Control": "no-store"
  });
  response.end(body);
}

function sendError(response, statusCode, message) {
  sendJson(response, statusCode, { error: message });
}

function sendBuffer(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": payload.contentType || "application/octet-stream",
    "Content-Disposition": `attachment; filename="${payload.filename || "export"}"`,
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(payload.body)
  });
  response.end(payload.body);
}

function sendText(response, statusCode, body, contentType = "text/plain; charset=utf-8", headers = {}) {
  const payload = typeof body === "string" ? body : String(body || "");
  response.writeHead(statusCode, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    ...headers
  });
  response.end(payload);
}

async function sendStaticFile(response, filePath) {
  const absolutePath = path.join(__dirname, filePath);
  try {
    const content = await fs.readFile(absolutePath);
    response.writeHead(200, {
      "Content-Type": CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    response.end(content);
  } catch (_error) {
    sendError(response, 404, "Static file not found.");
  }
}

function normalizeSubmittedUrls(payload) {
  if (Array.isArray(payload?.urls)) {
    return payload.urls
      .map((entry) => {
        if (entry && typeof entry === "object") {
          return entry;
        }
        const value = String(entry || "").trim();
        return value || null;
      })
      .filter(Boolean);
  }

  if (typeof payload?.urls === "string") {
    return payload.urls
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  return [];
}

function normalizeTraceMode(payload) {
  const value = String(payload?.traceMode || "hybrid").toLowerCase();
  return value === "fetch" ? "fetch" : "hybrid";
}

async function handleApiRequest(request, response, pathname) {
  if (request.method === "GET" && pathname === "/api/health") {
    const capabilities = getTraceCapabilities();
    return sendJson(response, 200, {
      status: "ok",
      serverTime: new Date().toISOString(),
      deviceProfiles: Object.entries(DEVICE_PROFILES).map(([id, profile]) => ({
        id,
        label: profile.label
      })),
      traceModes: capabilities.traceModes,
      browserObserver: capabilities.browserObserver,
      exportFormats: getExportCapabilities(),
      bulkImport: {
        formats: ["txt", "csv", "tsv", "html", "eml", "msg", "json", "xml", "xls", "xlsx"],
        reviewBeforeTrace: true,
        multiSelect: true
      }
    });
  }

  if (request.method === "GET" && pathname === "/api/traces") {
    const traces = await readStoredTraces();
    return sendJson(response, 200, { traces });
  }

  if (request.method === "GET" && pathname === "/api/fixtures") {
    const origin = buildFixtureOrigin(request.url, `http://${request.headers.host || `${HOST}:${PORT}`}`);
    return sendJson(response, 200, {
      origin,
      scenarios: getFixtureManifest(origin)
    });
  }

  if (request.method === "DELETE" && pathname === "/api/traces") {
    await writeStoredTraces([]);
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === "POST" && pathname === "/api/trace") {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      return sendError(response, 400, error.message || "Invalid JSON body.");
    }

    const urls = normalizeSubmittedUrls(payload);
    if (!urls.length) {
      return sendError(response, 400, "Provide at least one URL to trace.");
    }
    if (urls.length > 100) {
      return sendError(response, 400, "Submit at most 100 URLs per trace request.");
    }

    const deviceProfile = String(payload.deviceProfile || "ios").toLowerCase();
    if (!DEVICE_PROFILES[deviceProfile]) {
      return sendError(response, 400, "Unsupported device profile.");
    }
    const traceMode = normalizeTraceMode(payload);

    try {
      const traces = await traceBatch({
        urls,
        deviceProfile,
        traceMode,
        enableVerificationChecks: payload?.enableVerificationChecks !== false,
        verificationExpectations: payload?.verificationExpectations || null
      });
      const existingTraces = await readStoredTraces();
      const mergedTraces = [...traces, ...existingTraces].slice(0, 100);
      await writeStoredTraces(mergedTraces);
      return sendJson(response, 200, {
        traces,
        storedCount: mergedTraces.length,
        traceMode
      });
    } catch (error) {
      return sendError(response, 500, error.message || "Trace execution failed.");
    }
  }

  if (request.method === "POST" && pathname === "/api/export") {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch (error) {
      return sendError(response, 400, error.message || "Invalid JSON body.");
    }

    const traceId = String(payload?.traceId || "").trim();
    const format = normalizeExportFormat(payload?.format);

    if (!traceId) {
      return sendError(response, 400, "Provide a traceId to export.");
    }

    if (!format) {
      return sendError(response, 400, "Unsupported export format.");
    }

    const traces = await readStoredTraces();
    const trace = traces.find((item) => item && item.id === traceId);
    if (!trace) {
      return sendError(response, 404, "Trace session was not found in local storage.");
    }

    try {
      const exported = await exportTraceResult(trace, format);
      return sendBuffer(response, 200, exported);
    } catch (error) {
      return sendError(response, 500, error.message || "Export generation failed.");
    }
  }

  return sendError(response, 404, "API route not found.");
}

async function requestListener(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || `${HOST}:${PORT}`}`);
  const pathname = url.pathname;

  if (pathname.startsWith("/api/")) {
    return handleApiRequest(request, response, pathname);
  }

  if (request.method === "GET" && pathname === "/fixtures") {
    const origin = buildFixtureOrigin(url.toString(), `http://${request.headers.host || `${HOST}:${PORT}`}`);
    return sendText(response, 200, renderFixturePage(origin), "text/html; charset=utf-8");
  }

  if (
    ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].includes(request.method) &&
    (pathname.startsWith("/fixtures/") || pathname.startsWith("/.well-known/"))
  ) {
    const origin = buildFixtureOrigin(url.toString(), `http://${request.headers.host || `${HOST}:${PORT}`}`);
    let bodyText = "";
    try {
      bodyText = await readTextBody(request);
    } catch (error) {
      return sendError(response, 400, error.message || "Invalid fixture request body.");
    }
    const fixtureResponse = getFixtureResponse(url, origin, {
      method: request.method,
      headers: request.headers,
      bodyText
    });
    if (!fixtureResponse) {
      return sendError(response, 404, "Fixture route not found.");
    }
    const headers = {
      ...(fixtureResponse.headers || {})
    };
    if (fixtureResponse.setCookies?.length) {
      headers["Set-Cookie"] = fixtureResponse.setCookies;
    }
    return sendText(
      response,
      fixtureResponse.statusCode || 200,
      fixtureResponse.body || "",
      fixtureResponse.contentType || "text/plain; charset=utf-8",
      headers
    );
  }

  if (request.method === "GET" && STATIC_FILES[pathname]) {
    return sendStaticFile(response, STATIC_FILES[pathname]);
  }

  if (request.method === "GET" && pathname === "/favicon.ico") {
    response.writeHead(204);
    response.end();
    return;
  }

  return sendError(response, 404, "Route not found.");
}

async function startServer() {
  await ensureTraceStore();
  const server = http.createServer((request, response) => {
    requestListener(request, response).catch((error) => {
      sendError(response, 500, error.message || "Unexpected server error.");
    });
  });

  server.listen(PORT, HOST, () => {
    console.log(`Deep Link Auditor running at http://${HOST}:${PORT}`);
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  startServer,
  readStoredTraces,
  writeStoredTraces
};

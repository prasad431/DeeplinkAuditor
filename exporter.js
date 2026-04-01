const { getBrowserObserverCapability } = require("./browser-observer");

const SUPPORTED_EXPORT_FORMATS = ["html", "pdf", "doc", "png", "jpeg"];

function normalizeExportFormat(value) {
  const format = String(value || "html").trim().toLowerCase();
  if (format === "document" || format === "word") {
    return "doc";
  }
  if (format === "jpg") {
    return "jpeg";
  }
  return SUPPORTED_EXPORT_FORMATS.includes(format) ? format : "";
}

function getExportCapabilities() {
  const browserCapability = getBrowserObserverCapability();
  const browserFormatsAvailable = Boolean(browserCapability?.available);

  return [
    { id: "html", label: "HTML", available: true },
    { id: "pdf", label: "PDF", available: browserFormatsAvailable },
    { id: "doc", label: "Document", available: true },
    { id: "png", label: "PNG Flow", available: browserFormatsAvailable },
    { id: "jpeg", label: "JPEG Flow", available: browserFormatsAvailable }
  ];
}

async function exportTraceResult(trace, format) {
  const normalizedFormat = normalizeExportFormat(format);
  if (!normalizedFormat) {
    throw new Error("Unsupported export format.");
  }

  const model = buildTraceExportModel(trace);
  const filenameBase = buildExportFilenameBase(trace, model);

  if (normalizedFormat === "html") {
    return {
      filename: `${filenameBase}.html`,
      contentType: "text/html; charset=utf-8",
      body: Buffer.from(buildReportHtml(model), "utf8")
    };
  }

  if (normalizedFormat === "doc") {
    return {
      filename: `${filenameBase}.doc`,
      contentType: "application/msword",
      body: Buffer.from(buildWordHtml(model), "utf8")
    };
  }

  const capability = getBrowserObserverCapability();
  if (!capability.available) {
    throw new Error(
      "Binary exports require the browser renderer. HTML and Document exports are still available."
    );
  }

  return renderBinaryExport(model, normalizedFormat, capability, filenameBase);
}

function buildTraceExportModel(trace) {
  const redirects = collectRedirects(trace);
  const queryGroups = collectQueryGroups(trace);
  const cookieUpdates = collectCookieUpdates(trace);
  const fullJourneyEvents = collectEventDetails(trace);
  const browserObserverEvents = collectBrowserObserverEvents(trace);
  const latestObservedUrl =
    trace?.latestObservedDestination?.url || trace?.browserObservation?.finalUrl || trace?.finalHop?.url || "";
  const committedBrowserUrl = trace?.browserObservation?.committedUrl || "";
  const fetchFinalUrl = trace?.finalHop?.url || "";
  const summary =
    trace?.audienceSummary || trace?.userOutcome || trace?.technicalSummary || "No summary available.";
  const flow = buildFlowGraph(trace, redirects, latestObservedUrl, fetchFinalUrl);

  return {
    id: trace?.id || "",
    label: trace?.label || "Deep link trace",
    platform: trace?.platform || "Unknown profile",
    mode: trace?.execution?.usedMode || "fetch",
    verdict: trace?.verdict?.label || "Unclassified",
    verdictTone: trace?.verdict?.tone || "info",
    startedAt: trace?.startedAt || "",
    completedAt: trace?.completedAt || "",
    exportedAt: new Date().toISOString(),
    inputUrl: trace?.inputUrl || "",
    latestObservedUrl,
    committedBrowserUrl,
    fetchFinalUrl,
    summary,
    redirects,
    queryGroups,
    cookieUpdates,
    requestProfile: normalizeRequestProfile(trace?.requestProfile),
    aggregate: normalizeAggregate(trace?.aggregate),
    signals: normalizeStringList(trace?.detectedSignals),
    artifacts: normalizeStringList(trace?.artifacts),
    sessionCookies: normalizeCookieCollection(trace?.sessionCookies),
    browserSessionCookies: normalizeCookieCollection(trace?.browserObservation?.sessionCookies),
    browserObservationSummary: normalizeBrowserObservation(trace?.browserObservation),
    fullJourneyEvents,
    browserObserverEvents,
    rawTraceJson: JSON.stringify(trace, null, 2),
    flow,
    totals: {
      redirects: redirects.length,
      queryValues: queryGroups.reduce((sum, group) => sum + group.entries.length, 0),
      cookieUpdates: cookieUpdates.length,
      fullJourneyEvents: fullJourneyEvents.length,
      browserObserverEvents: browserObserverEvents.length
    }
  };
}

function collectRedirects(trace) {
  const events = Array.isArray(trace?.journeyEvents)
    ? trace.journeyEvents
    : Array.isArray(trace?.events)
      ? trace.events
      : [];

  const redirects = [];
  const seen = new Set();

  for (const event of events) {
    const source = String(event?.source || "").trim();
    const target = String(
      event?.target || event?.navigation?.resolvedTarget || event?.response?.resolvedLocation || ""
    ).trim();
    const mechanism = String(event?.mechanism || "Navigation").trim();
    const status = normalizeStatusCode(event?.statusCode);
    const sourceChanged = source && target && source !== target;
    const redirectLike =
      sourceChanged ||
      isRedirectStatus(status) ||
      /redirect|navigation|location|refresh|form|click|intent|launch|handoff/i.test(mechanism) ||
      hasNonHttpScheme(target);

    if (!redirectLike) {
      continue;
    }

    const key = [event?.step, source, target, status, mechanism].join("|");
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    redirects.push({
      step: event?.step || redirects.length + 1,
      status,
      mechanism,
      source: source || trace?.inputUrl || "",
      target: target || source || "",
      notes: String(event?.notes || "").trim()
    });
  }

  return redirects;
}

function collectQueryGroups(trace) {
  const groups = new Map();
  const events = Array.isArray(trace?.journeyEvents)
    ? trace.journeyEvents
    : Array.isArray(trace?.events)
      ? trace.events
      : [];

  addQueryGroup(groups, "Starting URL", trace?.inputUrl, trace?.inputDetails?.queryParams || []);
  addQueryGroup(
    groups,
    "Fetch final destination",
    trace?.finalHop?.url,
    trace?.finalHop?.details?.queryParams || []
  );
  addQueryGroup(
    groups,
    "Latest observed destination",
    trace?.latestObservedDestination?.url,
    trace?.latestObservedDestination?.details?.queryParams || []
  );

  for (const event of events) {
    addQueryGroup(
      groups,
      `Step ${event?.step || "?"} request`,
      event?.request?.url || event?.source,
      event?.request?.queryParams || []
    );
    addQueryGroup(
      groups,
      `Step ${event?.step || "?"} target`,
      event?.target || event?.navigation?.resolvedTarget,
      event?.navigation?.targetQueryParams || []
    );
  }

  return [...groups.values()];
}

function addQueryGroup(groups, label, url, entries) {
  if (!Array.isArray(entries) || !entries.length) {
    return;
  }

  const normalizedUrl = String(url || "").trim();
  const mapKey = `${label}|${normalizedUrl}`;

  if (!groups.has(mapKey)) {
    groups.set(mapKey, {
      label,
      url: normalizedUrl,
      entries: []
    });
  }

  const group = groups.get(mapKey);
  const seen = new Set(group.entries.map((entry) => `${entry.key}|${entry.value}`));

  for (const entry of entries) {
    const key = String(entry?.key || "").trim();
    const value = String(entry?.value || "").trim();
    const fingerprint = `${key}|${value}`;
    if (!key || seen.has(fingerprint)) {
      continue;
    }
    seen.add(fingerprint);
    group.entries.push({
      key,
      value
    });
  }
}

function collectCookieUpdates(trace) {
  const primaryEvents = Array.isArray(trace?.journeyEvents)
    ? trace.journeyEvents
    : Array.isArray(trace?.events)
      ? trace.events
      : [];
  const browserEvents = Array.isArray(trace?.browserObservation?.events) ? trace.browserObservation.events : [];
  const events = [...primaryEvents, ...browserEvents];

  const updates = [];
  const seen = new Set();

  for (const event of events) {
    const cookies = Array.isArray(event?.response?.setCookies) ? event.response.setCookies : [];
    for (const cookie of cookies) {
      const update = {
        step: event?.step || updates.length + 1,
        status: normalizeStatusCode(event?.statusCode),
        mechanism: String(event?.mechanism || "Response update"),
        target: String(event?.target || event?.response?.resolvedLocation || "").trim(),
        name: String(cookie?.name || "Unnamed cookie"),
        value: String(cookie?.value || ""),
        domain: String(cookie?.domain || "host-only"),
        path: String(cookie?.path || "/")
      };
      const fingerprint = [
        update.step,
        update.mechanism,
        update.target,
        update.name,
        update.value,
        update.domain,
        update.path
      ].join("|");
      if (seen.has(fingerprint)) {
        continue;
      }
      seen.add(fingerprint);
      updates.push(update);
    }
  }

  return updates;
}

function collectEventDetails(trace) {
  const events = Array.isArray(trace?.journeyEvents)
    ? trace.journeyEvents
    : Array.isArray(trace?.events)
      ? trace.events
      : [];

  return events.map((event, index) => normalizeEventDetail(event, index + 1));
}

function collectBrowserObserverEvents(trace) {
  const events = Array.isArray(trace?.browserObservation?.events) ? trace.browserObservation.events : [];
  return events.map((event, index) => normalizeEventDetail(event, index + 1));
}

function normalizeEventDetail(event, fallbackStep) {
  const request = normalizeRequestDetails(event?.request);
  const response = normalizeResponseDetails(event?.response);
  const navigation = normalizeNavigationDetails(event?.navigation);
  const source = String(event?.source || request.url || "").trim();
  const target = String(
    event?.target || navigation.resolvedTarget || response.resolvedLocation || response.locationHeader || ""
  ).trim();
  const durationMs = Number(event?.durationMs);

  return {
    step: Number(event?.step) || fallbackStep,
    observedBy: String(event?.observedBy || "").trim() || "fetch",
    kind: String(event?.kind || "").trim(),
    title: String(event?.title || `Step ${fallbackStep}`).trim(),
    mechanism: String(event?.mechanism || "Observed step").trim(),
    status: normalizeStatusCode(event?.statusCode),
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    notes: String(event?.notes || "").trim(),
    source,
    target,
    evidence: normalizeStringList(event?.evidence),
    request,
    response,
    navigation
  };
}

function normalizeRequestDetails(request) {
  const url = String(request?.url || "").trim();
  const described = describeUrl(url);

  return {
    method: String(request?.method || "").trim() || "Not captured",
    url,
    scheme: String(request?.scheme || described.scheme || "").trim(),
    host: String(request?.host || described.host || "").trim(),
    origin: String(request?.origin || "").trim(),
    pathname: String(request?.pathname || described.pathname || "").trim(),
    search: String(request?.search || "").trim(),
    hash: String(request?.hash || "").trim(),
    queryParams: normalizePairCollection(request?.queryParams || described.queryParams),
    headers: normalizeHeaderCollection(request?.headers),
    headerCount: Number.isFinite(Number(request?.headerCount)) ? Number(request.headerCount) : 0,
    cookiesSent: normalizeCookieCollection(request?.cookiesSent),
    cookieHeader: String(request?.cookieHeader || "").trim(),
    payloadPreview: request?.payloadPreview === null || request?.payloadPreview === undefined
      ? ""
      : String(request.payloadPreview)
  };
}

function normalizeResponseDetails(response) {
  return {
    statusCode: normalizeStatusCode(response?.statusCode),
    statusText: String(response?.statusText || "").trim(),
    headers: normalizeHeaderCollection(response?.headers),
    headerCount: Number.isFinite(Number(response?.headerCount)) ? Number(response.headerCount) : 0,
    contentType: String(response?.contentType || "").trim(),
    contentLength: response?.contentLength ?? null,
    locationHeader: String(response?.locationHeader || "").trim(),
    resolvedLocation: String(response?.resolvedLocation || "").trim(),
    setCookieHeaders: normalizeStringList(response?.setCookieHeaders),
    setCookies: normalizeCookieCollection(response?.setCookies),
    bodyPreview: String(response?.bodyPreview || ""),
    bodyBytesSampled: Number.isFinite(Number(response?.bodyBytesSampled))
      ? Number(response.bodyBytesSampled)
      : 0,
    bodyPreviewTruncated: Boolean(response?.bodyPreviewTruncated)
  };
}

function normalizeNavigationDetails(navigation) {
  return {
    metaRefreshTarget: String(navigation?.metaRefreshTarget || "").trim(),
    scriptTarget: String(navigation?.scriptTarget || "").trim(),
    appLinkTargets: normalizeStringList(navigation?.appLinkTargets),
    intentFallbackUrl: String(navigation?.intentFallbackUrl || "").trim(),
    resolvedTarget: String(navigation?.resolvedTarget || "").trim(),
    targetQueryParams: normalizePairCollection(navigation?.targetQueryParams)
  };
}

function normalizeRequestProfile(profile) {
  if (!profile || typeof profile !== "object") {
    return null;
  }

  return {
    id: String(profile.id || "").trim(),
    label: String(profile.label || "").trim(),
    userAgent: String(profile.userAgent || "").trim(),
    defaultHeaders: normalizeHeaderCollection(profile.defaultHeaders)
  };
}

function normalizeAggregate(aggregate) {
  if (!aggregate || typeof aggregate !== "object") {
    return null;
  }

  return {
    uniqueHosts: Array.isArray(aggregate.uniqueHosts) ? aggregate.uniqueHosts.map((host) => String(host)) : [],
    uniqueHostCount: Number.isFinite(Number(aggregate.uniqueHostCount)) ? Number(aggregate.uniqueHostCount) : 0,
    totalSetCookies: Number.isFinite(Number(aggregate.totalSetCookies)) ? Number(aggregate.totalSetCookies) : 0,
    totalSentCookies: Number.isFinite(Number(aggregate.totalSentCookies)) ? Number(aggregate.totalSentCookies) : 0,
    totalRequestHeaders: Number.isFinite(Number(aggregate.totalRequestHeaders))
      ? Number(aggregate.totalRequestHeaders)
      : 0,
    totalResponseHeaders: Number.isFinite(Number(aggregate.totalResponseHeaders))
      ? Number(aggregate.totalResponseHeaders)
      : 0,
    totalBodyBytesSampled: Number.isFinite(Number(aggregate.totalBodyBytesSampled))
      ? Number(aggregate.totalBodyBytesSampled)
      : 0,
    totalQueryParams: Number.isFinite(Number(aggregate.totalQueryParams)) ? Number(aggregate.totalQueryParams) : 0,
    queryParamKeys: Array.isArray(aggregate.queryParamKeys)
      ? aggregate.queryParamKeys.map((key) => String(key))
      : [],
    finalCookieJarSize: Number.isFinite(Number(aggregate.finalCookieJarSize))
      ? Number(aggregate.finalCookieJarSize)
      : 0
  };
}

function normalizeBrowserObservation(browserObservation) {
  if (!browserObservation || typeof browserObservation !== "object") {
    return null;
  }

  return {
    available: Boolean(browserObservation.available),
    used: Boolean(browserObservation.used),
    engine: String(browserObservation.engine || "").trim(),
    packageName: String(browserObservation.packageName || "").trim(),
    executablePath: String(browserObservation.executablePath || "").trim(),
    startedAt: String(browserObservation.startedAt || "").trim(),
    completedAt: String(browserObservation.completedAt || "").trim(),
    requestedUrl: String(browserObservation.requestedUrl || "").trim(),
    finalUrl: String(browserObservation.finalUrl || "").trim(),
    committedUrl: String(browserObservation.committedUrl || "").trim(),
    finalStatusCode: normalizeStatusCode(browserObservation.finalStatusCode),
    postLoadNavigationDetected: Boolean(browserObservation.postLoadNavigationDetected),
    signals: normalizeStringList(browserObservation.signals),
    artifacts: normalizeStringList(browserObservation.artifacts)
  };
}

function normalizePairCollection(entries) {
  if (!Array.isArray(entries)) {
    return [];
  }

  return entries
    .map((entry) => ({
      key: String(entry?.key || "").trim(),
      value: String(entry?.value || "")
    }))
    .filter((entry) => entry.key);
}

function normalizeHeaderCollection(headers) {
  if (!headers || typeof headers !== "object") {
    return [];
  }

  return Object.entries(headers)
    .map(([key, value]) => ({
      key: String(key || "").trim(),
      value: String(value ?? "")
    }))
    .filter((entry) => entry.key);
}

function normalizeCookieCollection(cookies) {
  if (!Array.isArray(cookies)) {
    return [];
  }

  return cookies.map((cookie) => ({
    name: String(cookie?.name || "Unnamed cookie"),
    value: String(cookie?.value || ""),
    domain: String(cookie?.domain || "host-only"),
    path: String(cookie?.path || "/"),
    secure: Boolean(cookie?.secure),
    httpOnly: Boolean(cookie?.httpOnly),
    sameSite: String(cookie?.sameSite || "").trim(),
    expiresAt: cookie?.expiresAt ? String(cookie.expiresAt) : "",
    raw: String(cookie?.raw || "").trim()
  }));
}

function normalizeStringList(items) {
  return Array.isArray(items) ? items.map((item) => String(item)).filter(Boolean) : [];
}

function buildFlowGraph(trace, redirects, latestObservedUrl, fetchFinalUrl) {
  const nodes = [];
  const edges = [];
  const addRole = (node, role) => {
    if (node && role && !node.roles.includes(role)) {
      node.roles.push(role);
    }
  };
  const findNodeByUrl = (url) => {
    const normalizedUrl = String(url || "").trim();
    if (!normalizedUrl) {
      return null;
    }
    return nodes.find((node) => node.url === normalizedUrl) || null;
  };

  const pushNode = (url, role) => {
    const normalizedUrl = String(url || "").trim();
    if (!normalizedUrl) {
      return null;
    }

    const previousNode = nodes[nodes.length - 1];
    if (previousNode && previousNode.url === normalizedUrl) {
      if (role && !previousNode.roles.includes(role)) {
        previousNode.roles.push(role);
      }
      return previousNode;
    }

    const details = describeUrl(normalizedUrl);
    const node = {
      id: `node-${nodes.length + 1}`,
      url: normalizedUrl,
      roles: role ? [role] : [],
      title: details.host || details.scheme || "destination",
      subtitle: details.pathname || details.search || normalizedUrl,
      meta:
        details.queryParams.length > 0
          ? `${details.queryParams.length} query parameter${details.queryParams.length === 1 ? "" : "s"}`
          : hasNonHttpScheme(normalizedUrl)
            ? "App or custom-scheme target"
            : "No query parameters"
    };

    nodes.push(node);
    return node;
  };

  let previousNode = pushNode(trace?.inputUrl || latestObservedUrl || fetchFinalUrl, "Start");

  for (const redirect of redirects) {
    const nextNode = pushNode(redirect.target || redirect.source, "Observed step");
    if (!previousNode || !nextNode) {
      previousNode = nextNode || previousNode;
      continue;
    }

    edges.push({
      from: previousNode.id,
      to: nextNode.id,
      label: buildEdgeLabel(redirect)
    });
    previousNode = nextNode;
  }

  let fetchFinalNode = findNodeByUrl(fetchFinalUrl);
  if (fetchFinalNode) {
    addRole(fetchFinalNode, "Fetch final");
  } else {
    fetchFinalNode = pushNode(fetchFinalUrl, "Fetch final");
    if (previousNode && fetchFinalNode && previousNode.id !== fetchFinalNode.id) {
      edges.push({
        from: previousNode.id,
        to: fetchFinalNode.id,
        label: "Fetch final destination"
      });
      previousNode = fetchFinalNode;
    } else if (!previousNode && fetchFinalNode) {
      previousNode = fetchFinalNode;
    }
  }

  let latestNode = findNodeByUrl(latestObservedUrl);
  if (latestNode) {
    addRole(latestNode, "Latest observed");
  } else {
    latestNode = pushNode(latestObservedUrl, "Latest observed");
  }
  if (previousNode && latestNode && previousNode.id !== latestNode.id) {
    edges.push({
      from: previousNode.id,
      to: latestNode.id,
      label: "Latest observed destination"
    });
    previousNode = latestNode;
  }

  return { nodes, edges };
}

function buildEdgeLabel(redirect) {
  const status = redirect.status ? String(redirect.status) : "";
  return [status, redirect.mechanism].filter(Boolean).join(" • ");
}

function buildExportFilenameBase(trace, model) {
  const label = slugify(model.label || trace?.label || "deep-link-trace");
  const dateStamp = new Date(model.exportedAt).toISOString().slice(0, 10);
  return `${label}-${dateStamp}`;
}

async function renderBinaryExport(model, format, capability, filenameBase) {
  const browser = await capability.puppeteer.launch({
    headless: true,
    executablePath: capability.executablePath || undefined,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-background-networking",
      "--disable-background-timer-throttling"
    ]
  });

  try {
    const page = await browser.newPage();

    if (format === "pdf") {
      await page.setViewport({ width: 1280, height: 1600, deviceScaleFactor: 1.5 });
      await page.setContent(buildReportHtml(model), { waitUntil: "load" });
      const body = await page.pdf({
        format: "A4",
        printBackground: true,
        margin: {
          top: "16mm",
          right: "12mm",
          bottom: "16mm",
          left: "12mm"
        }
      });
      return {
        filename: `${filenameBase}.pdf`,
        contentType: "application/pdf",
        body
      };
    }

    const viewport = computeFlowViewport(model.flow.nodes.length);
    await page.setViewport({
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 2
    });
    await page.setContent(buildFlowHtml(model), { waitUntil: "load" });
    const body = await page.screenshot({
      type: format === "jpeg" ? "jpeg" : "png",
      quality: format === "jpeg" ? 92 : undefined,
      fullPage: true
    });

    return {
      filename: `${filenameBase}.${format === "jpeg" ? "jpg" : "png"}`,
      contentType: format === "jpeg" ? "image/jpeg" : "image/png",
      body
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

function computeFlowViewport(nodeCount) {
  return {
    width: 1500,
    height: Math.max(900, 220 + nodeCount * 220)
  };
}

function buildReportHtml(model) {
  const redirectRows = model.redirects.length
    ? model.redirects
        .map(
          (redirect) => `
            <tr>
              <td>${escapeHtml(String(redirect.step))}</td>
              <td>${escapeHtml(redirect.status || "n/a")}</td>
              <td>${escapeHtml(redirect.mechanism)}</td>
              <td>${renderReportUrl(redirect.source)}</td>
              <td>${renderReportUrl(redirect.target)}</td>
            </tr>
          `
        )
        .join("")
    : `<tr><td colspan="5">No redirect-style continuation was recorded.</td></tr>`;

  const querySections = model.queryGroups.length
    ? model.queryGroups
        .map(
          (group) => `
            <section class="group-card">
              <div class="group-head">
                <div>
                  <h3>${escapeHtml(group.label)}</h3>
                  <p>${group.url ? renderReportUrl(group.url) : "No URL captured"}</p>
                </div>
                <span class="count-pill">${escapeHtml(String(group.entries.length))} values</span>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Value</th>
                  </tr>
                </thead>
                <tbody>
                  ${group.entries
                    .map(
                      (entry) => `
                        <tr>
                          <td>${escapeHtml(entry.key)}</td>
                          <td class="mono-cell">${renderReportTextWithLinks(entry.value)}</td>
                        </tr>
                      `
                    )
                    .join("")}
                </tbody>
              </table>
            </section>
          `
        )
        .join("")
    : `<p class="empty-copy">No important query parameter groups were captured.</p>`;

  const cookieRows = model.cookieUpdates.length
    ? model.cookieUpdates
        .map(
          (cookie) => `
            <tr>
              <td>${escapeHtml(String(cookie.step))}</td>
              <td>${escapeHtml(cookie.name)}</td>
              <td>${escapeHtml(cookie.domain)}</td>
              <td>${escapeHtml(cookie.path)}</td>
              <td class="mono-cell">${renderReportTextWithLinks(clipText(cookie.value || "(empty)", 120))}</td>
              <td>${renderReportUrl(cookie.target)}</td>
            </tr>
          `
        )
        .join("")
    : `<tr><td colspan="6">No response cookie updates were captured.</td></tr>`;

  const traceOverviewCards = [
    renderAppendixMetricCard("Redirect or continuation steps", escapeHtml(String(model.totals.redirects))),
    renderAppendixMetricCard("Query parameter values exported", escapeHtml(String(model.totals.queryValues))),
    renderAppendixMetricCard("Cookie updates exported", escapeHtml(String(model.totals.cookieUpdates))),
    renderAppendixMetricCard("Trace mode", escapeHtml(model.mode)),
    renderAppendixMetricCard("Journey events exported", escapeHtml(String(model.totals.fullJourneyEvents))),
    renderAppendixMetricCard(
      "Browser observer events exported",
      escapeHtml(String(model.totals.browserObserverEvents))
    )
  ].join("");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>${escapeHtml(model.label)} export</title>
    <style>
      :root {
        --ink: #10202d;
        --ink-soft: #536575;
        --line: #d6e0e8;
        --panel: #f8fbfd;
        --panel-strong: #edf5f8;
        --accent: #197f73;
        --accent-soft: #dbf5f1;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: "Avenir Next", "Segoe UI", sans-serif;
        color: var(--ink);
        background: white;
      }
      main {
        width: min(1100px, calc(100% - 32px));
        margin: 0 auto;
        padding: 28px 0 40px;
      }
      header {
        border: 1px solid var(--line);
        border-radius: 22px;
        padding: 24px;
        background: linear-gradient(180deg, #f9fcfd, #eff6f8);
      }
      h1, h2, h3, p { margin: 0; }
      h1 { font-size: 28px; line-height: 1.1; }
      h2 { font-size: 18px; margin-bottom: 10px; }
      h3 { font-size: 15px; line-height: 1.25; }
      p, li, td, th { font-size: 13px; line-height: 1.6; }
      section { margin-top: 22px; }
      .eyebrow {
        color: var(--accent);
        font-size: 11px;
        letter-spacing: 0.04em;
        font-weight: 700;
        text-transform: uppercase;
        margin-bottom: 6px;
      }
      .lede {
        margin-top: 10px;
        max-width: 78ch;
        color: var(--ink-soft);
      }
      .meta-grid, .card-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 14px;
        margin-top: 16px;
      }
      .meta-card, .summary-card, .group-card {
        border: 1px solid var(--line);
        border-radius: 18px;
        padding: 14px 16px;
        background: white;
      }
      .summary-card {
        background: var(--panel);
      }
      .card-label {
        display: block;
        color: var(--ink-soft);
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.03em;
        text-transform: uppercase;
        margin-bottom: 6px;
      }
      .card-value {
        font-size: 14px;
        font-weight: 600;
        line-height: 1.45;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 12px;
      }
      th, td {
        padding: 10px 12px;
        border-top: 1px solid var(--line);
        vertical-align: top;
        text-align: left;
      }
      th {
        color: var(--ink-soft);
        font-size: 11px;
        letter-spacing: 0.03em;
        text-transform: uppercase;
      }
      .mono-cell, .mono-inline {
        font-family: "SFMono-Regular", "Menlo", "Consolas", monospace;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      .group-head {
        display: flex;
        justify-content: space-between;
        gap: 16px;
        align-items: flex-start;
        flex-wrap: wrap;
      }
      .count-pill {
        display: inline-flex;
        align-items: center;
        min-height: 28px;
        padding: 4px 10px;
        border-radius: 999px;
        background: var(--accent-soft);
        color: var(--accent);
        font-size: 11px;
        font-weight: 700;
      }
      a {
        color: var(--accent);
        text-decoration: underline;
        text-decoration-thickness: 0.08em;
        text-underline-offset: 0.18em;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      .empty-copy {
        color: var(--ink-soft);
      }
      .appendix-stack {
        display: grid;
        gap: 18px;
      }
      .event-card {
        border: 1px solid var(--line);
        border-radius: 20px;
        padding: 16px;
        background: white;
      }
      .detail-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
        gap: 14px;
        margin-top: 14px;
      }
      .detail-card {
        border: 1px solid var(--line);
        border-radius: 16px;
        padding: 14px;
        background: var(--panel);
      }
      .detail-card h4 {
        margin: 0 0 10px;
        font-size: 13px;
        line-height: 1.35;
      }
      .detail-card p {
        margin: 0;
        color: var(--ink-soft);
      }
      .detail-card p + p,
      .detail-card table,
      .detail-card pre,
      .detail-card ul {
        margin-top: 10px;
      }
      .detail-card pre {
        margin: 0;
      }
      .bullet-list {
        margin: 0;
        padding-left: 18px;
      }
      .bullet-list li + li {
        margin-top: 6px;
      }
      .code-block {
        border: 1px solid var(--line);
        border-radius: 16px;
        padding: 12px 14px;
        background: #0f1e2b;
        color: #eef7fb;
        font-size: 12px;
        line-height: 1.55;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      .raw-json {
        margin-top: 14px;
        max-height: none;
      }
    </style>
  </head>
  <body>
    <main>
      <header>
        <div class="eyebrow">Full Deep Link Export</div>
        <h1>${escapeHtml(model.label)}</h1>
        <p class="lede">${renderReportTextWithLinks(model.summary)}</p>
        <div class="meta-grid">
          <div class="meta-card">
            <span class="card-label">Starting URL</span>
            <div class="card-value mono-inline">${renderReportUrl(model.inputUrl)}</div>
          </div>
          <div class="meta-card">
            <span class="card-label">Latest observed destination</span>
            <div class="card-value mono-inline">${renderReportUrl(model.latestObservedUrl)}</div>
          </div>
          <div class="meta-card">
            <span class="card-label">Committed browser URL</span>
            <div class="card-value mono-inline">${renderReportUrl(model.committedBrowserUrl || "Not captured")}</div>
          </div>
          <div class="meta-card">
            <span class="card-label">Fetch final destination</span>
            <div class="card-value mono-inline">${renderReportUrl(model.fetchFinalUrl || "Not captured")}</div>
          </div>
        </div>
      </header>

      <section>
        <h2>Important trace facts</h2>
        <div class="card-grid">${traceOverviewCards}</div>
      </section>

      <section>
        <h2>URL redirections and continuation</h2>
        <table>
          <thead>
            <tr>
              <th>Step</th>
              <th>Status</th>
              <th>Mechanism</th>
              <th>From</th>
              <th>To</th>
            </tr>
          </thead>
          <tbody>${redirectRows}</tbody>
        </table>
      </section>

      <section>
        <h2>Query parameter information</h2>
        ${querySections}
      </section>

      <section>
        <h2>Cookie updates</h2>
        <table>
          <thead>
            <tr>
              <th>Step</th>
              <th>Cookie</th>
              <th>Domain</th>
              <th>Path</th>
              <th>Value</th>
              <th>Observed on</th>
            </tr>
          </thead>
          <tbody>${cookieRows}</tbody>
        </table>
      </section>

      ${renderRequestProfileSection(model.requestProfile)}
      ${renderAggregateSection(model.aggregate)}
      ${renderStringListSection("Detected signals", model.signals, "No special signals were captured.")}
      ${renderStringListSection("Trace artifacts", model.artifacts, "No extra artifacts were captured.")}
      ${renderCookieJarSection("Tracer session cookie jar", model.sessionCookies, "No tracer session cookies were captured.")}
      ${renderCookieJarSection("Browser session cookie jar", model.browserSessionCookies, "No browser session cookies were captured.")}
      ${renderBrowserObservationSection(model.browserObservationSummary)}
      ${renderEventAppendixSection("Full journey technical appendix", model.fullJourneyEvents, "No journey events were captured.")}
      ${renderEventAppendixSection("Browser observer event log", model.browserObserverEvents, "No browser observer events were captured.")}

      <section>
        <h2>Raw trace payload</h2>
        <p class="empty-copy">This appendix contains the full stored trace JSON captured by the auditor.</p>
        <pre class="code-block raw-json">${escapeHtml(model.rawTraceJson)}</pre>
      </section>
    </main>
  </body>
</html>`;
}

function buildWordHtml(model) {
  return buildReportHtml(model).replace(
    "<html lang=\"en\">",
    "<html lang=\"en\" xmlns:o=\"urn:schemas-microsoft-com:office:office\" xmlns:w=\"urn:schemas-microsoft-com:office:word\">"
  );
}

function buildFlowHtml(model) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>${escapeHtml(model.label)} flow</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: "Avenir Next", "Segoe UI", sans-serif;
        background: linear-gradient(180deg, #08121b, #0d1a24);
        color: white;
      }
      main {
        padding: 32px;
      }
      .frame {
        border-radius: 26px;
        border: 1px solid rgba(188, 213, 229, 0.12);
        background: linear-gradient(180deg, rgba(11, 21, 31, 0.98), rgba(16, 30, 42, 0.96));
        padding: 24px;
      }
      h1, p { margin: 0; }
      .eyebrow {
        color: #8feade;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      h1 {
        margin-top: 8px;
        font-size: 28px;
        line-height: 1.12;
      }
      p {
        margin-top: 8px;
        color: #c9d8e3;
        font-size: 15px;
        line-height: 1.6;
      }
      .svg-wrap {
        margin-top: 24px;
        overflow: hidden;
        border-radius: 22px;
        border: 1px solid rgba(188, 213, 229, 0.1);
        background: rgba(255, 255, 255, 0.02);
      }
      .support-grid {
        margin-top: 18px;
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 12px;
      }
      .support-card {
        border-radius: 18px;
        border: 1px solid rgba(188, 213, 229, 0.12);
        background: rgba(255, 255, 255, 0.03);
        padding: 14px 16px;
      }
      .support-label {
        display: block;
        color: #8feade;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        margin-bottom: 6px;
      }
      .support-value {
        color: #f4fbff;
        font-size: 14px;
        line-height: 1.55;
        overflow-wrap: anywhere;
        word-break: break-word;
      }
      svg {
        display: block;
        width: 100%;
        height: auto;
      }
    </style>
  </head>
  <body>
    <main>
      <section class="frame">
        <div class="eyebrow">Navigational hierarchy export</div>
        <h1>${escapeHtml(model.label)}</h1>
        <p>This flow highlights the journey hierarchy first, then surfaces the most important supporting details below it.</p>
        <div class="svg-wrap">${buildFlowSvg(model)}</div>
        <div class="support-grid">
          <article class="support-card">
            <span class="support-label">Starting URL</span>
            <div class="support-value">${renderReportUrl(model.inputUrl)}</div>
          </article>
          <article class="support-card">
            <span class="support-label">Latest observed destination</span>
            <div class="support-value">${renderReportUrl(model.latestObservedUrl)}</div>
          </article>
          <article class="support-card">
            <span class="support-label">Redirect or continuation steps</span>
            <div class="support-value">${escapeHtml(String(model.totals.redirects))}</div>
          </article>
          <article class="support-card">
            <span class="support-label">Cookie updates</span>
            <div class="support-value">${escapeHtml(String(model.totals.cookieUpdates))}</div>
          </article>
        </div>
      </section>
    </main>
  </body>
</html>`;
}

function buildFlowSvg(model) {
  const nodes = model.flow.nodes.length
    ? model.flow.nodes
    : [
        {
          id: "node-1",
          url: model.inputUrl || "",
          roles: ["Start"],
          title: "No navigational steps captured",
          subtitle: model.inputUrl || "No URL captured",
          meta: "Single observed destination"
        }
      ];

  const width = 1380;
  const paddingX = 120;
  const paddingY = 70;
  const nodeWidth = 920;
  const nodeHeight = 118;
  const gutter = 96;
  const totalHeight =
    paddingY * 2 + nodes.length * nodeHeight + Math.max(0, nodes.length - 1) * gutter;
  const centerX = width / 2;
  const nodeX = centerX - nodeWidth / 2;

  const nodeMarkup = nodes
    .map((node, index) => {
      const y = paddingY + index * (nodeHeight + gutter);
      const hostLine = escapeXml(clipText(node.title, 64));
      const pathLine = escapeXml(clipText(node.subtitle, 86));
      const metaLine = escapeXml(
        clipText([node.roles.join(" • "), node.meta].filter(Boolean).join(" • "), 96)
      );
      return `
        <g transform="translate(${nodeX}, ${y})">
          <rect width="${nodeWidth}" height="${nodeHeight}" rx="26" fill="url(#nodeFill)" stroke="rgba(188,213,229,0.18)" />
          <text x="36" y="34" font-size="15" fill="#8feade" font-weight="700">${escapeXml(`Step ${index + 1}`)}</text>
          <text x="36" y="62" font-size="30" fill="#f4fbff" font-weight="700">${hostLine}</text>
          <text x="36" y="84" font-size="16" fill="#d5e4ef">${pathLine}</text>
          <text x="36" y="104" font-size="14" fill="#9fb3c2">${metaLine}</text>
        </g>
      `;
    })
    .join("");

  const edgeMarkup = nodes
    .slice(0, -1)
    .map((node, index) => {
      const edge = model.flow.edges[index] || { label: "Observed continuation" };
      const startY = paddingY + index * (nodeHeight + gutter) + nodeHeight;
      const endY = paddingY + (index + 1) * (nodeHeight + gutter);
      const labelY = startY + gutter / 2 - 10;
      return `
        <g>
          <line x1="${centerX}" y1="${startY + 6}" x2="${centerX}" y2="${endY - 18}" stroke="#6fdacc" stroke-width="4" marker-end="url(#arrow)" />
          <rect x="${centerX - 210}" y="${labelY - 18}" width="420" height="36" rx="18" fill="rgba(9, 19, 28, 0.92)" stroke="rgba(188,213,229,0.14)" />
          <text x="${centerX}" y="${labelY + 5}" text-anchor="middle" font-size="14" fill="#f3f8fc" font-weight="600">${escapeXml(
            clipText(edge.label || "Observed continuation", 54)
          )}</text>
        </g>
      `;
    })
    .join("");

  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}" role="img" aria-label="Deep link functional flow">
      <defs>
        <linearGradient id="nodeFill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stop-color="#11202e" />
          <stop offset="100%" stop-color="#162939" />
        </linearGradient>
        <marker id="arrow" markerWidth="12" markerHeight="12" refX="8" refY="6" orient="auto">
          <path d="M0,0 L12,6 L0,12 z" fill="#6fdacc" />
        </marker>
      </defs>
      <rect width="${width}" height="${totalHeight}" fill="#0b1620" />
      ${edgeMarkup}
      ${nodeMarkup}
    </svg>
  `;
}

function renderAppendixMetricCard(label, valueHtml) {
  return `
    <article class="summary-card">
      <span class="card-label">${escapeHtml(label)}</span>
      <div class="card-value">${valueHtml || "Not captured"}</div>
    </article>
  `;
}

function renderRequestProfileSection(profile) {
  if (!profile) {
    return "";
  }

  return `
    <section>
      <h2>Request profile used for the trace</h2>
      <div class="detail-grid">
        ${renderDetailCard(
          "Profile overview",
          renderKeyValueTable([
            ["Profile id", escapeHtml(profile.id || "Not captured")],
            ["Profile label", escapeHtml(profile.label || "Not captured")],
            ["User-Agent", renderReportTextWithLinks(profile.userAgent || "Not captured")]
          ])
        )}
        ${renderDetailCard(
          "Default request headers",
          renderNameValueTable(profile.defaultHeaders, "No default headers were captured.")
        )}
      </div>
    </section>
  `;
}

function renderAggregateSection(aggregate) {
  if (!aggregate) {
    return "";
  }

  return `
    <section>
      <h2>Aggregate trace metrics</h2>
      <div class="card-grid">
        ${renderAppendixMetricCard("Observed hosts", escapeHtml(String(aggregate.uniqueHostCount)))}
        ${renderAppendixMetricCard("Request headers captured", escapeHtml(String(aggregate.totalRequestHeaders)))}
        ${renderAppendixMetricCard("Response headers captured", escapeHtml(String(aggregate.totalResponseHeaders)))}
        ${renderAppendixMetricCard("Sent cookies captured", escapeHtml(String(aggregate.totalSentCookies)))}
        ${renderAppendixMetricCard("Set-Cookie updates", escapeHtml(String(aggregate.totalSetCookies)))}
        ${renderAppendixMetricCard("Body bytes sampled", escapeHtml(String(aggregate.totalBodyBytesSampled)))}
        ${renderAppendixMetricCard("Query parameter count", escapeHtml(String(aggregate.totalQueryParams)))}
        ${renderAppendixMetricCard("Final cookie jar size", escapeHtml(String(aggregate.finalCookieJarSize)))}
      </div>
      ${aggregate.uniqueHosts.length
        ? renderDetailCard(
            "Observed hosts",
            renderStringBulletList(aggregate.uniqueHosts, "No hosts were captured.")
          )
        : ""}
      ${aggregate.queryParamKeys.length
        ? renderDetailCard(
            "Observed query parameter keys",
            renderStringBulletList(aggregate.queryParamKeys, "No query parameter keys were captured.")
          )
        : ""}
    </section>
  `;
}

function renderStringListSection(title, items, emptyMessage) {
  if (!items.length) {
    return `
      <section>
        <h2>${escapeHtml(title)}</h2>
        <p class="empty-copy">${escapeHtml(emptyMessage)}</p>
      </section>
    `;
  }

  return `
    <section>
      <h2>${escapeHtml(title)}</h2>
      ${renderDetailCard(title, renderStringBulletList(items, emptyMessage))}
    </section>
  `;
}

function renderCookieJarSection(title, cookies, emptyMessage) {
  return `
    <section>
      <h2>${escapeHtml(title)}</h2>
      ${cookies.length
        ? renderDetailCard(title, renderCookieTable(cookies, "No cookies were captured."))
        : `<p class="empty-copy">${escapeHtml(emptyMessage)}</p>`}
    </section>
  `;
}

function renderBrowserObservationSection(summary) {
  if (!summary) {
    return "";
  }

  return `
    <section>
      <h2>Browser observation summary</h2>
      <div class="detail-grid">
        ${renderDetailCard(
          "Browser observer",
          renderKeyValueTable([
            ["Available", escapeHtml(summary.available ? "Yes" : "No")],
            ["Used", escapeHtml(summary.used ? "Yes" : "No")],
            ["Engine", escapeHtml(summary.engine || "Not captured")],
            ["Package", escapeHtml(summary.packageName || "Not captured")],
            ["Executable", renderReportTextWithLinks(summary.executablePath || "Not captured")],
            ["Started", escapeHtml(summary.startedAt || "Not captured")],
            ["Completed", escapeHtml(summary.completedAt || "Not captured")],
            ["Requested URL", renderReportUrl(summary.requestedUrl || "Not captured")],
            ["Final URL", renderReportUrl(summary.finalUrl || "Not captured")],
            ["Committed URL", renderReportUrl(summary.committedUrl || "Not captured")],
            ["Final status", escapeHtml(summary.finalStatusCode || "Not captured")],
            ["Post-load navigation detected", escapeHtml(summary.postLoadNavigationDetected ? "Yes" : "No")]
          ])
        )}
        ${renderDetailCard(
          "Browser observer signals",
          renderStringBulletList(summary.signals, "No browser observer signals were captured.")
        )}
        ${renderDetailCard(
          "Browser observer artifacts",
          renderStringBulletList(summary.artifacts, "No browser observer artifacts were captured.")
        )}
      </div>
    </section>
  `;
}

function renderEventAppendixSection(title, events, emptyMessage) {
  return `
    <section>
      <h2>${escapeHtml(title)}</h2>
      ${
        events.length
          ? `<div class="appendix-stack">${events.map((event) => renderEventCard(event)).join("")}</div>`
          : `<p class="empty-copy">${escapeHtml(emptyMessage)}</p>`
      }
    </section>
  `;
}

function renderEventCard(event) {
  let summaryCards = [
    renderAppendixMetricCard("Observed by", escapeHtml(event.observedBy || "Not captured")),
    renderAppendixMetricCard("Status", escapeHtml(event.status || "Not captured")),
    renderAppendixMetricCard("Mechanism", escapeHtml(event.mechanism || "Not captured")),
    renderAppendixMetricCard("Source", renderReportUrl(event.source || "Not captured")),
    renderAppendixMetricCard("Target", renderReportUrl(event.target || "Not captured"))
  ].join("");

  if (event.durationMs !== null) {
    summaryCards += renderAppendixMetricCard("Duration (ms)", escapeHtml(String(event.durationMs)));
  }

  const notesBlock = event.notes
    ? renderDetailCard("Notes", `<p>${renderReportTextWithLinks(event.notes)}</p>`)
    : "";
  const evidenceBlock = event.evidence.length
    ? renderDetailCard("Evidence", renderStringBulletList(event.evidence, "No evidence strings were captured."))
    : "";

  return `
    <article class="event-card">
      <div class="group-head">
        <div>
          <h3>Step ${escapeHtml(String(event.step))}: ${escapeHtml(event.title || "Observed step")}</h3>
          <p>${renderReportTextWithLinks(event.kind || event.mechanism || "")}</p>
        </div>
        <span class="count-pill">${escapeHtml(event.observedBy || "fetch")}</span>
      </div>
      <div class="card-grid">${summaryCards}</div>
      ${notesBlock}
      ${evidenceBlock}
      <div class="detail-grid">
        ${renderDetailCard(
          "Request overview",
          renderKeyValueTable([
            ["Method", escapeHtml(event.request.method || "Not captured")],
            ["URL", renderReportUrl(event.request.url || "Not captured")],
            ["Scheme", escapeHtml(event.request.scheme || "Not captured")],
            ["Host", escapeHtml(event.request.host || "Not captured")],
            ["Origin", renderReportTextWithLinks(event.request.origin || "Not captured")],
            ["Path", escapeHtml(event.request.pathname || "Not captured")],
            ["Search", escapeHtml(event.request.search || "Not captured")],
            ["Hash", escapeHtml(event.request.hash || "Not captured")],
            ["Header count", escapeHtml(String(event.request.headerCount || 0))],
            ["Cookie header", renderReportTextWithLinks(event.request.cookieHeader || "Not captured")]
          ])
        )}
        ${renderDetailCard(
          "Response overview",
          renderKeyValueTable([
            ["Status code", escapeHtml(event.response.statusCode || "Not captured")],
            ["Status text", escapeHtml(event.response.statusText || "Not captured")],
            ["Content-Type", escapeHtml(event.response.contentType || "Not captured")],
            ["Content-Length", escapeHtml(String(event.response.contentLength ?? "Not captured"))],
            ["Location header", renderReportUrl(event.response.locationHeader || "Not captured")],
            ["Resolved location", renderReportUrl(event.response.resolvedLocation || "Not captured")],
            ["Header count", escapeHtml(String(event.response.headerCount || 0))],
            ["Body bytes sampled", escapeHtml(String(event.response.bodyBytesSampled || 0))],
            [
              "Body preview truncated",
              escapeHtml(event.response.bodyPreviewTruncated ? "Yes" : "No")
            ]
          ])
        )}
        ${renderDetailCard(
          "Navigation clues",
          renderKeyValueTable([
            ["Resolved target", renderReportUrl(event.navigation.resolvedTarget || "Not captured")],
            ["Meta refresh target", renderReportUrl(event.navigation.metaRefreshTarget || "Not captured")],
            ["JavaScript target", renderReportUrl(event.navigation.scriptTarget || "Not captured")],
            ["Intent fallback", renderReportUrl(event.navigation.intentFallbackUrl || "Not captured")],
            [
              "App link targets",
              event.navigation.appLinkTargets.length
                ? event.navigation.appLinkTargets.map((item) => renderReportUrl(item)).join("<br>")
                : "Not captured"
            ]
          ])
        )}
        ${renderDetailCard(
          "Request query parameters",
          renderPairTable(event.request.queryParams, "No request query parameters were captured.")
        )}
        ${renderDetailCard(
          "Target query parameters",
          renderPairTable(event.navigation.targetQueryParams, "No target query parameters were captured.")
        )}
        ${renderDetailCard(
          "Request headers",
          renderNameValueTable(event.request.headers, "No request headers were captured.")
        )}
        ${renderDetailCard(
          "Cookies sent with request",
          renderCookieTable(event.request.cookiesSent, "No request cookies were captured.")
        )}
        ${renderDetailCard(
          "Response headers",
          renderNameValueTable(event.response.headers, "No response headers were captured.")
        )}
        ${renderDetailCard(
          "Set-Cookie header values",
          renderStringBulletList(event.response.setCookieHeaders, "No raw Set-Cookie headers were captured.")
        )}
        ${renderDetailCard(
          "Cookies set by response",
          renderCookieTable(event.response.setCookies, "No response cookies were captured.")
        )}
      </div>
      ${
        event.request.payloadPreview
          ? renderDetailCard(
              "Request payload preview",
              `<pre class="code-block">${escapeHtml(event.request.payloadPreview)}</pre>`
            )
          : ""
      }
      ${
        event.response.bodyPreview
          ? renderDetailCard(
              "Response payload preview",
              `<pre class="code-block">${escapeHtml(event.response.bodyPreview)}</pre>`
            )
          : ""
      }
    </article>
  `;
}

function renderDetailCard(title, bodyHtml) {
  return `
    <article class="detail-card">
      <h4>${escapeHtml(title)}</h4>
      ${bodyHtml}
    </article>
  `;
}

function renderKeyValueTable(rows) {
  return `
    <table>
      <tbody>
        ${rows
          .map(
            ([label, value]) => `
              <tr>
                <th>${escapeHtml(label)}</th>
                <td>${value || "Not captured"}</td>
              </tr>
            `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function renderNameValueTable(entries, emptyMessage) {
  if (!entries.length) {
    return `<p class="empty-copy">${escapeHtml(emptyMessage)}</p>`;
  }

  return `
    <table>
      <thead>
        <tr>
          <th>Name</th>
          <th>Value</th>
        </tr>
      </thead>
      <tbody>
        ${entries
          .map(
            (entry) => `
              <tr>
                <td>${escapeHtml(entry.key)}</td>
                <td class="mono-cell">${renderReportTextWithLinks(entry.value)}</td>
              </tr>
            `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function renderPairTable(entries, emptyMessage) {
  if (!entries.length) {
    return `<p class="empty-copy">${escapeHtml(emptyMessage)}</p>`;
  }

  return `
    <table>
      <thead>
        <tr>
          <th>Key</th>
          <th>Value</th>
        </tr>
      </thead>
      <tbody>
        ${entries
          .map(
            (entry) => `
              <tr>
                <td>${escapeHtml(entry.key)}</td>
                <td class="mono-cell">${renderReportTextWithLinks(entry.value)}</td>
              </tr>
            `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function renderCookieTable(cookies, emptyMessage) {
  if (!cookies.length) {
    return `<p class="empty-copy">${escapeHtml(emptyMessage)}</p>`;
  }

  return `
    <table>
      <thead>
        <tr>
          <th>Cookie</th>
          <th>Value</th>
          <th>Domain</th>
          <th>Path</th>
          <th>Flags</th>
          <th>Expires</th>
        </tr>
      </thead>
      <tbody>
        ${cookies
          .map((cookie) => {
            const flags = [
              cookie.secure ? "Secure" : "",
              cookie.httpOnly ? "HttpOnly" : "",
              cookie.sameSite ? `SameSite=${cookie.sameSite}` : ""
            ]
              .filter(Boolean)
              .join(", ");

            return `
              <tr>
                <td>${escapeHtml(cookie.name)}</td>
                <td class="mono-cell">${renderReportTextWithLinks(cookie.value || "(empty)")}</td>
                <td>${escapeHtml(cookie.domain || "host-only")}</td>
                <td>${escapeHtml(cookie.path || "/")}</td>
                <td>${escapeHtml(flags || "None")}</td>
                <td>${escapeHtml(cookie.expiresAt || "Session")}</td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function renderStringBulletList(items, emptyMessage) {
  if (!items.length) {
    return `<p class="empty-copy">${escapeHtml(emptyMessage)}</p>`;
  }

  return `
    <ul class="bullet-list">
      ${items.map((item) => `<li>${renderReportTextWithLinks(item)}</li>`).join("")}
    </ul>
  `;
}

function renderReportUrl(url) {
  const normalizedUrl = String(url || "").trim();
  if (!normalizedUrl) {
    return "Not captured";
  }

  const href = normalizeLink(normalizedUrl);
  if (!href) {
    return escapeHtml(normalizedUrl);
  }

  return `<a href="${escapeHtml(href)}">${escapeHtml(normalizedUrl)}</a>`;
}

function renderReportTextWithLinks(text) {
  return linkifyForHtml(text);
}

function linkifyForHtml(text) {
  const value = String(text || "");
  if (!value) {
    return "";
  }

  const pattern =
    /(?:https?:\/\/|intent:|itms-apps:\/\/|itms-services:\/\/|market:\/\/|android-app:\/\/|[a-z][a-z0-9+.-]*:\/\/)[^\s<>"']+/gi;

  let output = "";
  let cursor = 0;

  for (const match of value.matchAll(pattern)) {
    const matchedText = match[0];
    const index = match.index || 0;
    const { text: cleanText, trailing } = stripTrailingPunctuation(matchedText);
    output += escapeHtml(value.slice(cursor, index));
    output += renderReportUrl(cleanText);
    output += escapeHtml(trailing);
    cursor = index + matchedText.length;
  }

  output += escapeHtml(value.slice(cursor));
  return output;
}

function describeUrl(urlString) {
  try {
    const url = new URL(urlString);
    return {
      scheme: url.protocol.replace(":", ""),
      host: url.host || "",
      pathname: url.pathname || "/",
      queryParams: [...url.searchParams.entries()]
    };
  } catch (_error) {
    const schemeMatch = String(urlString || "").match(/^([a-z][a-z0-9+.-]*):/i);
    return {
      scheme: schemeMatch ? schemeMatch[1] : "",
      host: "",
      pathname: String(urlString || ""),
      queryParams: []
    };
  }
}

function normalizeLink(url) {
  const value = String(url || "").trim();
  if (!value) {
    return "";
  }

  const schemeMatch = value.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!schemeMatch) {
    return "";
  }

  const scheme = schemeMatch[1].toLowerCase();
  return ["javascript", "data", "vbscript", "file"].includes(scheme) ? "" : value;
}

function normalizeStatusCode(value) {
  const status = Number(value);
  return Number.isFinite(status) ? String(status) : String(value || "").trim();
}

function isRedirectStatus(status) {
  return ["301", "302", "303", "307", "308"].includes(String(status || ""));
}

function hasNonHttpScheme(url) {
  const schemeMatch = String(url || "").match(/^([a-z][a-z0-9+.-]*):/i);
  if (!schemeMatch) {
    return false;
  }
  const scheme = schemeMatch[1].toLowerCase();
  return scheme !== "http" && scheme !== "https";
}

function stripTrailingPunctuation(value) {
  let text = String(value || "");
  let trailing = "";

  while (/[.,!?]$/.test(text)) {
    trailing = text.slice(-1) + trailing;
    text = text.slice(0, -1);
  }

  return { text, trailing };
}

function slugify(value) {
  return String(value || "trace")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "trace";
}

function clipText(value, length) {
  const text = String(value || "");
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeXml(value) {
  return escapeHtml(value);
}

module.exports = {
  SUPPORTED_EXPORT_FORMATS,
  buildTraceExportModel,
  buildFlowSvg,
  buildReportHtml,
  exportTraceResult,
  getExportCapabilities,
  normalizeExportFormat
};

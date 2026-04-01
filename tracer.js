const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const {
  DEFAULT_BROWSER_OPTIONS,
  getBrowserObserverCapability,
  observeUrlInBrowser
} = require("./browser-observer");
const { evaluateUrlSemantics } = require("./semantic-rules");

const DEVICE_PROFILES = {
  ios: {
    label: "iOS Safari",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
  },
  android: {
    label: "Android Chrome",
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
  },
  desktop: {
    label: "Desktop Chrome",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
  }
};

const DEFAULT_OPTIONS = {
  maxHops: 12,
  maxClientHops: 4,
  requestTimeoutMs: 15000,
  maxBodyBytes: 262144,
  maxPreviewChars: 2400,
  traceMode: "hybrid",
  ...DEFAULT_BROWSER_OPTIONS
};

const TRACE_MODES = [
  {
    id: "hybrid",
    label: "Hybrid",
    description: "HTTP hops plus a browser observer for post-load navigation.",
    default: true
  },
  {
    id: "fetch",
    label: "Fetch only",
    description: "HTTP hops and static response analysis without a browser observer.",
    default: false
  }
];

async function traceBatch({ urls, deviceProfile = "ios", ...options }) {
  const traces = [];
  for (const inputUrl of urls) {
    traces.push(await traceUrl(inputUrl, { deviceProfile, ...options }));
  }
  return traces;
}

function getTraceCapabilities() {
  const browserCapability = getBrowserObserverCapability();
  return {
    browserObserver: {
      available: browserCapability.available,
      engine: browserCapability.engine,
      packageName: browserCapability.packageName,
      reason: browserCapability.reason || ""
    },
    traceModes: TRACE_MODES.map((mode) => ({
      ...mode,
      available: mode.id === "hybrid" ? true : true,
      default: Boolean(mode.default)
    }))
  };
}

async function traceUrl(inputUrl, options = {}) {
  const settings = {
    ...DEFAULT_OPTIONS,
    ...options
  };
  const requestedMode = normalizeTraceMode(settings.traceMode);
  const fetchTrace = await traceUrlViaFetch(inputUrl, settings);

  if (requestedMode !== "hybrid") {
    return {
      ...fetchTrace,
      journeyEvents: buildJourneyEvents(fetchTrace.events || [], []),
      execution: {
        requestedMode,
        usedMode: "fetch",
        browserObserverAvailable: getBrowserObserverCapability().available,
        browserObserverUsed: false
      },
      browserObservation: null
    };
  }

  const browserObservation = await runBrowserObservation(fetchTrace, settings);
  return mergeHybridTrace(fetchTrace, browserObservation, requestedMode);
}

async function traceUrlViaFetch(inputUrl, options = {}) {
  const settings = {
    ...DEFAULT_OPTIONS,
    ...options
  };
  const profileKey = settings.deviceProfile in DEVICE_PROFILES ? settings.deviceProfile : "ios";
  const profile = DEVICE_PROFILES[profileKey];
  const normalizedInputUrl = normalizeTraceUrl(inputUrl);
  const inputDetails = describeUrl(normalizedInputUrl);
  const detectedSignals = new Set();
  const artifacts = new Set();
  const events = [];
  const hostTrail = [];
  const visitedUrls = new Set();
  const cookieJar = [];
  const startedAt = new Date().toISOString();
  const requestProfile = {
    id: profileKey,
    label: profile.label,
    userAgent: profile.userAgent,
    defaultHeaders: buildRequestHeaders(profile.userAgent)
  };

  const inputSemantics = inferUrlSemantics(normalizedInputUrl);
  inputSemantics.signals.forEach((signal) => detectedSignals.add(signal));
  inputSemantics.artifacts.forEach((artifact) => artifacts.add(artifact));

  let currentUrl = normalizedInputUrl;
  let finalHop = null;
  let httpHopCount = 0;
  let clientHopCount = 0;
  let completedAt = startedAt;

  while (httpHopCount + clientHopCount <= settings.maxHops + settings.maxClientHops) {
    if (visitedUrls.has(currentUrl)) {
      const loopRequest = buildRequestSnapshot("GET", currentUrl, buildRequestHeaders(profile.userAgent), "");
      events.push({
        step: events.length + 1,
        kind: "error",
        title: "Redirect loop detected",
        source: currentUrl,
        target: currentUrl,
        statusCode: "loop",
        mechanism: "Loop Guard",
        notes: "Tracing stopped because the same URL was encountered more than once.",
        durationMs: 0,
        evidence: [`Repeated URL: ${currentUrl}`],
        request: loopRequest,
        response: createEmptyResponseSnapshot("loop"),
        navigation: createEmptyNavigationSnapshot()
      });
      detectedSignals.add("Redirect loop");
      finalHop = {
        url: currentUrl,
        statusCode: "loop",
        type: "error",
        host: safeUrlHost(currentUrl),
        details: describeUrl(currentUrl)
      };
      break;
    }

    visitedUrls.add(currentUrl);
    hostTrail.push(safeUrlHost(currentUrl));

    const currentUrlSemantics = inferUrlSemantics(currentUrl);
    currentUrlSemantics.signals.forEach((signal) => detectedSignals.add(signal));
    currentUrlSemantics.artifacts.forEach((artifact) => artifacts.add(artifact));

    const cookieHeader = buildCookieHeader(cookieJar, currentUrl);
    const requestHeaders = buildRequestHeaders(profile.userAgent, cookieHeader);
    const requestSnapshot = buildRequestSnapshot("GET", currentUrl, requestHeaders, cookieHeader);
    const requestStart = performance.now();

    let response;
    try {
      response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: requestHeaders,
        signal: AbortSignal.timeout(settings.requestTimeoutMs)
      });
    } catch (error) {
      const durationMs = Math.round(performance.now() - requestStart);
      completedAt = new Date().toISOString();
      detectedSignals.add("Fetch error");
      events.push({
        step: events.length + 1,
        kind: "error",
        title: "Request failed",
        source: currentUrl,
        target: currentUrl,
        statusCode: "fetch-error",
        mechanism: "Network Request",
        notes: readableFetchError(error),
        durationMs,
        evidence: [`User-Agent: ${profile.label}`],
        request: requestSnapshot,
        response: createEmptyResponseSnapshot(error.name || "fetch-error"),
        navigation: createEmptyNavigationSnapshot()
      });
      finalHop = {
        url: currentUrl,
        statusCode: "fetch-error",
        type: "error",
        host: safeUrlHost(currentUrl),
        details: describeUrl(currentUrl)
      };
      break;
    }

    completedAt = new Date().toISOString();
    const durationMs = Math.round(performance.now() - requestStart);
    const statusCode = response.status;
    const statusText = response.statusText || "";
    const contentType = response.headers.get("content-type") || "";
    const contentLength = response.headers.get("content-length");
    const locationHeader = response.headers.get("location");
    const resolvedLocation = locationHeader
      ? resolveTargetUrl(currentUrl, locationHeader)
      : null;
    const responseHeaders = headersToObject(response.headers);
    const setCookieHeaders = getSetCookieHeaders(response.headers);
    const parsedSetCookies = setCookieHeaders
      .map((header) => parseSetCookieHeader(header, currentUrl))
      .filter(Boolean);

    if (parsedSetCookies.length) {
      detectedSignals.add("Cookies issued by service");
      storeResponseCookies(cookieJar, parsedSetCookies, currentUrl);
      artifacts.add(
        `Cookies set on ${safeUrlHost(currentUrl)}: ${parsedSetCookies.map((cookie) => cookie.name).join(", ")}`
      );
    } else {
      pruneExpiredCookies(cookieJar);
    }

    const responseEvidence = [];
    if (contentType) {
      responseEvidence.push(`Content-Type: ${trimContentType(contentType)}`);
    }
    if (contentLength) {
      responseEvidence.push(`Content-Length: ${contentLength}`);
    }
    if (locationHeader) {
      responseEvidence.push(`Location: ${locationHeader}`);
    }
    if (parsedSetCookies.length) {
      responseEvidence.push(`Set-Cookie count: ${parsedSetCookies.length}`);
    }

    if (isRedirectStatus(statusCode) && resolvedLocation) {
      httpHopCount += 1;
      detectedSignals.add("HTTP redirect chain");
      if (isTrackerHop(currentUrl, resolvedLocation)) {
        detectedSignals.add("Click tracking or redirect gateway");
      }

      const targetIsNonHttp = hasNonHttpScheme(resolvedLocation);
      const targetIsIntent = String(resolvedLocation).toLowerCase().startsWith("intent:");
      const redirectResponse = buildResponseSnapshot({
        statusCode,
        statusText,
        headers: responseHeaders,
        contentType,
        contentLength,
        locationHeader,
        resolvedLocation,
        setCookieHeaders,
        setCookies: parsedSetCookies,
        bodyPreview: null,
        bodyBytesSampled: 0,
        bodyPreviewTruncated: false
      });

      events.push({
        step: events.length + 1,
        kind: targetIsNonHttp ? "handoff" : httpHopCount === 1 ? "request" : "redirect",
        title: targetIsNonHttp ? "Redirected toward app target" : "HTTP redirect observed",
        source: currentUrl,
        target: resolvedLocation,
        statusCode,
        mechanism: targetIsNonHttp ? "HTTP Redirect + App Handoff" : "HTTP Redirect",
        notes: buildRedirectNote(currentUrl, resolvedLocation, statusCode),
        durationMs,
        evidence: responseEvidence,
        request: requestSnapshot,
        response: redirectResponse,
        navigation: {
          ...createEmptyNavigationSnapshot(),
          resolvedTarget: resolvedLocation,
          targetDetails: describeUrl(resolvedLocation),
          targetQueryParams: describeUrl(resolvedLocation).queryParams
        }
      });

      if (targetIsNonHttp) {
        detectedSignals.add(targetIsIntent ? "Intent URL target" : "Custom app scheme target");
      }

      if (targetIsIntent) {
        const fallbackUrl = extractIntentFallbackUrl(resolvedLocation);
        if (fallbackUrl) {
          clientHopCount += 1;
          detectedSignals.add("Intent fallback");
          artifacts.add(`Intent fallback URL: ${fallbackUrl}`);
          events.push({
            step: events.length + 1,
            kind: "redirect",
            title: "Browser fallback extracted from intent URL",
            source: resolvedLocation,
            target: fallbackUrl,
            statusCode,
            mechanism: "Intent Fallback",
            notes: "The intent URL advertised a browser fallback, so tracing continued through that fallback destination.",
            durationMs: 0,
            evidence: [`browser_fallback_url=${fallbackUrl}`],
            request: null,
            response: createEmptyResponseSnapshot("intent-fallback"),
            navigation: {
              ...createEmptyNavigationSnapshot(),
              resolvedTarget: fallbackUrl,
              targetDetails: describeUrl(fallbackUrl),
              targetQueryParams: describeUrl(fallbackUrl).queryParams,
              intentFallbackUrl: fallbackUrl
            }
          });
          currentUrl = fallbackUrl;
          continue;
        }

        finalHop = {
          url: resolvedLocation,
          statusCode,
          type: classifyObservedDestinationType(resolvedLocation, statusCode, ""),
          host: safeUrlHost(resolvedLocation),
          details: describeUrl(resolvedLocation)
        };
        break;
      }

      if (targetIsNonHttp) {
        finalHop = {
          url: resolvedLocation,
          statusCode,
          type: classifyObservedDestinationType(resolvedLocation, statusCode, ""),
          host: safeUrlHost(resolvedLocation),
          details: describeUrl(resolvedLocation)
        };
        break;
      }

      currentUrl = resolvedLocation;
      continue;
    }

    if (isRedirectStatus(statusCode) && !resolvedLocation) {
      detectedSignals.add("Redirect without location");
    }

    const bodyInspection = await inspectResponseBody(
      response,
      currentUrl,
      contentType,
      settings.maxBodyBytes,
      settings.maxPreviewChars
    );

    const documentEvidence = [...responseEvidence, ...bodyInspection.evidence];

    if (bodyInspection.metaRefreshTarget) {
      detectedSignals.add("Meta refresh");
      artifacts.add(`Meta refresh target: ${bodyInspection.metaRefreshTarget}`);
    }
    if (bodyInspection.scriptTarget) {
      detectedSignals.add("JavaScript navigation");
      artifacts.add(`JavaScript target: ${bodyInspection.scriptTarget}`);
    }
    if (bodyInspection.appLinkTargets.length) {
      detectedSignals.add("App link metadata");
      bodyInspection.appLinkTargets.forEach((target) => {
        artifacts.add(`App link target: ${target}`);
      });
    }
    if (isSuccessfulDocumentStatus(statusCode)) {
      detectedSignals.add("Successful 2xx document response");
      if (Number(statusCode) === 201) {
        detectedSignals.add("201 Created document response");
      }
    }
    if (Number(statusCode) >= 400) {
      detectedSignals.add("HTTP error response");
    }

    const documentResponse = buildResponseSnapshot({
      statusCode,
      statusText,
      headers: responseHeaders,
      contentType,
      contentLength,
      locationHeader,
      resolvedLocation,
      setCookieHeaders,
      setCookies: parsedSetCookies,
      bodyPreview: bodyInspection.bodyPreview,
      bodyBytesSampled: bodyInspection.bodyBytesSampled,
      bodyPreviewTruncated: bodyInspection.bodyPreviewTruncated
    });

    events.push({
      step: events.length + 1,
      kind: Number(statusCode) >= 400 ? "error" : "final",
      title: Number(statusCode) >= 400 ? "HTTP error page loaded" : "Document loaded",
      source: currentUrl,
      target: currentUrl,
      statusCode,
      mechanism: "Document Load",
      notes: buildDocumentNote(statusCode, bodyInspection, contentType, currentUrlSemantics.signals),
      durationMs,
      evidence: documentEvidence,
      request: requestSnapshot,
      response: documentResponse,
      navigation: {
        metaRefreshTarget: bodyInspection.metaRefreshTarget,
        scriptTarget: bodyInspection.scriptTarget,
        appLinkTargets: bodyInspection.appLinkTargets,
        intentFallbackUrl: null,
        resolvedTarget: null,
        targetDetails: null,
        targetQueryParams: []
      }
    });

    const followUpTarget = bodyInspection.metaRefreshTarget || bodyInspection.scriptTarget || null;

    if (followUpTarget) {
      clientHopCount += 1;
      const targetIsNonHttp = hasNonHttpScheme(followUpTarget);
      const clientMechanism = bodyInspection.metaRefreshTarget
        ? "Meta Refresh"
        : "JavaScript Navigation";

      events.push({
        step: events.length + 1,
        kind: targetIsNonHttp ? "handoff" : "redirect",
        title: bodyInspection.metaRefreshTarget
          ? "Meta refresh detected"
          : "Client-side navigation detected",
        source: currentUrl,
        target: followUpTarget,
        statusCode,
        mechanism: clientMechanism,
        notes: targetIsNonHttp
          ? "The HTML attempted to hand off into an app or non-browser destination after the page loaded."
          : "The HTML instructed the browser to navigate again after the page loaded.",
        durationMs: 0,
        evidence: bodyInspection.metaRefreshTarget
          ? [`Meta refresh target: ${followUpTarget}`]
          : [`Static JavaScript target: ${followUpTarget}`],
        request: null,
        response: createEmptyResponseSnapshot(clientMechanism),
        navigation: {
          metaRefreshTarget: bodyInspection.metaRefreshTarget,
          scriptTarget: bodyInspection.scriptTarget,
          appLinkTargets: bodyInspection.appLinkTargets,
          intentFallbackUrl: null,
          resolvedTarget: followUpTarget,
          targetDetails: describeUrl(followUpTarget),
          targetQueryParams: describeUrl(followUpTarget).queryParams
        }
      });

      if (targetIsNonHttp) {
        finalHop = {
          url: followUpTarget,
          statusCode,
          type: classifyObservedDestinationType(followUpTarget, statusCode, ""),
          host: safeUrlHost(followUpTarget),
          details: describeUrl(followUpTarget)
        };
        break;
      }

      currentUrl = followUpTarget;
      continue;
    }

    finalHop = {
      url: currentUrl,
      statusCode,
      type: classifyObservedDestinationType(currentUrl, statusCode, ""),
      host: safeUrlHost(currentUrl),
      details: describeUrl(currentUrl)
    };
    break;
  }

  if (!finalHop) {
    detectedSignals.add("Hop limit reached");
    events.push({
      step: events.length + 1,
      kind: "error",
      title: "Trace limit reached",
      source: currentUrl,
      target: currentUrl,
      statusCode: "limit",
      mechanism: "Safety Stop",
      notes: "Tracing stopped after reaching the configured hop limit.",
      durationMs: 0,
      evidence: [`maxHops=${settings.maxHops}`, `maxClientHops=${settings.maxClientHops}`],
      request: null,
      response: createEmptyResponseSnapshot("limit"),
      navigation: createEmptyNavigationSnapshot()
    });
    finalHop = {
      url: currentUrl,
      statusCode: "limit",
      type: "error",
      host: safeUrlHost(currentUrl),
      details: describeUrl(currentUrl)
    };
  }

  const hostSummary = summarizeHostTrail(hostTrail);
  const redirectCount = events.filter((event) => isRedirectLike(event)).length;
  const handoffCount = events.filter((event) => isHandoffLike(event)).length;
  const hasError = events.some((event) => Number(event.statusCode) >= 400 || event.kind === "error");
  const finalIsApp = finalHop.type === "app-target";
  const finalIsWeb = finalHop.type === "final-web";
  const aggregate = buildAggregateSummary(events, hostSummary, inputDetails, finalHop, cookieJar);
  const verdict = buildVerdict({
    hasError,
    redirectCount,
    handoffCount,
    finalIsApp,
    finalIsStore: finalHop.type === "app-store-target" || finalHop.type === "play-store-target",
    finalIsWeb,
    detectedSignals
  });

  if (hostSummary.length) {
    artifacts.add(`Host trail: ${hostSummary.join(" -> ")}`);
  }
  artifacts.add(`Final hop: ${finalHop.url}`);
  artifacts.add(`Device profile: ${profile.label}`);
  artifacts.add(`Headers captured: ${aggregate.totalResponseHeaders}`);
  artifacts.add(`Cookies observed: ${aggregate.totalSetCookies}`);
  artifacts.add(`Query parameters observed: ${aggregate.totalQueryParams}`);

  return {
    id: `trace-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
    label: buildTraceLabel(normalizedInputUrl),
    platform: profile.label,
    startedAt,
    completedAt,
    inputUrl: normalizedInputUrl,
    inputDetails,
    requestProfile,
    audienceSummary: buildAudienceSummary({
      redirectCount,
      handoffCount,
      finalHop,
      detectedSignals,
      verdict
    }),
    technicalSummary: buildTechnicalSummary({
      hostSummary,
      redirectCount,
      handoffCount,
      finalHop,
      detectedSignals,
      events,
      aggregate
    }),
    userOutcome: buildUserOutcome({
      finalHop,
      handoffCount,
      redirectCount,
      hasError
    }),
    verdict,
    finalHop,
    aggregate,
    sessionCookies: serializeCookies(cookieJar),
    detectedSignals: [...detectedSignals],
    artifacts: [...artifacts],
    events
  };
}

function buildRequestHeaders(userAgent, cookieHeader = "") {
  const headers = {
    "user-agent": userAgent,
    accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
    "cache-control": "no-cache",
    pragma: "no-cache"
  };

  if (cookieHeader) {
    headers.cookie = cookieHeader;
  }

  return headers;
}

function buildRequestSnapshot(method, urlString, headers, cookieHeader) {
  const details = describeUrl(urlString);
  return {
    method,
    url: urlString,
    ...details,
    headers,
    headerCount: Object.keys(headers).length,
    cookiesSent: parseCookieHeader(cookieHeader),
    cookieHeader: cookieHeader || "",
    payloadPreview: null
  };
}

function buildResponseSnapshot({
  statusCode,
  statusText,
  headers,
  contentType,
  contentLength,
  locationHeader,
  resolvedLocation,
  setCookieHeaders,
  setCookies,
  bodyPreview,
  bodyBytesSampled,
  bodyPreviewTruncated
}) {
  return {
    statusCode,
    statusText,
    headers,
    headerCount: Object.keys(headers).length,
    contentType: trimContentType(contentType || ""),
    contentLength: contentLength ? Number(contentLength) || contentLength : null,
    locationHeader: locationHeader || "",
    resolvedLocation: resolvedLocation || "",
    setCookieHeaders,
    setCookies,
    bodyPreview: bodyPreview || "",
    bodyBytesSampled: bodyBytesSampled || 0,
    bodyPreviewTruncated: Boolean(bodyPreviewTruncated)
  };
}

function createEmptyResponseSnapshot(statusText = "") {
  return {
    statusCode: "",
    statusText,
    headers: {},
    headerCount: 0,
    contentType: "",
    contentLength: null,
    locationHeader: "",
    resolvedLocation: "",
    setCookieHeaders: [],
    setCookies: [],
    bodyPreview: "",
    bodyBytesSampled: 0,
    bodyPreviewTruncated: false
  };
}

function createEmptyNavigationSnapshot() {
  return {
    metaRefreshTarget: null,
    scriptTarget: null,
    appLinkTargets: [],
    intentFallbackUrl: null,
    resolvedTarget: null,
    targetDetails: null,
    targetQueryParams: []
  };
}

function normalizeTraceUrl(inputUrl) {
  if (typeof inputUrl !== "string" || !inputUrl.trim()) {
    throw new Error("Each URL must be a non-empty string.");
  }

  const trimmed = inputUrl.trim();
  const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  const parsed = new URL(normalized);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`Only http(s) URLs are supported for live tracing: ${trimmed}`);
  }
  return parsed.toString();
}

function describeUrl(urlString) {
  try {
    const url = new URL(urlString);
    const queryParams = [...url.searchParams.entries()].map(([key, value]) => ({ key, value }));
    return {
      scheme: url.protocol.replace(":", ""),
      host: url.host || "native app",
      origin: url.origin === "null" ? "" : url.origin,
      pathname: url.pathname || "/",
      search: url.search || "",
      hash: url.hash || "",
      queryParams
    };
  } catch (_error) {
    return {
      scheme: "",
      host: safeUrlHost(urlString),
      origin: "",
      pathname: "",
      search: "",
      hash: "",
      queryParams: []
    };
  }
}

function parseCookieHeader(cookieHeader) {
  if (!cookieHeader) {
    return [];
  }

  return cookieHeader
    .split(/;\s*/)
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const divider = pair.indexOf("=");
      if (divider === -1) {
        return { name: pair, value: "" };
      }
      return {
        name: pair.slice(0, divider),
        value: pair.slice(divider + 1)
      };
    });
}

function headersToObject(headers) {
  const entries = {};
  for (const [key, value] of headers.entries()) {
    if (key.toLowerCase() === "set-cookie") {
      continue;
    }
    entries[key] = entries[key] ? `${entries[key]}, ${value}` : value;
  }
  return entries;
}

function getSetCookieHeaders(headers) {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }

  const combined = headers.get("set-cookie");
  if (!combined) {
    return [];
  }

  return combined.split(/,(?=[^;,\s]+=)/);
}

function parseSetCookieHeader(headerValue, currentUrl) {
  if (!headerValue) {
    return null;
  }

  const url = new URL(currentUrl);
  const parts = headerValue.split(";").map((part) => part.trim()).filter(Boolean);
  const [nameValue, ...attributes] = parts;
  const separator = nameValue.indexOf("=");
  if (separator === -1) {
    return null;
  }

  const cookie = {
    name: nameValue.slice(0, separator),
    value: nameValue.slice(separator + 1),
    domain: url.hostname,
    path: defaultCookiePath(url.pathname),
    secure: false,
    httpOnly: false,
    sameSite: "",
    expiresAt: null,
    hostOnly: true,
    raw: headerValue
  };

  for (const attribute of attributes) {
    const [rawKey, ...rawValueParts] = attribute.split("=");
    const key = rawKey.trim().toLowerCase();
    const value = rawValueParts.join("=").trim();

    if (key === "domain" && value) {
      cookie.domain = value.replace(/^\./, "").toLowerCase();
      cookie.hostOnly = false;
    } else if (key === "path" && value) {
      cookie.path = value;
    } else if (key === "secure") {
      cookie.secure = true;
    } else if (key === "httponly") {
      cookie.httpOnly = true;
    } else if (key === "samesite") {
      cookie.sameSite = value;
    } else if (key === "expires" && value) {
      const parsedDate = new Date(value);
      if (!Number.isNaN(parsedDate.getTime())) {
        cookie.expiresAt = parsedDate.toISOString();
      }
    } else if (key === "max-age" && value) {
      const maxAgeSeconds = Number(value);
      if (Number.isFinite(maxAgeSeconds)) {
        if (maxAgeSeconds <= 0) {
          cookie.expiresAt = new Date(0).toISOString();
        } else {
          cookie.expiresAt = new Date(Date.now() + maxAgeSeconds * 1000).toISOString();
        }
      }
    }
  }

  return cookie;
}

function defaultCookiePath(pathname) {
  if (!pathname || !pathname.startsWith("/")) {
    return "/";
  }
  if (pathname === "/") {
    return "/";
  }
  const lastSlash = pathname.lastIndexOf("/");
  return lastSlash <= 0 ? "/" : pathname.slice(0, lastSlash);
}

function storeResponseCookies(cookieJar, cookies, currentUrl) {
  const url = new URL(currentUrl);
  for (const cookie of cookies) {
    const normalizedCookie = {
      ...cookie,
      domain: (cookie.domain || url.hostname).toLowerCase(),
      path: cookie.path || defaultCookiePath(url.pathname)
    };

    const existingIndex = cookieJar.findIndex(
      (candidate) =>
        candidate.name === normalizedCookie.name &&
        candidate.domain === normalizedCookie.domain &&
        candidate.path === normalizedCookie.path
    );

    if (existingIndex >= 0) {
      cookieJar.splice(existingIndex, 1);
    }

    if (!isCookieExpired(normalizedCookie)) {
      cookieJar.push(normalizedCookie);
    }
  }

  pruneExpiredCookies(cookieJar);
}

function pruneExpiredCookies(cookieJar) {
  const freshCookies = cookieJar.filter((cookie) => !isCookieExpired(cookie));
  cookieJar.splice(0, cookieJar.length, ...freshCookies);
}

function isCookieExpired(cookie) {
  if (!cookie.expiresAt) {
    return false;
  }
  const expiresAt = new Date(cookie.expiresAt);
  return !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= Date.now();
}

function buildCookieHeader(cookieJar, urlString) {
  const url = new URL(urlString);
  pruneExpiredCookies(cookieJar);
  const applicableCookies = cookieJar
    .filter((cookie) => cookieMatchesUrl(cookie, url))
    .sort((left, right) => right.path.length - left.path.length);

  return applicableCookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

function cookieMatchesUrl(cookie, url) {
  if (cookie.secure && url.protocol !== "https:") {
    return false;
  }

  const requestHost = url.hostname.toLowerCase();
  const cookieDomain = cookie.domain.toLowerCase();
  const domainMatches = cookie.hostOnly
    ? requestHost === cookieDomain
    : requestHost === cookieDomain || requestHost.endsWith(`.${cookieDomain}`);

  if (!domainMatches) {
    return false;
  }

  const cookiePath = cookie.path || "/";
  return url.pathname.startsWith(cookiePath.endsWith("/") ? cookiePath : `${cookiePath}`);
}

function serializeCookies(cookies) {
  return cookies.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    expiresAt: cookie.expiresAt
  }));
}

function isRedirectStatus(statusCode) {
  return [301, 302, 303, 307, 308].includes(Number(statusCode));
}

function shouldInspectBody(contentType) {
  return /text\/html|application\/xhtml\+xml/i.test(contentType || "");
}

function shouldCaptureTextPreview(contentType) {
  return /text\/|application\/(json|xml|javascript|x-www-form-urlencoded|xhtml\+xml)/i.test(
    contentType || ""
  );
}

async function inspectResponseBody(response, currentUrl, contentType, maxBodyBytes, maxPreviewChars) {
  if (!shouldCaptureTextPreview(contentType)) {
    return createEmptyBodyInspection();
  }

  const bodySample = await readBodySnippet(response, maxBodyBytes);
  const previewText = normalizePreviewText(bodySample.text);
  const bodyPreview = previewText.slice(0, maxPreviewChars);
  const previewTruncated = bodySample.truncated || previewText.length > maxPreviewChars;
  const metaRefreshTarget = shouldInspectBody(contentType)
    ? extractMetaRefreshTarget(previewText, currentUrl)
    : null;
  const scriptTarget = shouldInspectBody(contentType)
    ? extractScriptNavigationTarget(previewText, currentUrl)
    : null;
  const appLinkTargets = shouldInspectBody(contentType)
    ? extractAppLinkTargets(previewText, currentUrl)
    : [];
  const evidence = [];

  if (metaRefreshTarget) {
    evidence.push(`Meta refresh: ${metaRefreshTarget}`);
  }
  if (scriptTarget) {
    evidence.push(`Script target: ${scriptTarget}`);
  }
  if (appLinkTargets.length) {
    evidence.push(`App link markers: ${appLinkTargets.join(", ")}`);
  }
  if (bodyPreview) {
    evidence.push(`Body preview sampled: ${bodySample.byteLength} bytes`);
  }

  return {
    metaRefreshTarget,
    scriptTarget,
    appLinkTargets,
    bodyPreview,
    bodyBytesSampled: bodySample.byteLength,
    bodyPreviewTruncated: previewTruncated,
    evidence
  };
}

function createEmptyBodyInspection() {
  return {
    metaRefreshTarget: null,
    scriptTarget: null,
    appLinkTargets: [],
    bodyPreview: "",
    bodyBytesSampled: 0,
    bodyPreviewTruncated: false,
    evidence: []
  };
}

async function readBodySnippet(response, maxBodyBytes) {
  if (!response.body) {
    return { text: "", byteLength: 0, truncated: false };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  let truncated = false;

  while (totalBytes < maxBodyBytes) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    const nextTotal = totalBytes + value.byteLength;
    if (nextTotal > maxBodyBytes) {
      const remainingBytes = maxBodyBytes - totalBytes;
      if (remainingBytes > 0) {
        chunks.push(Buffer.from(value.slice(0, remainingBytes)));
        totalBytes += remainingBytes;
      }
      truncated = true;
      break;
    }

    chunks.push(Buffer.from(value));
    totalBytes = nextTotal;
  }

  try {
    await reader.cancel();
  } catch (_error) {
    // Best effort only.
  }

  return {
    text: Buffer.concat(chunks).toString("utf8"),
    byteLength: totalBytes,
    truncated
  };
}

function normalizePreviewText(text) {
  return String(text || "").replace(/\u0000/g, "").trim();
}

function extractMetaRefreshTarget(html, baseUrl) {
  const metaMatch = html.match(
    /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["']([^"']+)["'][^>]*>/i
  );
  if (!metaMatch) {
    return null;
  }

  const contentValue = metaMatch[1];
  const urlMatch = contentValue.match(/url\s*=\s*([^;]+)/i);
  if (!urlMatch) {
    return null;
  }

  return resolveTargetUrl(baseUrl, stripWrappingQuotes(urlMatch[1].trim()));
}

function extractScriptNavigationTarget(html, baseUrl) {
  const patterns = [
    /window\.location(?:\.href)?\s*=\s*["']([^"']+)["']/i,
    /location\.href\s*=\s*["']([^"']+)["']/i,
    /location\.replace\(\s*["']([^"']+)["']\s*\)/i,
    /location\.assign\(\s*["']([^"']+)["']\s*\)/i,
    /window\.open\(\s*["']([^"']+)["']/i
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      return resolveTargetUrl(baseUrl, stripWrappingQuotes(match[1].trim()));
    }
  }

  return null;
}

function extractAppLinkTargets(html, baseUrl) {
  const targets = new Set();
  const metaPattern =
    /<(?:meta|link)[^>]+(?:property|name|rel)=["'](?:al:(?:ios|android):url|alternate)["'][^>]+(?:content|href)=["']([^"']+)["']/gi;

  let match = metaPattern.exec(html);
  while (match) {
    const resolved = resolveTargetUrl(baseUrl, stripWrappingQuotes(match[1].trim()));
    if (resolved && (hasNonHttpScheme(resolved) || isStoreTarget(resolved))) {
      targets.add(resolved);
    }
    match = metaPattern.exec(html);
  }

  const anchorPattern = /<a[^>]+href=["']([^"']+)["']/gi;
  match = anchorPattern.exec(html);
  while (match) {
    const href = stripWrappingQuotes(match[1].trim());
    const resolved = resolveTargetUrl(baseUrl, href);
    if (resolved && (hasNonHttpScheme(resolved) || isStoreTarget(resolved))) {
      targets.add(resolved);
    }
    match = anchorPattern.exec(html);
  }

  return [...targets];
}

function stripWrappingQuotes(value) {
  return value.replace(/^['"]|['"]$/g, "");
}

function resolveTargetUrl(baseUrl, target) {
  if (!target) {
    return null;
  }
  if (String(target).toLowerCase().startsWith("intent:")) {
    return target;
  }
  if (hasNonHttpScheme(target)) {
    return target;
  }
  try {
    return new URL(target, baseUrl).toString();
  } catch (_error) {
    return target;
  }
}

function extractIntentFallbackUrl(intentUrl) {
  const match = intentUrl.match(/S\.browser_fallback_url=([^;]+)/i);
  if (!match?.[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch (_error) {
    return match[1];
  }
}

function extractUrlScheme(target) {
  const match = String(target || "").match(/^([a-z][a-z0-9+.-]*):/i);
  return match ? match[1].toLowerCase() : "";
}

function classifyStoreTarget(target) {
  const scheme = extractUrlScheme(target);
  if (scheme === "itms-apps" || scheme === "itms-services") {
    return "app-store-target";
  }
  if (scheme === "market") {
    return "play-store-target";
  }

  try {
    const url = new URL(String(target || ""));
    const host = url.host.toLowerCase();
    const path = url.pathname.toLowerCase();

    if (host === "apps.apple.com" || host === "itunes.apple.com") {
      return "app-store-target";
    }

    if (host === "play.google.com" && path.startsWith("/store/apps")) {
      return "play-store-target";
    }
  } catch (_error) {
    return "";
  }

  return "";
}

function isStoreTarget(target) {
  return Boolean(classifyStoreTarget(target));
}

function hasNonHttpScheme(target) {
  if (!target) {
    return false;
  }
  const match = String(target).match(/^([a-z][a-z0-9+.-]*):/i);
  if (!match) {
    return false;
  }
  const scheme = match[1].toLowerCase();
  return scheme !== "http" && scheme !== "https";
}

function safeUrlHost(value) {
  const storeType = classifyStoreTarget(value);
  if (storeType === "app-store-target") {
    return "App Store";
  }
  if (storeType === "play-store-target") {
    return "Play Store";
  }
  try {
    return new URL(value).host;
  } catch (_error) {
    return "Unknown host";
  }
}

function trimContentType(contentType) {
  return String(contentType || "").split(";")[0].trim();
}

function readableFetchError(error) {
  if (!error) {
    return "Unknown fetch error.";
  }
  if (error.name === "TimeoutError") {
    return "The request timed out before a response was received.";
  }
  if (error.name === "AbortError") {
    return "The request was aborted before completion.";
  }
  return error.message || String(error);
}

function buildRedirectNote(sourceUrl, targetUrl, statusCode) {
  const sourceHost = safeUrlHost(sourceUrl);
  const targetHost = safeUrlHost(targetUrl);
  if (targetHost !== sourceHost) {
    return `The server responded with ${statusCode} and moved the request from ${sourceHost} to ${targetHost}.`;
  }
  return `The server responded with ${statusCode} and pointed the browser to another destination on the same host.`;
}

function buildDocumentNote(statusCode, inspection, contentType, semanticSignals = []) {
  if (Number(statusCode) >= 400) {
    return `The request ended on an error response (${statusCode}) instead of a successful landing page.`;
  }
  if (!isSuccessfulDocumentStatus(statusCode)) {
    return `The request ended on a non-error document response (${statusCode}), but this status alone does not prove the journey is complete.`;
  }
  if (
    semanticSignals.includes("Potential app-route landing URL") ||
    semanticSignals.includes("Potential deep-link redirect endpoint") ||
    semanticSignals.includes("Nested destination parameter") ||
    semanticSignals.includes("Wrapped or opaque destination payload")
  ) {
    return `The request ended on a ${statusCode} document response, but the URL itself looks like a mobile deep-link landing route, so browser success does not prove the journey is truly finished.`;
  }
  if (inspection.metaRefreshTarget || inspection.scriptTarget) {
    return "The page loaded successfully but also advertised another navigation step in the HTML.";
  }
  if (shouldInspectBody(contentType) && inspection.appLinkTargets.length) {
    return "The page loaded successfully and exposed app-link metadata or custom-scheme targets.";
  }
  return `The request ended on a ${statusCode} document response with no additional automatic navigation detected.`;
}

function summarizeHostTrail(hostTrail) {
  return [...new Set(hostTrail.filter(Boolean))];
}

function buildAggregateSummary(events, hostSummary, inputDetails, finalHop, cookieJar) {
  const totalSetCookies = events.reduce(
    (sum, event) => sum + (event.response?.setCookies?.length || 0),
    0
  );
  const totalSentCookies = events.reduce(
    (sum, event) => sum + (event.request?.cookiesSent?.length || 0),
    0
  );
  const totalRequestHeaders = events.reduce(
    (sum, event) => sum + (event.request?.headerCount || 0),
    0
  );
  const totalResponseHeaders = events.reduce(
    (sum, event) => sum + (event.response?.headerCount || 0),
    0
  );
  const totalBodyBytesSampled = events.reduce(
    (sum, event) => sum + (event.response?.bodyBytesSampled || 0),
    0
  );
  const queryParamKeys = new Set();

  inputDetails.queryParams.forEach((param) => queryParamKeys.add(param.key));
  if (finalHop.details?.queryParams?.length) {
    finalHop.details.queryParams.forEach((param) => queryParamKeys.add(param.key));
  }

  events.forEach((event) => {
    (event.request?.queryParams || []).forEach((param) => queryParamKeys.add(param.key));
    (event.navigation?.targetQueryParams || []).forEach((param) => queryParamKeys.add(param.key));
  });

  return {
    uniqueHosts: hostSummary,
    uniqueHostCount: hostSummary.length,
    totalSetCookies,
    totalSentCookies,
    totalRequestHeaders,
    totalResponseHeaders,
    totalBodyBytesSampled,
    totalQueryParams: queryParamKeys.size,
    queryParamKeys: [...queryParamKeys],
    finalCookieJarSize: cookieJar.length
  };
}

function buildVerdict({ hasError, redirectCount, handoffCount, finalIsApp, finalIsStore, finalIsWeb, detectedSignals }) {
  if (hasError) {
    return {
      tone: "danger",
      label: "Blocked or failed",
      reason: "At least one request ended in an error or the trace hit a blocking condition."
    };
  }
  if (finalIsApp) {
    return {
      tone: "success",
      label: "App target detected",
      reason: "The trace reached a custom app scheme or intent-style destination."
    };
  }
  if (finalIsStore) {
    return {
      tone: "info",
      label: "Store destination detected",
      reason: "The trace reached an App Store or Play Store destination."
    };
  }
  if (
    detectedSignals.has("Meta refresh") ||
    detectedSignals.has("JavaScript navigation") ||
    detectedSignals.has("Browser-observed client navigation") ||
    detectedSignals.has("Browser-observed scripted navigation")
  ) {
    return {
      tone: "warn",
      label: "Client-side redirect logic",
      reason:
        "The page returned successfully but the browser still observed HTML, JavaScript, or history-driven navigation that can move the user again."
    };
  }
  if (
    detectedSignals.has("Potential app-route landing URL") ||
    detectedSignals.has("Potential deep-link redirect endpoint") ||
    detectedSignals.has("Nested destination parameter") ||
    detectedSignals.has("Wrapped or opaque destination payload")
  ) {
    return {
      tone: "warn",
      label: "Deep-link landing route",
      reason: "A successful browser response on a branded app-route URL does not necessarily mean the true mobile destination was reached."
    };
  }
  if (redirectCount > 1 || handoffCount > 0) {
    return {
      tone: "warn",
      label: "Working with friction",
      reason: "The destination resolves, but only after multiple hops or handoff clues."
    };
  }
  if (finalIsWeb) {
    return {
      tone: "info",
      label: "Resolved on the web",
      reason: "The link ended on a web page without a confirmed native app destination."
    };
  }
  return {
    tone: "info",
    label: "Trace completed",
    reason: "The backend completed tracing without a stronger success or failure signal."
  };
}

function buildAudienceSummary({ redirectCount, handoffCount, finalHop, detectedSignals, verdict }) {
  const parts = [];
  parts.push(
    `This individual URL went through ${redirectCount} server redirect${redirectCount === 1 ? "" : "s"} before it reached its last observed destination.`
  );

  if (handoffCount > 0 || finalHop.type === "app-target") {
    parts.push("The journey included an app-opening clue such as a custom scheme, intent URL, or client-side handoff.");
  } else if (finalHop.type === "app-store-target" || finalHop.type === "play-store-target") {
    parts.push("The journey ended on a store destination rather than a normal web page.");
  } else if (finalHop.type === "final-web") {
    parts.push("The journey stayed in the browser and ended on a web page.");
  }

  if (isSuccessfulDocumentStatus(finalHop.statusCode) && redirectCount > 0) {
    parts.push(
      `Even though the last page returned a successful ${finalHop.statusCode} response, earlier hops still mattered.`
    );
  }

  if (detectedSignals.has("Cookies issued by service")) {
    parts.push("The service also issued one or more cookies during the journey.");
  }

  if (
    detectedSignals.has("Potential app-route landing URL") ||
    detectedSignals.has("Potential deep-link redirect endpoint") ||
    detectedSignals.has("Nested destination parameter") ||
    detectedSignals.has("Wrapped or opaque destination payload")
  ) {
    parts.push(
      "The URL pattern itself looks like a deep-link landing route, so a successful response here may still only represent an intermediate app-launch page."
    );
  }

  if (detectedSignals.has("Meta refresh") || detectedSignals.has("JavaScript navigation")) {
    parts.push("The final page also contained hidden navigation logic that a status-code-only check would miss.");
  }

  if (
    detectedSignals.has("Browser-observed client navigation") ||
    detectedSignals.has("Browser-observed scripted navigation")
  ) {
    parts.push("A real browser session also observed the page continuing to navigate after the first successful document response.");
  }

  if (detectedSignals.has("Browser-observed app launch attempt")) {
    parts.push("The browser also attempted to leave the web page toward an app or custom-scheme destination.");
  }

  parts.push(verdict.reason);
  return parts.join(" ");
}

function buildTechnicalSummary({
  hostSummary,
  redirectCount,
  handoffCount,
  finalHop,
  detectedSignals,
  events,
  aggregate
}) {
  const statusTrail = events
    .map((event) => event.statusCode)
    .filter((statusCode) => statusCode !== undefined && statusCode !== "")
    .join(" -> ");
  const signalSummary = [...detectedSignals].join(", ") || "none";
  return `Observed hosts: ${hostSummary.join(" -> ") || "unknown"}. Redirect hops: ${redirectCount}. Handoff clues: ${handoffCount}. Status trail: ${statusTrail}. Final hop type: ${finalHop.type} on ${finalHop.url}. Headers captured: ${aggregate.totalResponseHeaders}. Cookies set: ${aggregate.totalSetCookies}. Query parameter keys observed: ${aggregate.queryParamKeys.join(", ") || "none"}. Signals: ${signalSummary}.`;
}

function buildUserOutcome({ finalHop, handoffCount, redirectCount, hasError }) {
  if (hasError) {
    return "The user likely hit a broken or blocked journey before reaching the intended mobile destination.";
  }
  if (finalHop.type === "app-target") {
    return "The user was likely handed toward the native app, although backend tracing cannot prove that the app really opened on a real device.";
  }
  if (finalHop.type === "app-store-target" || finalHop.type === "play-store-target") {
    return "The user was likely sent to the app store instead of landing in the app itself.";
  }
  if (handoffCount > 0 && finalHop.type === "final-web") {
    return "The user reached a web page, but there were signs that the page also tried to launch an app or another destination.";
  }
  if (redirectCount > 0) {
    return "The user likely reached the destination, but only after one or more redirects.";
  }
  return "The user likely stayed on the web and reached the final page directly.";
}

function buildTraceLabel(inputUrl) {
  try {
    const url = new URL(inputUrl);
    const path = url.pathname === "/" ? "" : url.pathname;
    const queryKeys = [...url.searchParams.keys()];
    const suffix = queryKeys.length ? `?${queryKeys.join("&")}` : "";
    const label = `${url.host}${path}${suffix}`;
    return label.length > 88 ? `${label.slice(0, 85)}...` : label;
  } catch (_error) {
    return inputUrl;
  }
}

function isTrackerHop(sourceUrl, targetUrl) {
  const trackerHints = ["click.", "lnk.", "tracking", "redirect", "email", "link", "tinyurl"];
  const sourceHost = safeUrlHost(sourceUrl).toLowerCase();
  const targetHost = safeUrlHost(targetUrl).toLowerCase();
  if (!sourceHost || !targetHost || sourceHost === targetHost) {
    return false;
  }
  return trackerHints.some((hint) => sourceHost.includes(hint));
}

function inferUrlSemantics(urlString) {
  return evaluateUrlSemantics(urlString, describeUrl(urlString));
}

function normalizeTraceMode(value) {
  return String(value || "").toLowerCase() === "fetch" ? "fetch" : "hybrid";
}

async function runBrowserObservation(fetchTrace, settings) {
  const observe = typeof settings.browserObserver === "function" ? settings.browserObserver : observeUrlInBrowser;

  try {
    return await observe(fetchTrace.inputUrl, {
      deviceProfile: fetchTrace.requestProfile?.id || settings.deviceProfile || "ios",
      requestProfile: fetchTrace.requestProfile,
      browserNavigationTimeoutMs: settings.browserNavigationTimeoutMs,
      browserSettlingTimeMs: settings.browserSettlingTimeMs,
      maxPayloadPreviewChars: settings.maxPreviewChars
    });
  } catch (error) {
    const capability = getBrowserObserverCapability();
    return {
      available: capability.available,
      used: false,
      engine: capability.engine,
      packageName: capability.packageName,
      executablePath: capability.executablePath || "",
      startedAt: "",
      completedAt: "",
      requestedUrl: fetchTrace.inputUrl,
      finalUrl: "",
      finalDetails: describeUrl(""),
      finalStatusCode: null,
      committedUrl: "",
      committedDetails: describeUrl(""),
      postLoadNavigationDetected: false,
      signals: [],
      artifacts: [],
      sessionCookies: [],
      navigationError: error.message || "Browser observation failed.",
      summary: error.message || "Browser observation failed.",
      events: []
    };
  }
}

function mergeHybridTrace(fetchTrace, browserObservation, requestedMode) {
  const observation = normalizeBrowserObservation(browserObservation);
  const detectedSignals = new Set(fetchTrace.detectedSignals || []);
  const artifacts = new Set(fetchTrace.artifacts || []);

  observation.signals.forEach((signal) => detectedSignals.add(signal));
  observation.artifacts.forEach((artifact) => artifacts.add(artifact));

  if (observation.navigationError) {
    artifacts.add(`Browser observer note: ${observation.navigationError}`);
  }
  if (!observation.used) {
    artifacts.add(
      observation.available
        ? "Hybrid mode fell back to fetch-only because browser observation did not complete."
        : "Hybrid mode fell back to fetch-only because the browser observer is unavailable."
    );
  }

  const journeyEvents = buildJourneyEvents(fetchTrace.events || [], observation.events || []);
  const combinedRedirectCount = journeyEvents.filter((event) => isRedirectLike(event)).length;
  const combinedHandoffCount = journeyEvents.filter((event) => isHandoffLike(event)).length;
  const hasError = journeyEvents.some(
    (event) => Number(event.statusCode) >= 400 || event.kind === "error"
  );
  const latestObservedDestination = buildLatestObservedDestination(fetchTrace.finalHop, observation);
  const hostSummary = summarizeCombinedHosts(fetchTrace.aggregate?.uniqueHosts || [], observation.events || [], latestObservedDestination);
  const aggregate = buildAggregateSummary(
    journeyEvents,
    hostSummary,
    fetchTrace.inputDetails,
    latestObservedDestination,
    observation.used ? observation.sessionCookies : fetchTrace.sessionCookies
  );
  const verdict = buildVerdict({
    hasError,
    redirectCount: combinedRedirectCount,
    handoffCount: combinedHandoffCount,
    finalIsApp: latestObservedDestination.type === "app-target",
    finalIsStore:
      latestObservedDestination.type === "app-store-target" ||
      latestObservedDestination.type === "play-store-target",
    finalIsWeb: latestObservedDestination.type === "final-web",
    detectedSignals
  });
  const audienceSummary = buildAudienceSummary({
    redirectCount: combinedRedirectCount,
    handoffCount: combinedHandoffCount,
    finalHop: latestObservedDestination,
    detectedSignals,
    verdict
  });
  const technicalSummary = `${buildTechnicalSummary({
    hostSummary,
    redirectCount: combinedRedirectCount,
    handoffCount: combinedHandoffCount,
    finalHop: latestObservedDestination,
    detectedSignals,
    events: journeyEvents,
    aggregate
  })} Browser summary: ${observation.summary}`;
  const userOutcome = buildMergedUserOutcome({
    latestObservedDestination,
    handoffCount: combinedHandoffCount,
    redirectCount: combinedRedirectCount,
    hasError,
    browserObservation: observation
  });

  return {
    ...fetchTrace,
    audienceSummary,
    technicalSummary,
    userOutcome,
    verdict,
    aggregate,
    latestObservedDestination,
    journeyEvents,
    detectedSignals: [...detectedSignals],
    artifacts: [...artifacts],
    browserObservation: observation,
    execution: {
      requestedMode,
      usedMode: observation.used ? "hybrid" : "fetch",
      browserObserverAvailable: observation.available,
      browserObserverUsed: observation.used
    }
  };
}

function normalizeBrowserObservation(observation) {
  if (!observation || typeof observation !== "object") {
    return {
      available: false,
      used: false,
      engine: "Puppeteer",
      packageName: "",
      executablePath: "",
      startedAt: "",
      completedAt: "",
      requestedUrl: "",
      finalUrl: "",
      finalDetails: describeUrl(""),
      finalStatusCode: null,
      committedUrl: "",
      committedDetails: describeUrl(""),
      postLoadNavigationDetected: false,
      signals: [],
      artifacts: [],
      sessionCookies: [],
      navigationError: "",
      summary: "Browser observation was not available.",
      events: []
    };
  }

  return {
    available: Boolean(observation.available),
    used: Boolean(observation.used),
    engine: observation.engine || "Puppeteer",
    packageName: observation.packageName || "",
    executablePath: observation.executablePath || "",
    startedAt: observation.startedAt || "",
    completedAt: observation.completedAt || "",
    requestedUrl: observation.requestedUrl || "",
    finalUrl: observation.finalUrl || "",
    finalDetails: observation.finalDetails || describeUrl(observation.finalUrl || ""),
    finalStatusCode: observation.finalStatusCode ?? null,
    committedUrl: observation.committedUrl || "",
    committedDetails: observation.committedDetails || describeUrl(observation.committedUrl || ""),
    postLoadNavigationDetected: Boolean(observation.postLoadNavigationDetected),
    signals: Array.isArray(observation.signals) ? observation.signals : [],
    artifacts: Array.isArray(observation.artifacts) ? observation.artifacts : [],
    sessionCookies: Array.isArray(observation.sessionCookies) ? observation.sessionCookies : [],
    navigationError: observation.navigationError || "",
    summary: observation.summary || "",
    events: Array.isArray(observation.events) ? observation.events : []
  };
}

function buildJourneyEvents(fetchEvents, browserEvents) {
  const normalizedFetchEvents = (fetchEvents || []).map((event) => ({
    ...event,
    observedBy: event.observedBy || "fetch"
  }));
  const fetchUrlSet = new Set();

  normalizedFetchEvents.forEach((event) => {
    if (event.source) {
      fetchUrlSet.add(event.source);
    }
    if (event.target) {
      fetchUrlSet.add(event.target);
    }
  });

  const seen = new Set(normalizedFetchEvents.map(journeyEventSignature));
  const continuationEvents = [];

  (browserEvents || []).forEach((event) => {
    const normalizedEvent = {
      ...event,
      observedBy: event.observedBy || "browser"
    };

    if (!shouldIncludeBrowserJourneyEvent(normalizedEvent, fetchUrlSet)) {
      return;
    }

    const signature = journeyEventSignature(normalizedEvent);
    if (seen.has(signature)) {
      return;
    }

    seen.add(signature);
    continuationEvents.push(normalizedEvent);
  });

  return [...normalizedFetchEvents, ...continuationEvents].map((event, index) => ({
    ...event,
    step: index + 1
  }));
}

function shouldIncludeBrowserJourneyEvent(event, fetchUrlSet) {
  const mechanism = String(event?.mechanism || "").toLowerCase();
  const source = String(event?.source || "");
  const target = String(event?.target || "");
  if (source === "about:blank" && target && fetchUrlSet.has(target)) {
    return false;
  }
  const touchesNewUrl =
    (source && !fetchUrlSet.has(source)) || (target && !fetchUrlSet.has(target));

  if (
    [
      "browser app launch attempt",
      "browser cookie write",
      "browser cookie delete",
      "history api navigation",
      "window location call",
      "browser form submission",
      "browser link click",
      "browser navigation failure"
    ].includes(mechanism)
  ) {
    return touchesNewUrl || Boolean(target || source);
  }

  if (
    [
      "browser navigation request",
      "browser navigation response",
      "browser frame navigation"
    ].includes(mechanism)
  ) {
    return touchesNewUrl;
  }

  return touchesNewUrl;
}

function journeyEventSignature(event) {
  return [
    event.observedBy || "",
    event.mechanism || "",
    event.statusCode || "",
    event.source || "",
    event.target || ""
  ].join("::");
}

function buildLatestObservedDestination(finalHop, browserObservation) {
  const latestObservedEvent = findLatestObservedEvent(browserObservation.events || []);

  if (latestObservedEvent?.target) {
    const statusCode = resolveLatestObservedStatusCode(
      latestObservedEvent,
      browserObservation,
      finalHop
    );
    const target = latestObservedEvent.target;
    const isAppTarget = hasNonHttpScheme(target);

    return {
      url: target,
      statusCode,
      type: classifyObservedDestinationType(target, statusCode, finalHop.type),
      host: isAppTarget ? "native app" : safeUrlHost(target),
      details: describeUrl(target)
    };
  }

  if (browserObservation.finalUrl) {
    return {
      url: browserObservation.finalUrl,
      statusCode: browserObservation.finalStatusCode || finalHop.statusCode,
      type: classifyObservedDestinationType(
        browserObservation.finalUrl,
        browserObservation.finalStatusCode || finalHop.statusCode,
        finalHop.type
      ),
      host: safeUrlHost(browserObservation.finalUrl),
      details: browserObservation.finalDetails || describeUrl(browserObservation.finalUrl)
    };
  }

  return finalHop;
}

function findLatestObservedEvent(events) {
  return [...(events || [])]
    .reverse()
    .find((event) => {
      const target = String(event?.target || "");
      return Boolean(target) && target !== "about:blank";
    }) || null;
}

function resolveLatestObservedStatusCode(event, browserObservation, finalHop) {
  const eventStatus = normalizeObservedStatusCode(event?.statusCode);
  if (eventStatus !== null) {
    return eventStatus;
  }

  if (browserObservation.finalUrl && browserObservation.finalUrl === event?.target) {
    const browserStatus = normalizeObservedStatusCode(browserObservation.finalStatusCode);
    if (browserStatus !== null) {
      return browserStatus;
    }
  }

  if (finalHop?.url && finalHop.url === event?.target) {
    const finalHopStatus = normalizeObservedStatusCode(finalHop.statusCode);
    if (finalHopStatus !== null) {
      return finalHopStatus;
    }
  }

  return null;
}

function classifyObservedDestinationType(target, statusCode, fallbackType) {
  const storeType = classifyStoreTarget(target);
  if (storeType) {
    return storeType;
  }

  if (hasNonHttpScheme(target)) {
    return "app-target";
  }

  if (Number.isFinite(statusCode)) {
    if (statusCode >= 400) {
      return "error-page";
    }
    return "final-web";
  }

  if (["app-target", "app-store-target", "play-store-target"].includes(fallbackType)) {
    return "final-web";
  }

  return fallbackType || "final-web";
}

function normalizeObservedStatusCode(statusCode) {
  const value = Number(statusCode);
  return Number.isFinite(value) ? value : null;
}

function summarizeCombinedHosts(existingHosts, browserEvents, latestObservedDestination) {
  const hosts = new Set(existingHosts || []);

  (browserEvents || []).forEach((event) => {
    if (event.source) {
      hosts.add(safeUrlHost(event.source));
    }
    if (event.target && !hasNonHttpScheme(event.target)) {
      hosts.add(safeUrlHost(event.target));
    }
  });

  if (latestObservedDestination?.url && !hasNonHttpScheme(latestObservedDestination.url)) {
    hosts.add(safeUrlHost(latestObservedDestination.url));
  }

  return [...hosts].filter(Boolean).filter((host) => host !== "Unknown host");
}

function buildMergedUserOutcome({
  latestObservedDestination,
  handoffCount,
  redirectCount,
  hasError,
  browserObservation
}) {
  if (browserObservation.postLoadNavigationDetected && latestObservedDestination.type !== "app-target") {
    return "The user reached a successful document response, but the browser kept navigating after load, so the first 2xx page was not the real end of the journey.";
  }

  return buildUserOutcome({
    finalHop: latestObservedDestination,
    handoffCount,
    redirectCount,
    hasError
  });
}

function isSuccessfulDocumentStatus(statusCode) {
  const value = Number(statusCode);
  return Number.isFinite(value) && value >= 200 && value < 300;
}

function isRedirectLike(event) {
  const mechanism = String(event?.mechanism || "").toLowerCase();
  return (
    mechanism.includes("redirect") ||
    [
      "history api navigation",
      "window location call",
      "browser form submission",
      "browser link click",
      "browser frame navigation"
    ].includes(mechanism) ||
    [301, 302, 303, 307, 308].includes(Number(event?.statusCode))
  );
}

function isHandoffLike(event) {
  return (
    String(event?.mechanism || "").toLowerCase().includes("handoff") ||
    String(event?.mechanism || "").toLowerCase().includes("javascript") ||
    String(event?.mechanism || "").toLowerCase().includes("intent") ||
    hasNonHttpScheme(event?.target)
  );
}

module.exports = {
  DEVICE_PROFILES,
  DEFAULT_OPTIONS,
  TRACE_MODES,
  getTraceCapabilities,
  traceBatch,
  traceUrl,
  traceUrlViaFetch,
  normalizeTraceUrl,
  describeUrl,
  extractIntentFallbackUrl,
  extractMetaRefreshTarget,
  extractScriptNavigationTarget,
  extractAppLinkTargets,
  hasNonHttpScheme,
  isSuccessfulDocumentStatus
};

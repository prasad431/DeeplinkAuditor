const state = {
  traces: [],
  selectedId: null,
  mode: "simple",
  detailSection: "overview",
  search: "",
  showOnlyIssues: false,
  showOnlyHandoffs: false,
  backendReady: false,
  isLoading: false,
  traceModes: [],
  exportFormats: [],
  importCandidates: [],
  importedFiles: []
};

const els = {
  loadSavedTracesButton: document.querySelector("#loadSavedTracesButton"),
  clearSavedTracesButton: document.querySelector("#clearSavedTracesButton"),
  runTraceButton: document.querySelector("#runTraceButton"),
  runTraceButtonSecondary: document.querySelector("#runTraceButtonSecondary"),
  urlInput: document.querySelector("#urlInput"),
  bulkImportInput: document.querySelector("#bulkImportInput"),
  clearImportedLinksButton: document.querySelector("#clearImportedLinksButton"),
  importSummary: document.querySelector("#importSummary"),
  importReviewPanel: document.querySelector("#importReviewPanel"),
  deviceProfileSelect: document.querySelector("#deviceProfileSelect"),
  traceModeSelect: document.querySelector("#traceModeSelect"),
  appleAppIdsInput: document.querySelector("#appleAppIdsInput"),
  androidPackagesInput: document.querySelector("#androidPackagesInput"),
  traceMessage: document.querySelector("#traceMessage"),
  backendStatus: document.querySelector("#backendStatus"),
  simpleModeButton: document.querySelector("#simpleModeButton"),
  technicalModeButton: document.querySelector("#technicalModeButton"),
  searchInput: document.querySelector("#searchInput"),
  showOnlyIssues: document.querySelector("#showOnlyIssues"),
  showOnlyHandoffs: document.querySelector("#showOnlyHandoffs"),
  metricsGrid: document.querySelector("#metricsGrid"),
  traceList: document.querySelector("#traceList"),
  traceCount: document.querySelector("#traceCount"),
  emptyState: document.querySelector("#emptyState"),
  detailView: document.querySelector("#detailView"),
  traceCardTemplate: document.querySelector("#traceCardTemplate")
};

const TAP_TARGET_LINK_SELECTOR = "[data-interactive-link='true']";
const URL_PATTERN =
  /(?:https?:\/\/|intent:|itms-apps:\/\/|itms-services:\/\/|market:\/\/|android-app:\/\/|[a-z][a-z0-9+.-]*:\/\/)[^\s<>"']+/gi;
const BLOCKED_LINK_SCHEMES = new Set(["javascript", "data", "vbscript", "file"]);

const DEFAULT_EXPORT_FORMATS = [
  { id: "html", label: "HTML", available: true },
  { id: "pdf", label: "PDF", available: true },
  { id: "doc", label: "Document", available: true },
  { id: "png", label: "PNG Flow", available: true },
  { id: "jpeg", label: "JPEG Flow", available: true }
];
const IMPORT_SUPPORT = globalThis.DeeplinkBulkImport || null;

function deriveTrace(trace) {
  const events = Array.isArray(trace.events) ? trace.events : [];
  const browserObservation = trace.browserObservation || null;
  const browserEvents = Array.isArray(browserObservation?.events) ? browserObservation.events : [];
  const journeyEvents = Array.isArray(trace.journeyEvents) && trace.journeyEvents.length
    ? trace.journeyEvents
    : buildJourneyEvents(events, browserEvents);
  const finalHop = trace.finalHop || {};
  const latestObservedDestination = deriveLatestObservedDestination(
    trace,
    finalHop,
    browserObservation,
    journeyEvents
  );
  const aggregate = trace.aggregate || {
    uniqueHosts: [],
    uniqueHostCount: 0,
    totalSetCookies: 0,
    totalSentCookies: 0,
    totalRequestHeaders: 0,
    totalResponseHeaders: 0,
    totalBodyBytesSampled: 0,
    totalQueryParams: 0,
    queryParamKeys: [],
    finalCookieJarSize: 0
  };
  const redirectCount = journeyEvents.filter((event) => isRedirectLike(event)).length;
  const handoffCount = journeyEvents.filter((event) => isHandoffLike(event)).length;
  const statusCodes = journeyEvents
    .map((event) => Number(event.statusCode))
    .filter((statusCode) => Number.isFinite(statusCode));
  const hasSuccessful2xx =
    statusCodes.some((statusCode) => statusCode >= 200 && statusCode < 300) ||
    isSuccessfulDocumentStatus(finalHop.statusCode) ||
    isSuccessfulDocumentStatus(latestObservedDestination?.statusCode);
  const hasIssue =
    trace.verdict?.tone === "danger" ||
    trace.verdict?.tone === "warn" ||
    redirectCount > 1 ||
    journeyEvents.some((event) =>
      ["javascript navigation", "meta refresh", "intent fallback"].includes(
        String(event?.mechanism || "").toLowerCase()
      )
    ) ||
    journeyEvents.some((event) =>
      ["history api navigation", "window location call", "browser form submission", "browser app launch attempt"].includes(
        String(event?.mechanism || "").toLowerCase()
      )
    ) ||
    journeyEvents.some((event) => Number(event?.statusCode) >= 400);
  const host = safeUrlHost(trace.inputUrl);
  const searchCorpus = buildSearchCorpus(trace);
  const hopTimeline = buildHopTimeline(trace.inputUrl, journeyEvents);

  return {
    ...trace,
    events,
    browserObservation,
    browserEvents,
    journeyEvents,
    finalHop,
    latestObservedDestination,
    aggregate,
    redirectCount,
    handoffCount,
    browserEventCount: browserEvents.length,
    hopTimeline,
    hopCount: hopTimeline.length,
    cookieMutationCount: countCookieMutationEvents(journeyEvents),
    totalSteps: journeyEvents.length,
    hasSuccessful2xx,
    hasIssue,
    inputHost: host,
    searchCorpus
  };
}

function buildSearchCorpus(trace) {
  const tokens = [];
  collectSearchTokens(trace, tokens);
  return tokens.join(" ").toLowerCase();
}

function collectSearchTokens(value, tokens, depth = 0) {
  if (depth > 6 || value === null || value === undefined) {
    return;
  }

  if (typeof value === "string") {
    if (value.trim()) {
      tokens.push(value.slice(0, 800));
    }
    return;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    tokens.push(String(value));
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectSearchTokens(item, tokens, depth + 1));
    return;
  }

  if (typeof value === "object") {
    Object.values(value).forEach((item) => collectSearchTokens(item, tokens, depth + 1));
  }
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
    String(event?.kind || "").toLowerCase() === "redirect" ||
    [301, 302, 303, 307, 308].includes(Number(event?.statusCode))
  );
}

function isHandoffLike(event) {
  const mechanism = String(event?.mechanism || "").toLowerCase();
  const target = String(event?.target || "").toLowerCase();
  return (
    mechanism.includes("handoff") ||
    mechanism.includes("javascript") ||
    mechanism.includes("intent") ||
    mechanism.includes("app link") ||
    target.startsWith("intent:") ||
    hasNonHttpScheme(target)
  );
}

function hasNonHttpScheme(target) {
  if (!target) {
    return false;
  }

  const schemeMatch = target.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!schemeMatch) {
    return false;
  }

  const scheme = schemeMatch[1].toLowerCase();
  return scheme !== "http" && scheme !== "https";
}

function safeUrlHost(value) {
  try {
    return new URL(value).host;
  } catch (_error) {
    return "Unknown host";
  }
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

function truncateMiddle(value, maxLength = 56) {
  const text = String(value || "");
  if (!text || text.length <= maxLength) {
    return text;
  }

  const lead = Math.max(16, Math.floor((maxLength - 1) / 2));
  const tail = Math.max(10, maxLength - lead - 1);
  return `${text.slice(0, lead)}\u2026${text.slice(-tail)}`;
}

function compactPathname(pathname, maxSegments = 2) {
  const normalized = String(pathname || "").split("?")[0].split("#")[0];
  if (!normalized || normalized === "/") {
    return "";
  }

  const segments = normalized.split("/").filter(Boolean);
  if (!segments.length) {
    return "";
  }

  const visibleSegments = segments.slice(-Math.max(1, maxSegments));
  const prefix = segments.length > visibleSegments.length ? "\u2026/" : "/";
  return `${prefix}${visibleSegments.join("/")}`;
}

function buildDisplayTraceTitle(trace) {
  const details = trace?.inputDetails || describeUrl(trace?.inputUrl || "");
  const host = details?.host || trace?.inputHost || "";
  const pathname = compactPathname(details?.pathname);
  const labelFallback = String(trace?.label || trace?.inputUrl || "Untitled trace");
  const rawTitle = `${host}${pathname}`.trim() || labelFallback;
  const sanitizedTitle = rawTitle.replace(/[?#].*$/, "");
  return truncateMiddle(sanitizedTitle, 40);
}

function buildDisplayTraceSubtitle(trace) {
  const details = trace?.inputDetails || describeUrl(trace?.inputUrl || "");
  const parts = [];

  if (details?.scheme) {
    parts.push(details.scheme.toUpperCase());
  }

  const queryCount = Number(details?.queryParams?.length || 0);
  if (queryCount > 0) {
    parts.push(`${queryCount} ${queryCount === 1 ? "parameter" : "parameters"}`);
  }

  if (trace?.execution?.usedMode) {
    parts.push(`${String(trace.execution.usedMode)} mode`);
  }

  return parts.join(" • ");
}

function isSuccessfulDocumentStatus(statusCode) {
  const value = Number(statusCode);
  return Number.isFinite(value) && value >= 200 && value < 300;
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
      "browser iframe navigation",
      "browser message bridge",
      "browser service worker"
    ].includes(mechanism)
  ) {
    return false;
  }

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

const NON_HOP_JOURNEY_MECHANISMS = new Set([
  "browser cookie write",
  "browser cookie delete",
  "browser message bridge",
  "browser service worker",
  "browser iframe navigation"
]);

function isCookieMutationEvent(event) {
  const mechanism = String(event?.mechanism || "").toLowerCase();
  const kind = String(event?.kind || "").toLowerCase();
  return NON_HOP_JOURNEY_MECHANISMS.has(mechanism) || kind === "cookie";
}

function isHopJourneyEvent(event) {
  return !isCookieMutationEvent(event);
}

function countHopEvents(events) {
  return buildHopTimeline("", events).length;
}

function countCookieMutationEvents(events) {
  return (events || []).filter((event) => isCookieMutationEvent(event)).length;
}

function getHopJourneyEvents(trace) {
  if (Array.isArray(trace?.hopTimeline) && trace.hopTimeline.length) {
    return trace.hopTimeline;
  }
  return buildHopTimeline(trace?.inputUrl || "", Array.isArray(trace?.journeyEvents) ? trace.journeyEvents : []);
}

function getCookieMutationEvents(trace) {
  const events = [
    ...(Array.isArray(trace?.journeyEvents) ? trace.journeyEvents : []),
    ...(Array.isArray(trace?.browserObservation?.events) ? trace.browserObservation.events : [])
  ];
  const seen = new Set();

  return events.filter((event) => {
    if (!isCookieMutationEvent(event)) {
      return false;
    }

    const cookieNames = Array.isArray(event?.response?.setCookies)
      ? event.response.setCookies.map((cookie) => cookie?.name || "").join(",")
      : "";
    const signature = [
      event?.mechanism || "",
      event?.source || "",
      event?.target || "",
      cookieNames,
      (event?.response?.setCookieHeaders || []).join("|")
    ].join("::");

    if (seen.has(signature)) {
      return false;
    }

    seen.add(signature);
    return true;
  });
}

function buildHopTimeline(inputUrl, events) {
  const normalizedInputUrl = String(inputUrl || "").trim();
  const sourceEvents = Array.isArray(events) ? events : [];
  const hopUrls = [];

  if (normalizedInputUrl) {
    hopUrls.push(normalizedInputUrl);
  }

  sourceEvents.forEach((event) => {
    const candidates = getVisitedDestinationCandidates(event);
    candidates.forEach((candidate) => {
      if (!candidate || candidate === "about:blank") {
        return;
      }

      if (hopUrls[hopUrls.length - 1] === candidate) {
        return;
      }

      hopUrls.push(candidate);
    });
  });

  return hopUrls.map((url, index) => buildHopEvent(url, index, normalizedInputUrl, sourceEvents, hopUrls[index - 1] || ""));
}

function shouldTreatEventAsHopCandidate(event) {
  if (!event || isCookieMutationEvent(event)) {
    return false;
  }

  const mechanism = String(event?.mechanism || "").toLowerCase();
  const target = getHopCandidateTarget(event);
  if (!target) {
    return false;
  }

  if (mechanism === "browser navigation request") {
    return false;
  }

  if (mechanism === "browser navigation failure") {
    return false;
  }

  return true;
}

function getVisitedDestinationCandidates(event) {
  if (!shouldTreatEventAsHopCandidate(event)) {
    return [];
  }

  const mechanism = String(event?.mechanism || "").toLowerCase();
  const source = String(event?.source || "").trim();
  const target = getHopCandidateTarget(event);
  const candidates = [];

  if (mechanism === "document load") {
    if (source) {
      candidates.push(source);
    }
    return candidates;
  }

  if (
    mechanism === "http redirect" ||
    mechanism === "http redirect + app handoff" ||
    mechanism === "browser navigation response"
  ) {
    if (source) {
      candidates.push(source);
    }
    if (hasNonHttpScheme(target) && isHandoffLike(event)) {
      candidates.push(target);
    }
    return candidates;
  }

  if (mechanism === "browser frame navigation" || mechanism === "history api navigation") {
    if (target) {
      candidates.push(target);
    }
    return candidates;
  }

  if (
    mechanism === "intent fallback" ||
    mechanism === "meta refresh" ||
    mechanism === "javascript navigation" ||
    mechanism === "browser app launch attempt" ||
    mechanism === "window location call" ||
    mechanism === "browser form submission" ||
    mechanism === "browser link click"
  ) {
    if (hasNonHttpScheme(target)) {
      candidates.push(target);
    }
    return candidates;
  }

  if (source) {
    candidates.push(source);
  } else if (target) {
    candidates.push(target);
  }

  return candidates;
}

function getHopCandidateTarget(event) {
  return String(
    event?.target || event?.navigation?.resolvedTarget || event?.response?.resolvedLocation || ""
  ).trim();
}

function buildHopEvent(url, hopIndex, inputUrl, events, previousUrl) {
  const relatedEvents = (events || []).filter((event) => {
    const source = String(event?.source || "").trim();
    const target = getHopCandidateTarget(event);
    return source === url || target === url;
  });

  const primaryEvent =
    pickPrimaryHopEvent(url, relatedEvents) ||
    null;
  const sourceUrl = previousUrl || inputUrl || primaryEvent?.source || url;
  const observedBy = primaryEvent?.observedBy || (hopIndex === 0 ? "fetch" : "journey");
  const title = buildHopTitle(url, hopIndex, inputUrl, primaryEvent);
  const mechanism = buildHopMechanism(hopIndex, inputUrl, primaryEvent);
  const statusCode = resolveHopStatusCode(url, primaryEvent, relatedEvents);
  const request = resolveHopRequest(url, primaryEvent, relatedEvents);
  const response = resolveHopResponse(url, primaryEvent, relatedEvents);
  const navigation = resolveHopNavigation(url, primaryEvent, relatedEvents);
  const evidence = buildHopEvidence(relatedEvents);
  const notes = buildHopNote(url, hopIndex, inputUrl, primaryEvent, relatedEvents);
  const kind = classifyHopKind(url, primaryEvent);

  return {
    step: hopIndex + 1,
    stepLabel: String(hopIndex + 1).padStart(2, "0"),
    isHop: true,
    kind,
    title,
    source: sourceUrl,
    target: url,
    statusCode: statusCode ?? "",
    mechanism,
    notes,
    durationMs: resolveHopDuration(primaryEvent, relatedEvents),
    evidence,
    request,
    response,
    navigation,
    observedBy
  };
}

function pickPrimaryHopEvent(url, relatedEvents) {
  const scoredEvents = (relatedEvents || []).map((event) => ({
    event,
    score: scoreEventForHop(url, event)
  }));

  scoredEvents.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    return (left.event?.step || 0) - (right.event?.step || 0);
  });

  return scoredEvents[0]?.event || null;
}

function scoreEventForHop(url, event) {
  const target = getHopCandidateTarget(event);
  const source = String(event?.source || "").trim();
  const mechanism = String(event?.mechanism || "").toLowerCase();
  const statusCode = normalizeObservedStatusCode(event?.statusCode);
  let score = 0;

  if (target === url) {
    score += 60;
  }
  if (source === url) {
    score += 20;
  }
  if (statusCode !== null) {
    score += 10;
  }
  if (mechanism === "document load") {
    score += 80;
  }
  if (mechanism === "browser navigation response") {
    score += 60;
  }
  if (mechanism === "http redirect") {
    score += source === url ? 55 : 15;
  }
  if (mechanism === "http redirect + app handoff") {
    score += source === url ? 55 : 20;
  }
  if (mechanism === "meta refresh" || mechanism === "javascript navigation" || mechanism === "intent fallback") {
    score += 30;
  }
  if (mechanism === "browser frame navigation" || mechanism === "history api navigation") {
    score += 35;
  }
  if (mechanism === "browser app launch attempt") {
    score += 45;
  }
  if (mechanism === "window location call" || mechanism === "browser form submission" || mechanism === "browser link click") {
    score += 25;
  }
  if (mechanism === "browser navigation request" || mechanism === "browser navigation failure") {
    score -= 100;
  }

  return score;
}

function buildHopTitle(url, hopIndex, inputUrl, primaryEvent) {
  if (hopIndex === 0 && url === inputUrl) {
    return "Starting destination";
  }

  if (hasNonHttpScheme(url)) {
    return "App or custom-scheme destination";
  }

  if (String(primaryEvent?.mechanism || "").toLowerCase() === "intent fallback") {
    return "Browser fallback destination";
  }

  return "Visited destination";
}

function buildHopMechanism(hopIndex, inputUrl, primaryEvent) {
  if (hopIndex === 0 && inputUrl) {
    return "Journey Start";
  }
  if (hasNonHttpScheme(primaryEvent?.target || "")) {
    return "App handoff destination";
  }
  return "Visited destination";
}

function resolveHopStatusCode(url, primaryEvent, relatedEvents) {
  const primaryStatus = statusCodeForHop(url, primaryEvent);
  if (primaryStatus !== null) {
    return primaryStatus;
  }

  for (const event of relatedEvents || []) {
    const candidateStatus = statusCodeForHop(url, event);
    if (candidateStatus !== null) {
      return candidateStatus;
    }
  }

  return null;
}

function statusCodeForHop(url, event) {
  if (!event) {
    return null;
  }

  const statusCode = normalizeObservedStatusCode(event?.statusCode);
  if (statusCode === null) {
    return null;
  }

  const source = String(event?.source || "").trim();
  const target = getHopCandidateTarget(event);
  if (target === url && source !== url && isRedirectLike(event)) {
    return null;
  }

  if (source === url || target === url) {
    return statusCode;
  }

  return null;
}

function resolveHopRequest(url, primaryEvent, relatedEvents) {
  const requestFromPrimary = requestSnapshotForHop(url, primaryEvent);
  if (requestFromPrimary) {
    return requestFromPrimary;
  }

  for (const event of relatedEvents || []) {
    const candidate = requestSnapshotForHop(url, event);
    if (candidate) {
      return candidate;
    }
  }

  return null;
}

function requestSnapshotForHop(url, event) {
  if (!event?.request) {
    return null;
  }

  const source = String(event?.source || "").trim();
  const target = getHopCandidateTarget(event);

  if (target === url && source !== url && isRedirectLike(event)) {
    return null;
  }

  if (source === url || target === url) {
    return event.request;
  }

  return null;
}

function resolveHopResponse(url, primaryEvent, relatedEvents) {
  const responseFromPrimary = responseSnapshotForHop(url, primaryEvent);
  if (responseFromPrimary) {
    return responseFromPrimary;
  }

  for (const event of relatedEvents || []) {
    const candidate = responseSnapshotForHop(url, event);
    if (candidate) {
      return candidate;
    }
  }

  return null;
}

function responseSnapshotForHop(url, event) {
  if (!event?.response) {
    return null;
  }

  const source = String(event?.source || "").trim();
  const target = getHopCandidateTarget(event);

  if (target === url && source !== url && isRedirectLike(event)) {
    return null;
  }

  if (source === url || target === url) {
    return event.response;
  }

  return null;
}

function resolveHopNavigation(url, primaryEvent, relatedEvents) {
  const navigationFromPrimary = navigationSnapshotForHop(url, primaryEvent);
  if (navigationFromPrimary) {
    return navigationFromPrimary;
  }

  for (const event of relatedEvents || []) {
    const candidate = navigationSnapshotForHop(url, event);
    if (candidate) {
      return candidate;
    }
  }

  return null;
}

function navigationSnapshotForHop(url, event) {
  if (!event?.navigation) {
    return null;
  }

  const target = getHopCandidateTarget(event);
  if (target === url || String(event?.source || "").trim() === url) {
    return event.navigation;
  }

  return null;
}

function buildHopEvidence(relatedEvents) {
  const evidence = [];
  const seen = new Set();

  (relatedEvents || []).forEach((event) => {
    if (event?.mechanism) {
      const label = `Observed event: ${event.mechanism}`;
      if (!seen.has(label)) {
        seen.add(label);
        evidence.push(label);
      }
    }

    (event?.evidence || []).forEach((item) => {
      const label = String(item || "").trim();
      if (label && !seen.has(label)) {
        seen.add(label);
        evidence.push(label);
      }
    });
  });

  return evidence;
}

function buildHopNote(url, hopIndex, inputUrl, primaryEvent, relatedEvents) {
  if (hopIndex === 0 && url === inputUrl) {
    const redirectingEvent = (relatedEvents || []).find((event) => String(event?.source || "").trim() === url && isRedirectLike(event));
    if (redirectingEvent) {
      return "The trace started here, and this destination redirected the journey onward.";
    }
    return "The trace started on this destination.";
  }

  if (hasNonHttpScheme(url)) {
    return "The journey attempted to hand off into an app, store, or custom-scheme destination.";
  }

   const redirectingEvent = (relatedEvents || []).find(
    (event) => String(event?.source || "").trim() === url && isRedirectLike(event)
  );
  if (redirectingEvent?.target && redirectingEvent.target !== url) {
    return `The journey moved to this destination, and it redirected onward to ${redirectingEvent.target}.`;
  }

  const successfulLoad = (relatedEvents || []).find((event) => {
    const source = String(event?.source || "").trim();
    return source === url && isSuccessfulDocumentStatus(event?.statusCode);
  });
  if (successfulLoad) {
    return "The journey moved to this destination and the browser loaded it successfully.";
  }

  if (primaryEvent?.notes) {
    return primaryEvent.notes;
  }

  return "The journey moved to this destination.";
}

function classifyHopKind(url, primaryEvent) {
  if (hasNonHttpScheme(url)) {
    return "handoff";
  }
  return primaryEvent?.kind || "final";
}

function resolveHopDuration(primaryEvent, relatedEvents) {
  if (Number(primaryEvent?.durationMs) > 0) {
    return primaryEvent.durationMs;
  }

  const finiteDurations = (relatedEvents || [])
    .map((event) => Number(event?.durationMs))
    .filter((durationMs) => Number.isFinite(durationMs) && durationMs > 0);

  return finiteDurations.length ? finiteDurations[finiteDurations.length - 1] : 0;
}

function getBrowserHopObservationCount(trace) {
  const browserEvents = Array.isArray(trace?.browserEvents) ? trace.browserEvents : [];
  const hopTimeline = buildHopTimeline(trace?.inputUrl || "", browserEvents);
  return Math.max(0, hopTimeline.length - (trace?.inputUrl ? 1 : 0));
}

function hasBrowserJourneyContinuation(trace) {
  return getBrowserHopObservationCount(trace) > 0;
}

function getImmediateNextHop(trace) {
  return Array.isArray(trace?.hopTimeline) && trace.hopTimeline.length > 1 ? trace.hopTimeline[1] : null;
}

function deriveLatestObservedDestination(trace, finalHop, browserObservation, journeyEvents) {
  const latestEvent = findLatestObservedEvent(journeyEvents);
  if (latestEvent?.target) {
    const statusCode = resolveLatestObservedStatusCode(latestEvent, browserObservation, finalHop);
    const target = latestEvent.target;
    return {
      url: target,
      statusCode,
      type: classifyObservedDestinationType(target, statusCode, finalHop.type),
      host: hasNonHttpScheme(target) ? "native app" : safeUrlHost(target),
      details: describeUrl(target)
    };
  }

  if (trace.latestObservedDestination?.url) {
    return trace.latestObservedDestination;
  }

  if (browserObservation?.finalUrl) {
    return {
      url: browserObservation.finalUrl,
      statusCode: browserObservation.finalStatusCode ?? finalHop.statusCode ?? null,
      type: hasNonHttpScheme(browserObservation.finalUrl)
        ? "app-target"
        : finalHop.type || "final-web",
      host: hasNonHttpScheme(browserObservation.finalUrl)
        ? "native app"
        : safeUrlHost(browserObservation.finalUrl),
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

  if (browserObservation?.finalUrl && browserObservation.finalUrl === event?.target) {
    const browserStatus = normalizeObservedStatusCode(browserObservation.finalStatusCode);
    if (browserStatus !== null) {
      return browserStatus;
    }
  }

  if (finalHop?.url && finalHop.url === event?.target) {
    const hopStatus = normalizeObservedStatusCode(finalHop.statusCode);
    if (hopStatus !== null) {
      return hopStatus;
    }
  }

  return null;
}

function classifyObservedDestinationType(target, statusCode, fallbackType) {
  if (hasNonHttpScheme(target)) {
    return "app-target";
  }

  if (Number.isFinite(statusCode)) {
    return statusCode >= 400 ? "error-page" : "final-web";
  }

  if (fallbackType === "app-target") {
    return "final-web";
  }

  return fallbackType || "final-web";
}

function normalizeObservedStatusCode(statusCode) {
  const value = Number(statusCode);
  return Number.isFinite(value) ? value : null;
}

function setTraceMessage(text, tone = "") {
  els.traceMessage.textContent = text;
  els.traceMessage.className = "status-line";
  if (tone) {
    els.traceMessage.classList.add(`is-${tone}`);
  }
}

function setBackendStatus(text, tone = "info") {
  els.backendStatus.textContent = text;
  els.backendStatus.className = "badge";
  els.backendStatus.dataset.tone = tone;
}

function setLoading(isLoading) {
  state.isLoading = isLoading;
  els.runTraceButton.disabled = isLoading;
  if (els.runTraceButtonSecondary) {
    els.runTraceButtonSecondary.disabled = isLoading;
  }
  if (els.bulkImportInput) {
    els.bulkImportInput.disabled = isLoading;
  }
  if (els.clearImportedLinksButton) {
    els.clearImportedLinksButton.disabled = isLoading || !state.importCandidates.length;
  }
  els.loadSavedTracesButton.disabled = isLoading;
  els.clearSavedTracesButton.disabled = isLoading;
  els.runTraceButton.textContent = isLoading ? "Tracing..." : "Run Live Trace";
  if (els.runTraceButtonSecondary) {
    els.runTraceButtonSecondary.textContent = isLoading ? "Tracing..." : "Run Live Trace";
  }
}

function setDefaultTraceMessage() {
  setTraceMessage(
    "Step 1: paste URLs or import files. Step 2: review any extracted links. Step 3: choose the device and run a live trace.",
    "success"
  );
}

function loadTraces(traces, selectedId = null) {
  const previousSelectedId = state.selectedId;
  state.traces = traces.map(deriveTrace);
  state.selectedId =
    selectedId || state.selectedId || state.traces[0]?.id || null;
  if (state.selectedId && !state.traces.some((trace) => trace.id === state.selectedId)) {
    state.selectedId = state.traces[0]?.id || null;
  }
  if (!state.traces.length || state.selectedId !== previousSelectedId) {
    state.detailSection = "overview";
  }
  render();
}

function filterTraces() {
  return state.traces.filter((trace) => {
    const matchesSearch =
      !state.search || trace.searchCorpus.includes(state.search.toLowerCase());
    const matchesIssue = !state.showOnlyIssues || trace.hasIssue;
    const matchesHandoff = !state.showOnlyHandoffs || trace.handoffCount > 0;
    return matchesSearch && matchesIssue && matchesHandoff;
  });
}

function render() {
  const visibleTraces = filterTraces();
  document.body.classList.toggle("has-traces", state.traces.length > 0);
  document.body.classList.toggle("has-visible-traces", visibleTraces.length > 0);
  renderImportReview();
  renderMetrics(visibleTraces);
  renderTraceList(visibleTraces);
  renderDetails(visibleTraces);
}

function renderMetrics(traces) {
  els.metricsGrid.innerHTML = "";

  if (!traces.length) {
    const card = document.createElement("article");
    card.className = "metric-placeholder";
    card.innerHTML = `
      <span class="metric-label">Workspace state</span>
      <strong class="metric-value">Ready</strong>
      <div class="metric-caption">Paste URLs, choose the profile, and run a trace.</div>
    `;
    els.metricsGrid.append(card);
    return;
  }

  const metrics = [
    {
      label: "Trace sessions",
      value: traces.length,
      caption: "Independent sessions"
    },
    {
      label: "Browser continuation",
      value: traces.filter((trace) => trace.browserEventCount > 0).length,
      caption: "Browser kept moving"
    },
    {
      label: "App handoff clues",
      value: traces.filter((trace) => trace.handoffCount > 0).length,
      caption: "App, store, or intent clues"
    },
    {
      label: "Needs attention",
      value: traces.filter((trace) => trace.hasIssue).length,
      caption: "Blockers or friction"
    },
    {
      label: "Observed hosts",
      value: traces.reduce((sum, trace) => sum + (trace.aggregate?.uniqueHostCount || 0), 0),
      caption: "Distinct services"
    }
  ];

  metrics.forEach((metric) => {
    const card = document.createElement("div");
    card.className = "metric-card";
    card.innerHTML = `
      <span class="metric-label">${metric.label}</span>
      <strong class="metric-value">${metric.value}</strong>
      <div class="summary-copy">${metric.caption}</div>
    `;
    els.metricsGrid.append(card);
  });
}

function renderTraceList(traces) {
  els.traceList.innerHTML = "";
  els.traceCount.textContent = `${traces.length} loaded`;

  if (!traces.length) {
    const empty = document.createElement("div");
    empty.className = "summary-card";
    empty.innerHTML = `
      <strong>0</strong>
      <span>No trace sessions are loaded</span>
      <div class="summary-copy">Paste one or more URLs, choose a device profile, and run a live trace to populate this list.</div>
    `;
    els.traceList.append(empty);
    return;
  }

  traces.forEach((trace, index) => {
    const fragment = els.traceCardTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".trace-card");
    const severity = fragment.querySelector(".trace-severity");
    const traceUrl = fragment.querySelector(".trace-url");

    fragment.querySelector(".trace-platform").textContent =
      `${trace.platform || "Unknown profile"} • URL ${index + 1}`;
    severity.textContent = trace.verdict?.label || "Unclassified";
    severity.className = "badge trace-severity";
    severity.dataset.tone = trace.verdict?.tone || "info";
    fragment.querySelector(".trace-title").textContent = buildDisplayTraceTitle(trace);
    traceUrl.innerHTML = trace.inputUrl
      ? renderStandaloneLink(trace.inputUrl, "ui-link-mono ui-link-inline")
      : escapeHtml("No URL provided");

    const meta = fragment.querySelector(".trace-card-meta");
    [
      `${trace.hopCount || trace.totalSteps} hops`,
      `${trace.aggregate?.uniqueHostCount || 0} hosts`,
      `${trace.browserEventCount || 0} browser observations`,
      `${trace.aggregate?.totalSetCookies || 0} cookie updates`,
      `${trace.latestObservedDestination?.statusCode || trace.finalHop?.statusCode || "n/a"} latest`
    ].forEach((item) => {
      const span = document.createElement("span");
      span.textContent = item;
      meta.append(span);
    });

    if (trace.id === state.selectedId) {
      card.classList.add("is-selected");
    }

    card.setAttribute("aria-pressed", String(trace.id === state.selectedId));
    card.setAttribute(
      "aria-label",
      [
        `Open trace ${index + 1}`,
        trace.label || "Untitled trace",
        trace.inputUrl || "No URL",
        `${trace.hopCount || trace.totalSteps} hops`,
        `${trace.browserEventCount || 0} browser observations`,
        `${trace.latestObservedDestination?.statusCode || trace.finalHop?.statusCode || "n/a"} latest status`
      ].join(", ")
    );

    const openTrace = () => {
      state.selectedId = trace.id;
      state.detailSection = "overview";
      render();
    };

    card.addEventListener("click", (event) => {
      if (event.target.closest(TAP_TARGET_LINK_SELECTOR)) {
        return;
      }
      openTrace();
    });

    card.addEventListener("keydown", (event) => {
      if (event.target.closest(TAP_TARGET_LINK_SELECTOR)) {
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openTrace();
      }
    });

    els.traceList.append(fragment);
  });
}

function renderDetails(visibleTraces) {
  const selectedTrace =
    visibleTraces.find((trace) => trace.id === state.selectedId) ||
    visibleTraces[0] ||
    null;

  if (!selectedTrace) {
    els.emptyState.classList.remove("is-hidden");
    els.detailView.classList.add("is-hidden");
    els.detailView.innerHTML = "";
    return;
  }

  state.selectedId = selectedTrace.id;
  els.emptyState.classList.add("is-hidden");
  els.detailView.classList.remove("is-hidden");

  const summaryText = buildUiSummary(selectedTrace, state.mode);
  const displayTitle = buildDisplayTraceTitle(selectedTrace);
  const displaySubtitle = buildDisplayTraceSubtitle(selectedTrace);

  const modeNote =
    state.mode === "technical"
      ? "Technical view keeps all request, cookie, and evidence detail visible."
      : "Simple view keeps the journey easy to scan.";

  const signals = selectedTrace.detectedSignals?.length
    ? selectedTrace.detectedSignals
    : ["No special signals detected"];

  const artifacts = selectedTrace.artifacts?.length
    ? selectedTrace.artifacts
    : ["No extra artifacts were captured"];
  const renderableJourneyEvents = getRenderableJourneyEvents(selectedTrace);
  const detailSections = getDetailSections();

  if (!detailSections.some((section) => section.id === state.detailSection)) {
    state.detailSection = "overview";
  }

  els.detailView.innerHTML = `
    <article class="detail-header detail-header-enterprise">
      <div class="detail-topbar">
        ${renderBadge(selectedTrace.verdict?.label || "Unclassified", selectedTrace.verdict?.tone || "info")}
        <span class="pill">${escapeHtml(selectedTrace.platform || "Unknown profile")}</span>
        <span class="pill">${escapeHtml(selectedTrace.inputHost)}</span>
        <span class="pill">Engine: ${escapeHtml(selectedTrace.execution?.usedMode || "fetch")}</span>
        <span class="pill">Independent trace session</span>
      </div>
      <div class="detail-header-grid">
        <div class="detail-header-main">
          <div class="detail-header-row">
            <div>
              <h2 class="detail-title">${escapeHtml(displayTitle)}</h2>
              ${
                displaySubtitle
                  ? `<div class="detail-title-support">${escapeHtml(displaySubtitle)}</div>`
                  : ""
              }
              <div class="detail-url">${renderStandaloneLink(selectedTrace.inputUrl || "", "ui-link-mono ui-link-inline")}</div>
            </div>
          </div>
          <p class="summary-copy">${linkifyText(summaryText || "")}</p>
        </div>
        <aside class="detail-insight-grid" aria-label="Selected trace highlights">
          ${renderInsightCard("Journey hops", String(selectedTrace.hopCount || selectedTrace.totalSteps || 0))}
          ${renderInsightCard("Observed hosts", String(selectedTrace.aggregate?.uniqueHostCount || 0))}
          ${renderInsightCard("Cookie updates", String(selectedTrace.aggregate?.totalSetCookies || 0))}
          ${renderInsightCard("Browser events", String(selectedTrace.browserEventCount || 0))}
        </aside>
      </div>
      <div class="summary-bar">
        <span class="pill">Mode: ${state.mode === "technical" ? "Technical" : "Simple"}</span>
        <span class="pill">Started: ${formatTimestamp(selectedTrace.startedAt)}</span>
        <span class="pill">Completed: ${formatTimestamp(selectedTrace.completedAt)}</span>
        <span class="pill">Latest status: ${escapeHtml(String(selectedTrace.latestObservedDestination?.statusCode || selectedTrace.finalHop?.statusCode || "n/a"))}</span>
      </div>
      <div class="detail-header-lower">
        ${renderExportStrip(selectedTrace)}
        <div class="detail-guidance">
          <span class="section-title">Operator note</span>
          <p class="detail-helper">${escapeHtml(modeNote)}</p>
        </div>
      </div>
      ${renderJourneyCoverageNotice(selectedTrace)}
    </article>

    <section class="detail-canvas">
      ${renderDetailNavigation(detailSections)}
      ${renderActiveDetailSection(selectedTrace, renderableJourneyEvents, signals, artifacts)}
    </section>
  `;

  els.detailView.querySelectorAll(".detail-nav-button").forEach((button) => {
    button.addEventListener("click", () => {
      state.detailSection = button.dataset.section;
      render();
      els.detailView.querySelector("#detailSectionPanel")?.focus();
    });
  });

  els.detailView.querySelectorAll(".export-button").forEach((button) => {
    button.addEventListener("click", () =>
      downloadTraceExport(button.dataset.traceId, button.dataset.format, button)
    );
  });
}

function getDetailSections() {
  const sections = [
    {
      id: "overview",
      label: "Summary",
      description: "Outcome, coverage, and key destinations."
    },
    {
      id: "journey",
      label: "Timeline",
      description: "Visited destinations in order."
    }
  ];

  if (state.mode === "technical") {
    sections.push({
      id: "technical",
      label: "Headers and cookies",
      description: "Headers, cookies, parameters, and request evidence."
    });
  }

  sections.push(
    {
      id: "browser",
      label: "Browser behavior",
      description: "Post-load browser continuation and observer output."
    },
    {
      id: "artifacts",
      label: "Signals and notes",
      description: "Signals, notes, and artifacts."
    }
  );

  if (state.mode === "technical") {
    sections.push({
      id: "raw",
      label: "Raw JSON",
      description: "Full stored trace payload."
    });
  }

  return sections;
}

function renderDetailNavigation(sections) {
  const activeSection = sections.find((section) => section.id === state.detailSection) || sections[0];

  return `
    <section class="detail-nav" aria-label="Trace section navigation">
      <div class="detail-nav-copy">
        <span class="section-title">Choose what to inspect next</span>
        <h3 class="section-title-strong">${escapeHtml(activeSection.label)}</h3>
        <p class="section-copy">
          ${escapeHtml(activeSection.description)}
          ${escapeHtml(
            state.mode === "technical"
              ? " Suggested order: Summary, Timeline, Browser, then Headers and cookies."
              : " Suggested order: Summary, Timeline, then Browser if the page kept moving."
          )}
        </p>
      </div>
      <div class="detail-nav-buttons" role="tablist" aria-label="Trace detail sections">
        ${sections
          .map(
            (section) => `
              <button
                id="detail-nav-${escapeHtml(section.id)}"
                class="detail-nav-button${section.id === state.detailSection ? " is-active" : ""}"
                type="button"
                role="tab"
                aria-selected="${String(section.id === state.detailSection)}"
                aria-controls="detailSectionPanel"
                data-section="${escapeHtml(section.id)}"
              >
                ${escapeHtml(section.label)}
              </button>
            `
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderExportStrip(trace) {
  const formats = state.exportFormats.length ? state.exportFormats : DEFAULT_EXPORT_FORMATS;

  return `
    <section class="export-strip" aria-label="Export trace results">
      <div class="export-copy">
        <span class="section-title">Export trace details</span>
        <p class="section-copy">
          Full reports or hierarchy images.
        </p>
      </div>
      <div class="export-actions">
        ${formats
          .map(
            (format) => `
              <button
                class="button button-secondary export-button"
                type="button"
                data-trace-id="${escapeHtml(trace.id || "")}"
                data-format="${escapeHtml(format.id)}"
                ${format.available ? "" : "disabled"}
              >
                ${escapeHtml(format.label)}
              </button>
            `
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderActiveDetailSection(trace, renderableJourneyEvents, signals, artifacts) {
  switch (state.detailSection) {
    case "journey":
      return renderJourneySection(trace, renderableJourneyEvents);
    case "technical":
      return renderTechnicalSection(trace);
    case "browser":
      return renderBrowserSection(trace);
    case "artifacts":
      return renderArtifactsSection(signals, artifacts);
    case "raw":
      return renderRawSection(trace);
    case "overview":
    default:
      return renderOverviewSection(trace, signals);
  }
}

function renderOverviewSection(trace, signals) {
  const cookieUpdates = getCookieMutationEvents(trace);
  const nextHop = getImmediateNextHop(trace);

  return `
    <section
      class="detail-section-panel"
      id="detailSectionPanel"
      role="tabpanel"
      tabindex="-1"
      aria-labelledby="detail-nav-overview"
    >
      <div class="section-heading">
        <div>
          <h3 class="section-title-strong">Trace summary</h3>
          <p class="section-copy">
            Outcome, destination, and coverage.
          </p>
        </div>
      </div>

      <section class="summary-grid">
        ${renderSummaryCard("Likely user outcome", trace.userOutcome || "Not provided")}
        ${renderSummaryCard("Journey coverage", describeJourneyCoverage(trace))}
        ${renderSummaryCard("Immediate next destination", nextHop?.target || "No later destination was captured")}
        ${renderSummaryCard(
          "Latest observed destination",
          trace.latestObservedDestination?.url || trace.finalHop?.url || "Not captured"
        )}
        ${renderSummaryCard("Why it matters", trace.verdict?.reason || "No verdict reason provided")}
      </section>

      <section class="detail-metrics">
        ${renderMetric("Timeline hops", trace.hopCount || trace.totalSteps, "Visited destinations in order, excluding supporting evidence like cookie writes")}
        ${renderMetric(
          "Unique hosts",
          trace.aggregate?.uniqueHostCount || 0,
          "Distinct services encountered in this one trace session"
        )}
        ${renderMetric(
          "Cookie updates",
          trace.aggregate?.totalSetCookies || 0,
          "Server-set or browser-written cookie changes captured during the session"
        )}
        ${renderMetric(
          "Headers captured",
          trace.aggregate?.totalResponseHeaders || 0,
          "Response header fields stored across all hops"
        )}
        ${renderMetric(
          "Browser observations",
          trace.browserEventCount || 0,
          "Post-load browser observations, including cookie activity"
        )}
      </section>

      <div class="inspector-grid">
        ${renderOverviewCard("Input service", [
          `Scheme: ${trace.inputDetails?.scheme || "unknown"}`,
          `Host: ${trace.inputDetails?.host || "unknown"}`,
          `Path: ${trace.inputDetails?.pathname || "/"}`,
          `Query params: ${trace.inputDetails?.queryParams?.length || 0}`
        ])}
        ${renderOverviewCard("Final service", [
          `Type: ${trace.finalHop?.type || "unknown"}`,
          `Host: ${trace.finalHop?.details?.host || trace.finalHop?.host || "unknown"}`,
          `Path: ${trace.finalHop?.details?.pathname || "/"}`,
          `Status: ${trace.finalHop?.statusCode || "n/a"}`
        ])}
        ${renderOverviewCard("Latest observed service", [
          `Type: ${trace.latestObservedDestination?.type || trace.finalHop?.type || "unknown"}`,
          `Host: ${trace.latestObservedDestination?.details?.host || trace.latestObservedDestination?.host || "unknown"}`,
          `Path: ${trace.latestObservedDestination?.details?.pathname || "/"}`,
          `Status: ${trace.latestObservedDestination?.statusCode || "n/a"}`
        ])}
        ${renderOverviewCard("Trace engine", [
          `Requested mode: ${trace.execution?.requestedMode || "hybrid"}`,
          `Used mode: ${trace.execution?.usedMode || "fetch"}`,
          `Browser observer used: ${trace.browserObservation?.used ? "yes" : "no"}`,
          `Browser observations: ${trace.browserEventCount || 0}`,
          `Cookie updates: ${cookieUpdates.length}`
        ])}
      </div>

      <div>
        <h3 class="section-title">Signals detected</h3>
        <div class="signal-grid">
          ${signals
            .map(
              (signal) => `
                <div class="signal-card">
                  <strong>${escapeHtml(signal)}</strong>
                  <span>${
                    state.mode === "technical"
                      ? "Observed directly from headers, cookies, response content, or static navigation markers."
                      : "This clue helps explain what the URL tried to do."
                  }</span>
                </div>
              `
            )
            .join("")}
        </div>
      </div>
    </section>
  `;
}

function renderJourneySection(trace, renderableJourneyEvents) {
  const nextHop = getImmediateNextHop(trace);

  return `
    <section
      class="detail-section-panel"
      id="detailSectionPanel"
      role="tabpanel"
      tabindex="-1"
      aria-labelledby="detail-nav-journey"
    >
      <div class="section-heading">
        <div>
          <h3 class="section-title-strong">Journey timeline</h3>
          <p class="section-copy">
            Redirect and navigation path only. Supporting evidence stays in Browser and Headers and cookies.
          </p>
        </div>
      </div>

      <section class="summary-grid">
        ${renderSummaryCard("Starting URL", trace.inputUrl || "Not captured")}
        ${renderSummaryCard("Immediate next destination", nextHop?.target || "No later destination was captured")}
        ${renderSummaryCard("Latest observed destination", trace.latestObservedDestination?.url || trace.finalHop?.url || "Not captured")}
        ${renderSummaryCard("Committed browser URL", trace.browserObservation?.committedUrl || "Not captured")}
        ${renderSummaryCard("Timeline hops", trace.hopCount || trace.totalSteps)}
        ${renderSummaryCard("Journey coverage", describeJourneyCoverage(trace))}
      </section>

      <div class="timeline">
        ${renderableJourneyEvents.map((event) => renderEvent(event)).join("")}
      </div>
    </section>
  `;
}

function renderTechnicalSection(trace) {
  const cookieActivity = getCookieMutationEvents(trace);

  return `
    <section
      class="detail-section-panel"
      id="detailSectionPanel"
      role="tabpanel"
      tabindex="-1"
      aria-labelledby="detail-nav-technical"
    >
      <div class="section-heading">
        <div>
          <h3 class="section-title-strong">Headers, cookies, and URL details</h3>
          <p class="section-copy">
            Request profile, headers, cookies, parameters, and low-level evidence.
          </p>
        </div>
      </div>

      <div class="inspector-grid">
        ${renderOverviewCard("Request profile", [
          `Profile: ${trace.requestProfile?.label || trace.platform || "unknown"}`,
          `Initial method: ${trace.inputRequest?.method || "GET"}`,
          `User-Agent: ${(trace.requestProfile?.userAgent || "").slice(0, 88) || "Not captured"}`,
          `Cookies in jar: ${trace.sessionCookies?.length || 0}`,
          `Body bytes sampled: ${trace.aggregate?.totalBodyBytesSampled || 0}`,
          `Expected Apple IDs: ${trace.verificationExpectations?.appleAppIds?.length || 0}`,
          `Expected Android packages: ${trace.verificationExpectations?.androidPackages?.length || 0}`,
          trace.inputRequest?.payloadPreview ? `Initial payload: ${trace.inputRequest.payloadPreview}` : "Initial payload: none"
        ])}
        ${renderOverviewCard("Observed query keys", [
          trace.aggregate?.queryParamKeys?.length
            ? trace.aggregate.queryParamKeys.join(", ")
            : "No query keys detected"
        ])}
      </div>

      <div class="technical-board">
        ${renderUrlDetailsPanel("Input URL details", trace.inputDetails)}
        ${renderUrlDetailsPanel("Final URL details", trace.finalHop?.details || null)}
        ${renderUrlDetailsPanel(
          "Latest observed URL details",
          trace.latestObservedDestination?.details || trace.finalHop?.details || null
        )}
      </div>

      <div class="technical-board">
        ${renderCookiePanel("Session cookie jar", trace.sessionCookies || [])}
        ${renderCookieActivityPanel("Observed cookie updates", cookieActivity)}
        ${renderHeaderPanel(
          "Default request headers",
          trace.requestProfile?.defaultHeaders || {}
        )}
        ${renderLinkVerificationPanel("Universal/App Link verification", trace.linkVerification || [])}
      </div>
    </section>
  `;
}

function renderBrowserSection(trace) {
  return `
    <section
      class="detail-section-panel"
      id="detailSectionPanel"
      role="tabpanel"
      tabindex="-1"
      aria-labelledby="detail-nav-browser"
    >
      <div class="section-heading">
        <div>
          <h3 class="section-title-strong">Browser behavior after load</h3>
          <p class="section-copy">
            Browser-side continuation after the first document load.
          </p>
        </div>
      </div>
      ${renderBrowserObservation(trace)}
    </section>
  `;
}

function renderArtifactsSection(signals, artifacts) {
  return `
    <section
      class="detail-section-panel"
      id="detailSectionPanel"
      role="tabpanel"
      tabindex="-1"
      aria-labelledby="detail-nav-artifacts"
    >
      <div class="section-heading">
        <div>
          <h3 class="section-title-strong">Signals and notes</h3>
          <p class="section-copy">
            Extracted clues and trace notes.
          </p>
        </div>
      </div>

      <div>
        <h3 class="section-title">Captured artifacts</h3>
        <div class="artifact-card">
          <ul class="artifact-list">
            ${artifacts.map((artifact) => `<li>${linkifyText(artifact)}</li>`).join("")}
          </ul>
        </div>
      </div>

      <div>
        <h3 class="section-title">Signals detected</h3>
        <div class="signal-grid">
          ${signals
            .map(
              (signal) => `
                <div class="signal-card">
                  <strong>${escapeHtml(signal)}</strong>
                  <span>This captured clue can help explain why the journey continued or redirected.</span>
                </div>
              `
            )
            .join("")}
        </div>
      </div>
    </section>
  `;
}

function renderRawSection(trace) {
  return `
    <section
      class="detail-section-panel"
      id="detailSectionPanel"
      role="tabpanel"
      tabindex="-1"
      aria-labelledby="detail-nav-raw"
    >
      <div class="section-heading">
        <div>
          <h3 class="section-title-strong">Raw trace JSON</h3>
          <p class="section-copy">
            Full stored trace object.
          </p>
        </div>
      </div>
      <pre class="code-block code-block-standalone">${escapeHtml(JSON.stringify(trace, null, 2))}</pre>
    </section>
  `;
}

function getRenderableJourneyEvents(trace) {
  const events = getHopJourneyEvents(trace);
  if (state.mode === "technical") {
    return events;
  }
  return collapseSimpleJourneyEvents(events);
}

function collapseSimpleJourneyEvents(events) {
  const collapsed = [];
  let index = 0;

  while (index < events.length) {
    const current = events[index];
    const cluster = [current];
    let scan = index + 1;

    while (scan < events.length && canCollapseSimpleBrowserEvent(cluster, events[scan])) {
      cluster.push(events[scan]);
      scan += 1;
    }

    collapsed.push(
      cluster.length > 1 ? buildCollapsedSimpleEvent(cluster) : current
    );
    index = scan;
  }

  return collapsed;
}

function canCollapseSimpleBrowserEvent(cluster, candidate) {
  const first = cluster[0];
  const previous = cluster[cluster.length - 1];
  const firstTarget = String(first?.target || "");
  const candidateTarget = String(candidate?.target || "");

  if (!firstTarget || firstTarget !== candidateTarget) {
    return false;
  }

  if (first?.observedBy !== "browser" || candidate?.observedBy !== "browser") {
    return false;
  }

  const candidateMechanism = String(candidate?.mechanism || "").toLowerCase();
  if (!SIMPLE_COLLAPSIBLE_BROWSER_MECHANISMS.has(candidateMechanism)) {
    return false;
  }

  if (!SIMPLE_COLLAPSIBLE_BROWSER_MECHANISMS.has(String(first?.mechanism || "").toLowerCase())) {
    return false;
  }

  if (!previous?.step || !candidate?.step || candidate.step !== previous.step + 1) {
    return false;
  }

  return true;
}

const SIMPLE_COLLAPSIBLE_BROWSER_MECHANISMS = new Set([
  "browser navigation response",
  "browser frame navigation",
  "history api navigation"
]);

function buildCollapsedSimpleEvent(cluster) {
  const first = cluster[0];
  const last = cluster[cluster.length - 1];
  const finiteStatuses = cluster
    .map((event) => normalizeObservedStatusCode(event?.statusCode))
    .filter((statusCode) => statusCode !== null);
  const requestHeaderCount = cluster.reduce(
    (maxCount, event) => Math.max(maxCount, Number(event?.request?.headerCount) || 0),
    0
  );
  const responseHeaderCount = cluster.reduce(
    (maxCount, event) => Math.max(maxCount, Number(event?.response?.headerCount) || 0),
    0
  );
  const cookiesSent = cluster.find((event) => event?.request?.cookiesSent?.length)?.request?.cookiesSent || [];
  const setCookies = cluster.find((event) => event?.response?.setCookies?.length)?.response?.setCookies || [];
  const stageLabels = [...new Set(cluster.map((event) => event.mechanism).filter(Boolean))];
  const requestSample = cluster.find((event) => event?.request) || first;
  const responseSample = cluster.find((event) => event?.response) || last;
  const lastFiniteStatus = finiteStatuses.length ? finiteStatuses[finiteStatuses.length - 1] : null;

  return {
    ...last,
    step: first.step,
    stepLabel:
      first.step === last.step
        ? String(first.step).padStart(2, "0")
        : `${String(first.step).padStart(2, "0")}-${String(last.step).padStart(2, "0")}`,
    title: "Browser stayed on the same destination",
    mechanism: "Browser Navigation Sequence",
    statusCode: lastFiniteStatus ?? last.statusCode,
    notes: `Simple view grouped ${cluster.length} browser navigation stages that all pointed to the same URL. Stages: ${stageLabels.join(", ")}.`,
    request: {
      ...(requestSample.request || {}),
      headerCount: requestHeaderCount,
      cookiesSent
    },
    response: {
      ...(responseSample.response || {}),
      headerCount: responseHeaderCount,
      setCookies
    },
    evidence: [
      `Grouped steps: ${cluster.map((event) => event.step).join(", ")}`,
      ...stageLabels.map((label) => `Observed stage: ${label}`)
    ]
  };
}

function renderEvent(event) {
  const request = event.request || {};
  const response = event.response || {};
  const navigation = event.navigation || {};
  const stepLabel = event.stepLabel || String(event.step || "?").padStart(2, "0");
  const sourceLabel = event.isHop ? "From" : "Source";
  const targetLabel = event.isHop ? "Destination" : "Target";
  const sourceTargetSummary =
    state.mode === "technical"
      ? `
          <div class="meta-pair">
            <span>${escapeHtml(sourceLabel)}</span>
            <span class="event-inline">${renderDisplayValue(event.source || "Unknown source", true)}</span>
          </div>
          <div class="meta-pair">
            <span>${escapeHtml(targetLabel)}</span>
            <span class="event-inline">${renderDisplayValue(event.target || "Unknown target", true)}</span>
          </div>
        `
      : `
          <p class="event-target">${renderDisplayValue(event.target || "No target captured", true)}</p>
        `;

  const technicalDisclosure =
    state.mode === "technical"
      ? `
          <details class="event-disclosure">
            <summary>Headers, cookies, query params, and payload details</summary>
            <div class="event-deep-grid">
              ${renderRequestPanel(request)}
              ${renderEventResponsePanel(response)}
              ${renderNavigationPanel(navigation)}
              ${renderEventCookiePanel(request, response)}
            </div>
            ${
              response.bodyPreview
                ? `
                  <div class="event-preview-block">
                    <h5 class="mini-title">Response payload preview</h5>
                    <pre class="code-block">${escapeHtml(response.bodyPreview)}</pre>
                  </div>
                `
                : ""
            }
            ${
              event.evidence?.length
                ? `
                  <div class="event-preview-block">
                    <h5 class="mini-title">Evidence</h5>
                    <ul class="artifact-list">
                      ${event.evidence.map((item) => `<li>${linkifyText(item)}</li>`).join("")}
                    </ul>
                  </div>
                `
                : ""
            }
          </details>
        `
      : "";

  return `
    <article class="event-card">
      <div class="event-step">${escapeHtml(stepLabel)}</div>
      <div class="event-body">
        <div class="event-row">
          <div>
            <h4 class="event-heading">${escapeHtml(event.title || "Untitled event")}</h4>
            <div class="event-subtitle">${escapeHtml(event.mechanism || "Navigation")}</div>
          </div>
          <div class="list-inline">
            ${
              event.observedBy
                ? `<span class="badge">${escapeHtml(String(event.observedBy))}</span>`
                : ""
            }
            <span class="badge">${escapeHtml(String(event.statusCode || "n/a"))}</span>
          </div>
        </div>
        <p class="event-detail">${linkifyText(event.notes || "No notes provided for this step.")}</p>
        ${sourceTargetSummary}
        <div class="meta-pair">
          <span>Duration</span>
          <span>${escapeHtml(event.durationMs ? `${event.durationMs} ms` : "Not captured")}</span>
        </div>
        ${
          state.mode === "simple"
            ? `
              <div class="event-inline-grid">
                <span class="badge">Req headers: ${escapeHtml(String(request.headerCount || 0))}</span>
                <span class="badge">Resp headers: ${escapeHtml(String(response.headerCount || 0))}</span>
                <span class="badge">Cookies: ${escapeHtml(String((response.setCookies?.length || 0) + (request.cookiesSent?.length || 0)))}</span>
              </div>
            `
            : ""
        }
        ${technicalDisclosure}
      </div>
    </article>
  `;
}

function buildUiSummary(trace, mode) {
  const latestUrl = trace.latestObservedDestination?.url || trace.finalHop?.url || "Not captured";
  const latestStatus = trace.latestObservedDestination?.statusCode ?? trace.finalHop?.statusCode ?? "n/a";
  const finalFetchUrl = trace.finalHop?.url || "Not captured";
  const finalFetchStatus = trace.finalHop?.statusCode ?? "n/a";
  const committedBrowserUrl = trace.browserObservation?.committedUrl || "";
  const hopCount = trace.hopCount || trace.totalSteps || 0;
  const browserContinuation = hasBrowserJourneyContinuation(trace);
  const latestDiffersFromFetch =
    browserContinuation &&
    Boolean(trace.latestObservedDestination?.url) &&
    trace.latestObservedDestination.url !== trace.finalHop?.url;
  const latestDiffersFromCommitted =
    Boolean(committedBrowserUrl) && committedBrowserUrl !== latestUrl;

  if (mode === "technical") {
    return `${hopCount} observed hop${hopCount === 1 ? "" : "s"} across ${trace.aggregate?.uniqueHostCount || 0} host${(trace.aggregate?.uniqueHostCount || 0) === 1 ? "" : "s"}. Latest observed destination: ${latestUrl} (${latestStatus}). Fetch tracer final document: ${finalFetchUrl} (${finalFetchStatus}).${latestDiffersFromCommitted ? ` Last committed browser URL: ${committedBrowserUrl}.` : ""} Browser observations captured: ${trace.browserEventCount || 0}.`;
  }

  if (latestDiffersFromCommitted) {
    return `The browser visibly stayed on ${committedBrowserUrl}, but a later browser document or navigation was also observed at ${latestUrl}.`;
  }

  if (latestDiffersFromFetch) {
    return `The first successful page was not the real end of the journey. The browser kept going after load, and the latest observed destination became ${latestUrl}.`;
  }

  return trace.audienceSummary || trace.technicalSummary || "No summary is available for this trace yet.";
}

function renderBrowserObservation(trace) {
  const observation = trace.browserObservation;

  if (!observation) {
    return "";
  }

  const browserEvents = trace.browserEvents || [];
  const browserHopObservations = getBrowserHopObservationCount(trace);
  const cookieActivity = getCookieMutationEvents(trace);
  const latestTargetLabel = trace.latestObservedDestination?.url || observation.finalUrl || "Not captured";
  const latestStatusLabel =
    trace.latestObservedDestination?.statusCode ?? observation.finalStatusCode ?? "n/a";
  const committedUrlLabel = observation.committedUrl || latestTargetLabel;
  const committedDiffers = Boolean(observation.committedUrl) && observation.committedUrl !== latestTargetLabel;
  const summaryCopy = observation.used
    ? committedDiffers
      ? `Browser observer captured ${browserEvents.length} browser observation${browserEvents.length === 1 ? "" : "s"}. The last committed browser URL stayed on ${committedUrlLabel}, but a later browser document or navigation was observed at ${latestTargetLabel}.`
      : `Browser observer captured ${browserEvents.length} browser observation${browserEvents.length === 1 ? "" : "s"}. Latest observed destination: ${latestTargetLabel}.`
    : observation.navigationError || "Browser observation did not run for this trace.";
  const technicalBlock =
    state.mode === "technical" && observation.used
      ? `
        <div class="inspector-grid">
          ${renderCookiePanel("Browser session cookies", observation.sessionCookies || [])}
          ${renderCookieActivityPanel("Client-side cookie activity", cookieActivity)}
          ${renderOverviewCard("Browser observer", [
            `Engine: ${observation.engine || "unknown"}`,
            `Started: ${formatTimestamp(observation.startedAt)}`,
            `Completed: ${formatTimestamp(observation.completedAt)}`,
            `Latest observed destination: ${latestTargetLabel}`,
            `Last committed browser URL: ${committedUrlLabel}`
          ])}
        </div>
      `
      : "";

  return `
    <div>
      <h3 class="section-title">Browser observer</h3>
      <div class="artifact-card">
        <p class="summary-copy">${linkifyText(summaryCopy)}</p>
        <div class="summary-bar">
          <span class="pill">Browser used: ${observation.used ? "Yes" : "No"}</span>
          <span class="pill">Observations: ${browserEvents.length}</span>
          <span class="pill">Navigation observations: ${browserHopObservations}</span>
          <span class="pill">Cookie updates: ${cookieActivity.length}</span>
          <span class="pill">Latest status: ${escapeHtml(String(latestStatusLabel))}</span>
          <span class="pill">Timeline: unified above</span>
        </div>
      </div>
      ${technicalBlock}
      ${
        browserHopObservations
          ? `
            <div class="summary-card">
              <span>Browser continuation captured</span>
              <strong>${escapeHtml(
                observation.used
                  ? "Navigation events are merged into the journey timeline above. Cookie updates stay in this browser section and in Headers and cookies."
                  : "Browser observation did not run."
              )}</strong>
            </div>
          `
          : cookieActivity.length
            ? `
            <div class="summary-card">
              <span>Browser evidence captured</span>
              <strong>Cookie updates were captured after load and kept outside the hop timeline.</strong>
            </div>
          `
          : `
            <div class="summary-card">
              <span>No browser-side continuation was captured</span>
              <strong>${escapeHtml(observation.used ? "The page may have stopped after load." : "Fetch-only fallback was used.")}</strong>
            </div>
          `
      }
    </div>
  `;
}

function describeJourneyCoverage(trace) {
  if (trace.browserObservation?.used && hasBrowserJourneyContinuation(trace)) {
    return "Full journey captured";
  }

  if (trace.execution?.usedMode === "fetch") {
    return "HTTP only";
  }

  return "No browser continuation captured";
}

function renderJourneyCoverageNotice(trace) {
  if (trace.browserObservation?.used && hasBrowserJourneyContinuation(trace)) {
    return `
      <div class="summary-card">
        <span>Journey status</span>
        <strong>Full journey is displayed below, including post-2xx browser continuation.</strong>
      </div>
    `;
  }

  const reason = trace.execution?.requestedMode === "fetch"
    ? "This run used Fetch only, so the timeline stops at raw HTTP and document events."
    : trace.browserObservation?.navigationError
      ? `Browser continuation was not captured in this session: ${trace.browserObservation.navigationError}`
      : "Browser continuation was not captured in this session, so the timeline may stop at the first successful document response.";

  return `
    <div class="summary-card">
      <span>Journey status</span>
      <strong>Only the HTTP portion is visible for this run.</strong>
      <div class="summary-copy">${escapeHtml(reason)}</div>
    </div>
  `;
}

function renderRequestPanel(request) {
  return `
    <section class="event-detail-card">
      <h5 class="mini-title">Request</h5>
      ${renderMetaTable([
        ["Method", request.method || "Not captured"],
        ["URL", request.url || "Not captured"],
        ["Host", request.host || "Not captured"],
        ["Path", request.pathname || "Not captured"],
        ["Header count", request.headerCount || 0]
      ])}
      ${renderParamPanel("Request query parameters", request.queryParams || [])}
      ${renderHeaderPanel("Request headers", request.headers || {})}
    </section>
  `;
}

function renderEventResponsePanel(response) {
  return `
    <section class="event-detail-card">
      <h5 class="mini-title">Response</h5>
      ${renderMetaTable([
        ["Status", response.statusCode || "Not captured"],
        ["Status text", response.statusText || "Not captured"],
        ["Content-Type", response.contentType || "Not captured"],
        ["Content-Length", response.contentLength || "Not captured"],
        ["Sampled bytes", response.bodyBytesSampled || 0],
        ["Resolved location", response.resolvedLocation || response.locationHeader || "None"]
      ])}
      ${renderHeaderPanel("Response headers", response.headers || {})}
    </section>
  `;
}

function renderNavigationPanel(navigation) {
  return `
    <section class="event-detail-card">
      <h5 class="mini-title">Navigation clues</h5>
      ${renderMetaTable([
        ["Meta refresh", navigation.metaRefreshTarget || "None"],
        ["JavaScript target", navigation.scriptTarget || "None"],
        ["Message bridge", navigation.messageBridgeDetected ? "Detected" : "None"],
        ["Intent fallback", navigation.intentFallbackUrl || "None"],
        ["Resolved target", navigation.resolvedTarget || "None"]
      ])}
      ${renderParamPanel("Target query parameters", navigation.targetQueryParams || [])}
      ${renderTokenPanel("App link targets", navigation.appLinkTargets || [])}
      ${renderTokenPanel("Service worker scripts", navigation.serviceWorkerScripts || [])}
    </section>
  `;
}

function renderEventCookiePanel(request, response) {
  return `
    <section class="event-detail-card">
      <h5 class="mini-title">Cookies</h5>
      ${renderCookiePanel("Cookies sent with request", request.cookiesSent || [], true)}
      ${renderCookiePanel("Cookies set by response", response.setCookies || [], true)}
    </section>
  `;
}

function renderOverviewCard(title, lines) {
  return `
    <article class="inspector-card">
      <h4 class="mini-title">${escapeHtml(title)}</h4>
      <ul class="artifact-list inspector-list">
        ${(lines || []).map((line) => `<li>${linkifyText(line)}</li>`).join("")}
      </ul>
    </article>
  `;
}

function renderInsightCard(title, value) {
  return `
    <article class="insight-card">
      <span class="insight-label">${escapeHtml(title)}</span>
      <strong class="insight-value">${escapeHtml(value)}</strong>
    </article>
  `;
}

function renderUrlDetailsPanel(title, details) {
  return `
    <article class="inspector-card">
      <h4 class="mini-title">${escapeHtml(title)}</h4>
      ${renderMetaTable([
        ["Scheme", details?.scheme || "Not captured"],
        ["Host", details?.host || "Not captured"],
        ["Origin", details?.origin || "Not captured"],
        ["Path", details?.pathname || "Not captured"],
        ["Query count", details?.queryParams?.length || 0],
        ["Hash", details?.hash || "None"]
      ])}
      ${renderParamPanel("Query parameters", details?.queryParams || [])}
    </article>
  `;
}

function renderSubsectionHeader(title, count, singularNoun) {
  const safeCount = Number.isFinite(Number(count)) ? Number(count) : 0;
  const noun = safeCount === 1 ? singularNoun : `${singularNoun}s`;
  return `
    <div class="panel-subsection-head">
      <h5 class="subsection-title">${escapeHtml(title)}</h5>
      <span class="subsection-count">${escapeHtml(`${safeCount} ${noun}`)}</span>
    </div>
  `;
}

function renderParamPanel(title, params) {
  return `
    <div class="panel-subsection panel-subsection-evidence">
      ${renderSubsectionHeader(title, params.length, "parameter")}
      ${
        params.length
          ? `
            <div class="evidence-list">
              ${params
                .map(
                  (param) => `
                    <div class="evidence-row">
                      <span class="evidence-key">${escapeHtml(param.key)}</span>
                      <div class="evidence-value">${renderDisplayValue(param.value || "(empty)", true)}</div>
                    </div>
                  `
                )
                .join("")}
            </div>
          `
          : `<p class="summary-copy evidence-empty">No query parameters captured.</p>`
      }
    </div>
  `;
}

function renderHeaderPanel(title, headers) {
  const entries = Object.entries(headers || {});
  return `
    <div class="panel-subsection panel-subsection-evidence">
      ${renderSubsectionHeader(title, entries.length, "header")}
      ${
        entries.length
          ? `
            <div class="evidence-list">
              ${entries
                .map(
                  ([key, value]) => `
                    <div class="evidence-row">
                      <span class="evidence-key">${escapeHtml(key)}</span>
                      <div class="evidence-value">${renderDisplayValue(String(value))}</div>
                    </div>
                  `
                )
                .join("")}
            </div>
          `
          : `<p class="summary-copy evidence-empty">No headers captured.</p>`
      }
    </div>
  `;
}

function renderCookiePanel(title, cookies, compact = false) {
  return `
    <div class="panel-subsection panel-subsection-evidence ${compact ? "panel-subsection-compact" : ""}">
      ${renderSubsectionHeader(title, cookies.length, "cookie")}
      ${
        cookies.length
          ? `
            <div class="cookie-evidence-list">
              ${cookies
                .map((cookie) =>
                  "domain" in cookie
                    ? `
                      <article class="cookie-evidence-row">
                        <div class="cookie-evidence-top">
                          <strong class="cookie-evidence-name">${escapeHtml(cookie.name)}</strong>
                          <span class="cookie-evidence-meta">${escapeHtml(cookie.domain || "host-only")} ${escapeHtml(cookie.path || "/")}</span>
                        </div>
                        <div class="evidence-value">${renderDisplayValue(cookie.value || "(empty)")}</div>
                      </article>
                    `
                    : `
                      <article class="cookie-evidence-row">
                        <div class="cookie-evidence-top">
                          <strong class="cookie-evidence-name">${escapeHtml(cookie.name)}</strong>
                        </div>
                        <div class="evidence-value">${renderDisplayValue(cookie.value || "(empty)")}</div>
                      </article>
                    `
                )
                .join("")}
            </div>
          `
          : `<p class="summary-copy evidence-empty">No cookies captured.</p>`
      }
    </div>
  `;
}

function renderCookieActivityPanel(title, events) {
  return `
    <div class="panel-subsection panel-subsection-evidence">
      ${renderSubsectionHeader(title, events.length, "update")}
      ${
        events.length
          ? `
            <div class="cookie-evidence-list">
              ${events
                .map((event) => {
                  const cookie = Array.isArray(event?.response?.setCookies) ? event.response.setCookies[0] : null;
                  const action = String(event?.mechanism || "").toLowerCase().includes("delete") ? "Delete" : "Write";
                  const locationLabel = event?.target || event?.source || "Not captured";
                  return `
                    <article class="cookie-evidence-row">
                      <div class="cookie-evidence-top">
                        <strong class="cookie-evidence-name">${escapeHtml(cookie?.name || "Unnamed cookie")}</strong>
                        <span class="cookie-evidence-meta">${escapeHtml(action)} • Step ${escapeHtml(String(event?.step || "?"))}</span>
                      </div>
                      <div class="summary-copy">${renderDisplayValue(locationLabel, true)}</div>
                      <div class="evidence-value">${renderDisplayValue(cookie?.value || "(empty)")}</div>
                      <div class="summary-copy">
                        ${escapeHtml(cookie?.domain || "host-only")} ${escapeHtml(cookie?.path || "/")}
                      </div>
                    </article>
                  `;
                })
                .join("")}
            </div>
          `
          : `<p class="summary-copy evidence-empty">No client-side cookie changes were captured.</p>`
      }
    </div>
  `;
}

function renderLinkVerificationPanel(title, checks) {
  return `
    <div class="panel-subsection panel-subsection-evidence">
      ${renderSubsectionHeader(title, checks.length, "check")}
      ${
        checks.length
          ? `
            <div class="cookie-evidence-list">
              ${checks
                .map(
                  (check) => `
                    <article class="cookie-evidence-row">
                      <div class="cookie-evidence-top">
                        <strong class="cookie-evidence-name">${escapeHtml(check.host || check.origin || "Unknown host")}</strong>
                        <span class="cookie-evidence-meta">${escapeHtml(check.kind || "verification")} • ${escapeHtml(String(check.statusCode ?? "n/a"))}</span>
                      </div>
                      <div class="summary-copy">${escapeHtml(check.signal || "Verification check")}</div>
                      <div class="evidence-value">${renderDisplayValue(check.summary || "No verification summary captured.")}</div>
                      ${
                        Array.isArray(check.identifiers) && check.identifiers.length
                          ? `<div class="summary-copy">Declared identifiers: ${check.identifiers.map((value) => escapeHtml(value)).join(", ")}</div>`
                          : ""
                      }
                      ${
                        Array.isArray(check.expectedIdentifiers) && check.expectedIdentifiers.length
                          ? `<div class="summary-copy">Expected identifiers: ${check.expectedIdentifiers.map((value) => escapeHtml(value)).join(", ")}</div>`
                          : ""
                      }
                      ${
                        Array.isArray(check.matchedIdentifiers) && check.matchedIdentifiers.length
                          ? `<div class="summary-copy">Matched identifiers: ${check.matchedIdentifiers.map((value) => escapeHtml(value)).join(", ")}</div>`
                          : ""
                      }
                    </article>
                  `
                )
                .join("")}
            </div>
          `
          : `<p class="summary-copy evidence-empty">No universal-link or app-link verification checks were recorded for this trace.</p>`
      }
    </div>
  `;
}

function renderTokenPanel(title, values) {
  return `
    <div class="panel-subsection panel-subsection-evidence">
      ${renderSubsectionHeader(title, values.length, "target")}
      ${
        values.length
          ? `<div class="evidence-list">${values
              .map(
                (value) => `
                  <div class="evidence-row evidence-row-single">
                    <div class="evidence-value">${renderDisplayValue(value, true)}</div>
                  </div>
                `
              )
              .join("")}</div>`
          : `<p class="summary-copy evidence-empty">No targets captured.</p>`
      }
    </div>
  `;
}

function renderMetaTable(rows) {
  return `
    <div class="evidence-list evidence-list-meta">
      ${rows
        .map(
          ([label, value]) => `
            <div class="evidence-row evidence-row-meta">
              <span class="evidence-key">${escapeHtml(label)}</span>
              <div class="evidence-value">${renderDisplayValue(String(value), true)}</div>
            </div>
          `
        )
        .join("")}
    </div>
  `;
}

function toneForEvent(event) {
  const mechanism = String(event?.mechanism || "").toLowerCase();
  if (Number(event.statusCode) >= 400) {
    return "danger";
  }
  if (isHandoffLike(event)) {
    return "info";
  }
  if (
    isRedirectLike(event) ||
    mechanism.includes("navigation") ||
    mechanism.includes("location call") ||
    mechanism.includes("form submission")
  ) {
    return "warn";
  }
  return "success";
}

function renderSummaryCard(title, value) {
  return `
    <article class="summary-card">
      <span class="summary-label">${escapeHtml(title)}</span>
      <strong class="summary-value">${renderDisplayValue(value, true)}</strong>
    </article>
  `;
}

function renderMetric(label, value, caption) {
  return `
    <article class="metric-card">
      <span class="metric-label">${escapeHtml(label)}</span>
      <strong class="metric-value">${escapeHtml(String(value))}</strong>
      <div class="metric-caption">${escapeHtml(caption)}</div>
    </article>
  `;
}

function renderBadge(label, tone = "info") {
  return `<span class="badge" data-tone="${escapeHtml(tone)}">${escapeHtml(label)}</span>`;
}

function formatTimestamp(value) {
  if (!value) {
    return "Unknown";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll("`", "&#96;");
}

function normalizeLinkTarget(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }

  const schemeMatch = text.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!schemeMatch) {
    return "";
  }

  const scheme = schemeMatch[1].toLowerCase();
  if (BLOCKED_LINK_SCHEMES.has(scheme)) {
    return "";
  }

  return text;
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

function renderAnchorHtml(target, label, extraClass = "") {
  const href = normalizeLinkTarget(target);
  if (!href) {
    return escapeHtml(label ?? target ?? "");
  }

  const className = ["ui-link", extraClass].filter(Boolean).join(" ");
  const externalAttributes = /^https?:\/\//i.test(href)
    ? ' target="_blank" rel="noreferrer noopener"'
    : "";

  return `<a class="${escapeAttribute(className)}" href="${escapeAttribute(href)}"${externalAttributes} data-interactive-link="true">${escapeHtml(label ?? href)}</a>`;
}

function linkifyText(value, extraClass = "") {
  const text = String(value ?? "");
  if (!text) {
    return "";
  }

  let output = "";
  let cursor = 0;
  URL_PATTERN.lastIndex = 0;

  for (const match of text.matchAll(URL_PATTERN)) {
    const [matchedText] = match;
    const index = match.index ?? 0;
    const { text: cleanText, trailing } = stripTrailingPunctuation(matchedText);

    output += escapeHtml(text.slice(cursor, index));
    output += renderAnchorHtml(cleanText, cleanText, extraClass);
    output += escapeHtml(trailing);
    cursor = index + matchedText.length;
  }

  output += escapeHtml(text.slice(cursor));
  return output;
}

function renderStandaloneLink(value, extraClass = "") {
  const text = String(value ?? "").trim();
  if (!text) {
    return "";
  }
  return renderAnchorHtml(text, text, extraClass);
}

function renderDisplayValue(value, preferMono = false) {
  const text = String(value ?? "");
  const extraClass = preferMono ? "ui-link-mono" : "";
  return linkifyText(text, extraClass);
}

function parseUrlLines(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return [...new Set(lines)];
}

function parseIdentifierLines(text) {
  return [...new Set(
    String(text || "")
      .split(/[\r\n,]+/)
      .map((value) => value.trim())
      .filter(Boolean)
  )];
}

function mergeUniqueRequests(...groups) {
  const seen = new Set();
  const requests = [];

  groups.flat().forEach((item) => {
    const value = String(item || "").trim();
    if (!value || seen.has(value)) {
      return;
    }
    seen.add(value);
    requests.push(value);
  });

  return requests;
}

function getSelectedImportCandidates() {
  return state.importCandidates.filter((candidate) => candidate.selected);
}

function getSelectedImportRequests() {
  return getSelectedImportCandidates().map((candidate) => candidate.request);
}

function updateImportSummary() {
  const total = state.importCandidates.length;
  const selected = getSelectedImportCandidates().length;
  const fileCount = state.importedFiles.length;
  const issueCount = state.importedFiles.filter((file) => file.error).length;

  if (!els.importSummary) {
    return;
  }

  if (!total && !issueCount) {
    els.importSummary.textContent = "No imported links";
    return;
  }

  const summary = [];
  if (total) {
    summary.push(`${selected}/${total} selected`);
  }
  summary.push(`${fileCount} file${fileCount === 1 ? "" : "s"}`);
  if (issueCount) {
    summary.push(`${issueCount} issue${issueCount === 1 ? "" : "s"}`);
  }

  els.importSummary.textContent = summary.join(" • ");
}

function clearImportedCandidates(options = {}) {
  state.importCandidates = [];
  state.importedFiles = [];
  if (els.bulkImportInput) {
    els.bulkImportInput.value = "";
  }
  updateImportSummary();
  renderImportReview();
  if (!options.silent) {
    setTraceMessage("Imported links cleared.", "success");
  }
}

function renderImportReview() {
  if (!els.importReviewPanel) {
    return;
  }

  const candidates = state.importCandidates;
  const selectedCount = getSelectedImportCandidates().length;
  const filesWithIssues = state.importedFiles.filter((file) => file.error);

  updateImportSummary();
  if (els.clearImportedLinksButton) {
    els.clearImportedLinksButton.disabled = (!candidates.length && !state.importedFiles.length) || state.isLoading;
  }

  if (!candidates.length && !filesWithIssues.length) {
    els.importReviewPanel.classList.add("is-hidden");
    els.importReviewPanel.innerHTML = "";
    return;
  }

  const sourceLabels = state.importedFiles
    .slice(0, 4)
    .map((file) => `<span class="pill">${escapeHtml(file.name)}</span>`)
    .join("");

  els.importReviewPanel.classList.remove("is-hidden");
  els.importReviewPanel.innerHTML = `
    <div class="import-review-head">
      <div>
        <p class="eyebrow">Bulk review</p>
        <h3 class="composer-panel-title">Review extracted deep links</h3>
        <p class="panel-copy">
          Choose one or many imported links, then add them to the composer or run them directly.
        </p>
      </div>
      <div class="import-review-actions">
        <button class="button button-secondary" type="button" data-import-action="select-all">Select all</button>
        <button class="button button-secondary" type="button" data-import-action="clear-selection">Clear selection</button>
        <button class="button button-secondary" type="button" data-import-action="add-to-input">Add selected to input</button>
        <button class="button button-primary" type="button" data-import-action="run-selected">Run selected</button>
      </div>
    </div>
    <div class="import-review-summary">
      <span class="pill">${selectedCount} selected</span>
      <span class="pill">${candidates.length} extracted links</span>
      <span class="pill">${state.importedFiles.length} imported file${state.importedFiles.length === 1 ? "" : "s"}</span>
      ${filesWithIssues.length ? `<span class="pill pill-warn">${filesWithIssues.length} issue${filesWithIssues.length === 1 ? "" : "s"}</span>` : ""}
      ${sourceLabels}
    </div>
    ${
      state.importedFiles.length
        ? `
          <div class="import-file-status-list">
            ${state.importedFiles
              .map(
                (file) => `
                  <article class="import-file-status ${file.error ? "has-error" : ""}">
                    <div class="import-file-status-top">
                      <span class="pill">${escapeHtml(file.name)}</span>
                      <span class="pill">${escapeHtml((file.kind || file.type || "file").toUpperCase())}</span>
                      ${
                        file.error
                          ? `<span class="pill pill-warn">Needs conversion</span>`
                          : `<span class="pill">${escapeHtml(String(file.extractedCount || 0))} link${Number(file.extractedCount || 0) === 1 ? "" : "s"}</span>`
                      }
                    </div>
                    ${
                      file.error
                        ? `<p class="summary-copy import-file-status-copy">${escapeHtml(file.error)}</p>`
                        : ""
                    }
                  </article>
                `
              )
              .join("")}
          </div>
        `
        : ""
    }
    ${
      !candidates.length
        ? `<p class="summary-copy import-review-empty">No traceable links were extracted from the imported files.</p>`
        : ""
    }
    <div class="import-review-list" role="list">
      ${candidates
        .map(
          (candidate) => `
            <article class="import-candidate ${candidate.selected ? "is-selected" : ""}" role="listitem">
              <input
                class="import-candidate-checkbox"
                type="checkbox"
                data-import-candidate-id="${escapeAttribute(candidate.id)}"
                ${candidate.selected ? "checked" : ""}
              >
              <div class="import-candidate-body">
                <div class="import-candidate-top">
                  <div class="import-candidate-url">${renderStandaloneLink(candidate.url, "ui-link-mono ui-link-inline")}</div>
                  <div class="import-candidate-meta">
                    <span class="pill">${escapeHtml(String(candidate.occurrences))} hit${candidate.occurrences === 1 ? "" : "s"}</span>
                    ${candidate.sourceKinds.map((kind) => `<span class="pill">${escapeHtml(kind.toUpperCase())}</span>`).join("")}
                  </div>
                </div>
                <div class="import-candidate-sources">${candidate.sources.map((source) => `<span class="pill">${escapeHtml(source)}</span>`).join("")}</div>
                ${
                  candidate.excerpts.length
                    ? `<div class="summary-copy import-candidate-excerpt">${escapeHtml(candidate.excerpts[0])}</div>`
                    : ""
                }
              </div>
            </article>
          `
        )
        .join("")}
    </div>
  `;
}

function setImportCandidateSelection(selected) {
  state.importCandidates = state.importCandidates.map((candidate) => ({
    ...candidate,
    selected
  }));
  renderImportReview();
}

function appendSelectedImportsToComposer() {
  const selectedRequests = getSelectedImportRequests();
  if (!selectedRequests.length) {
    setTraceMessage("Select one or more imported links first.", "error");
    return;
  }

  const combined = mergeUniqueRequests(parseUrlLines(els.urlInput.value), selectedRequests);
  els.urlInput.value = combined.join("\n");
  setTraceMessage(
    `Added ${selectedRequests.length} imported request${selectedRequests.length === 1 ? "" : "s"} to the trace input.`,
    "success"
  );
}

async function importBulkFiles(fileList) {
  if (!IMPORT_SUPPORT) {
    setTraceMessage("Bulk file import is not available in this browser session.", "error");
    return;
  }

  const files = [...(fileList || [])];
  if (!files.length) {
    return;
  }

  setLoading(true);
  setTraceMessage(
    `Importing ${files.length} file${files.length === 1 ? "" : "s"} and extracting candidate deep links.`,
    "success"
  );

  try {
    const allCandidates = [];
    const importedFiles = [];

    for (const file of files) {
      try {
        const arrayBuffer = await file.arrayBuffer();
        const importedCandidates = await IMPORT_SUPPORT.extractCandidatesFromUploadedFile({
          name: file.name,
          type: file.type,
          arrayBuffer
        });

        importedFiles.push({
          name: file.name,
          type: file.type,
          kind: IMPORT_SUPPORT.classifyImportKind?.(file.name, file.type || "") || "",
          extractedCount: importedCandidates.length
        });
        importedCandidates.forEach((candidate) => {
          const occurrences = Math.max(1, Number(candidate.occurrences || 1));
          for (let index = 0; index < occurrences; index += 1) {
            allCandidates.push({
              request: candidate.request,
              url: candidate.url,
              sourceName: candidate.sources?.[index] || candidate.sources?.[0] || file.name,
              sourceKind: candidate.sourceKinds?.[index] || candidate.sourceKinds?.[0] || "",
              excerpt: candidate.excerpts?.[index] || candidate.excerpts?.[0] || ""
            });
          }
        });
      } catch (error) {
        const message = error?.message || "File import failed.";
        importedFiles.push({
          name: file.name,
          type: file.type,
          kind: IMPORT_SUPPORT.classifyImportKind?.(file.name, file.type || "") || "",
          extractedCount: 0,
          error: message
        });
      }
    }

    const mergedCandidates = IMPORT_SUPPORT.aggregateImportRecords(allCandidates).map((candidate) => ({
      ...candidate,
      selected: true
    }));

    state.importCandidates = mergedCandidates;
    state.importedFiles = importedFiles;
    renderImportReview();

    const importedSuccessCount = importedFiles.filter((file) => !file.error).length;
    const importedIssueCount = importedFiles.filter((file) => file.error).length;

    if (mergedCandidates.length) {
      setTraceMessage(
        `Imported ${files.length} file${files.length === 1 ? "" : "s"}, found ${mergedCandidates.length} unique candidate link${mergedCandidates.length === 1 ? "" : "s"}${importedIssueCount ? `, and flagged ${importedIssueCount} file${importedIssueCount === 1 ? "" : "s"} for review` : ""}.`,
        importedIssueCount ? "error" : "success"
      );
    } else if (importedSuccessCount && !importedIssueCount) {
      setTraceMessage(
        `Imported ${files.length} file${files.length === 1 ? "" : "s"}, but no deep links were detected.`,
        "error"
      );
    } else if (importedIssueCount) {
      setTraceMessage(
        `Imported ${files.length} file${files.length === 1 ? "" : "s"}, but ${importedIssueCount} file${importedIssueCount === 1 ? "" : "s"} need conversion before links can be reviewed.`,
        "error"
      );
    }
  } catch (error) {
    setTraceMessage(error.message || "File import failed.", "error");
  } finally {
    setLoading(false);
  }
}

async function apiRequest(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const payload = await response.json();
      if (payload?.error) {
        message = payload.error;
      }
    } catch (_error) {
      // Keep the default HTTP message.
    }
    throw new Error(message);
  }

  if (response.status === 204) {
    return null;
  }

  return response.json();
}

async function downloadTraceExport(traceId, format, button) {
  if (!traceId || !format) {
    setTraceMessage("Select a trace before exporting.", "error");
    return;
  }

  const originalLabel = button?.textContent || format.toUpperCase();
  if (button) {
    button.disabled = true;
    button.textContent = "Preparing...";
  }

  setTraceMessage(`Preparing ${originalLabel} export from the selected trace.`, "success");

  try {
    const response = await fetch("/api/export", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        traceId,
        format
      })
    });

    if (!response.ok) {
      let message = `${response.status} ${response.statusText}`;
      try {
        const payload = await response.json();
        if (payload?.error) {
          message = payload.error;
        }
      } catch (_error) {
        // Keep the default message.
      }
      throw new Error(message);
    }

    const blob = await response.blob();
    const downloadUrl = URL.createObjectURL(blob);
    const filename = parseDownloadFilename(
      response.headers.get("content-disposition"),
      `deep-link-export.${format === "doc" ? "doc" : format}`
    );
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(downloadUrl);

    setTraceMessage(`${originalLabel} export downloaded.`, "success");
  } catch (error) {
    setTraceMessage(error.message || "Export generation failed.", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  }
}

function parseDownloadFilename(contentDisposition, fallbackFilename) {
  const value = String(contentDisposition || "");
  const utf8Match = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match) {
    return decodeURIComponent(utf8Match[1]);
  }

  const quotedMatch = value.match(/filename="([^"]+)"/i);
  if (quotedMatch) {
    return quotedMatch[1];
  }

  const bareMatch = value.match(/filename=([^;]+)/i);
  if (bareMatch) {
    return bareMatch[1].trim();
  }

  return fallbackFilename;
}

function populateTraceModes(traceModes = []) {
  const fallbackModes = [
    { id: "hybrid", label: "Hybrid", default: true },
    { id: "fetch", label: "Fetch only", default: false }
  ];
  const modes = traceModes.length ? traceModes : fallbackModes;
  const currentValue = els.traceModeSelect.value || "hybrid";

  els.traceModeSelect.innerHTML = modes
    .map((mode) => {
      const label =
        mode.id === "hybrid"
          ? `${mode.label || "Hybrid"} (recommended)`
          : mode.label || mode.id;
      return `<option value="${escapeHtml(mode.id)}">${escapeHtml(label)}</option>`;
    })
    .join("");

  const preferredValue = modes.some((mode) => mode.id === currentValue)
    ? currentValue
    : modes.find((mode) => mode.default)?.id || modes[0]?.id || "hybrid";
  els.traceModeSelect.value = preferredValue;
  state.traceModes = modes;
}

function populateExportFormats(exportFormats = []) {
  state.exportFormats = Array.isArray(exportFormats) && exportFormats.length
    ? exportFormats
    : DEFAULT_EXPORT_FORMATS;
}

async function loadBackendHealth(showMessage = false) {
  try {
    const payload = await apiRequest("/api/health", { method: "GET" });
    populateTraceModes(Array.isArray(payload?.traceModes) ? payload.traceModes : []);
    populateExportFormats(Array.isArray(payload?.exportFormats) ? payload.exportFormats : []);
    state.backendReady = true;

    if (payload?.browserObserver?.available) {
      setBackendStatus("Hybrid ready", "success");
      if (showMessage) {
        setTraceMessage(
          "Backend is ready with browser-observed tracing for post-load navigation.",
          "success"
        );
      }
    } else {
      setBackendStatus("Fetch ready", "warn");
      if (showMessage) {
        setTraceMessage(
          "Backend is available, but browser observation is not. Fetch-only tracing will still work.",
          "success"
        );
      }
    }
  } catch (_error) {
    populateTraceModes([]);
    populateExportFormats([]);
    state.backendReady = false;
    setBackendStatus("Backend unavailable", "danger");
    if (showMessage) {
      setTraceMessage(
        "Unable to reach the tracer backend. Start the local server with `node server.js`.",
        "error"
      );
    }
  }
}

async function loadSavedTraces(showMessage = true) {
  setLoading(true);
  try {
    const payload = await apiRequest("/api/traces", { method: "GET" });
    const traces = Array.isArray(payload?.traces) ? payload.traces : [];
    state.backendReady = true;
    loadTraces(traces, traces[0]?.id || null);
    if (showMessage) {
      setTraceMessage(
        traces.length
          ? `Loaded ${traces.length} stored trace session${traces.length === 1 ? "" : "s"}.`
          : "Backend is ready. No stored traces yet.",
        "success"
      );
    }
  } catch (error) {
    state.backendReady = false;
    setBackendStatus("Backend unavailable", "danger");
    loadTraces([]);
    if (showMessage) {
      setTraceMessage(
        "Unable to reach the tracer backend. Start the local server with `node server.js`.",
        "error"
      );
    }
  } finally {
    setLoading(false);
  }
}

function collectPendingTraceRequests(options = {}) {
  const manualRequests = options.importsOnly ? [] : parseUrlLines(els.urlInput.value);
  const importedRequests = getSelectedImportRequests();
  return options.importsOnly
    ? importedRequests
    : mergeUniqueRequests(manualRequests, importedRequests);
}

async function runLiveTrace(options = {}) {
  const urls = collectPendingTraceRequests(options);
  if (!urls.length) {
    setTraceMessage(
      options.importsOnly
        ? "Select one or more imported links first."
        : "Paste one or more starting requests first, or import files and select links to test.",
      "error"
    );
    return;
  }
  const appleAppIds = parseIdentifierLines(els.appleAppIdsInput?.value || "");
  const androidPackages = parseIdentifierLines(els.androidPackagesInput?.value || "");
  const selectedImportCount = getSelectedImportRequests().length;
  const manualCount = options.importsOnly ? 0 : parseUrlLines(els.urlInput.value).length;

  setLoading(true);
  setTraceMessage(
    `Tracing ${urls.length} independent request session${urls.length === 1 ? "" : "s"} through the backend with ${els.traceModeSelect.selectedOptions[0].textContent}.${selectedImportCount ? ` ${selectedImportCount} selected import${selectedImportCount === 1 ? "" : "s"} included.` : manualCount ? ` ${manualCount} manual request${manualCount === 1 ? "" : "s"} included.` : ""}`,
    "success"
  );

  try {
    const payload = await apiRequest("/api/trace", {
      method: "POST",
      body: JSON.stringify({
        urls,
        deviceProfile: els.deviceProfileSelect.value,
        traceMode: els.traceModeSelect.value,
        verificationExpectations: {
          appleAppIds,
          androidPackages
        }
      })
    });

    const traces = Array.isArray(payload?.traces) ? payload.traces : [];
    state.backendReady = true;
    setBackendStatus(
      els.traceModeSelect.value === "hybrid" ? "Hybrid ready" : "Fetch ready",
      "success"
    );
    loadTraces(traces, traces[0]?.id || null);
    setTraceMessage(
      `Traced ${traces.length} independent request session${traces.length === 1 ? "" : "s"} using the ${els.deviceProfileSelect.selectedOptions[0].textContent} profile and ${els.traceModeSelect.selectedOptions[0].textContent}.`,
      "success"
    );
  } catch (error) {
    state.backendReady = false;
    setBackendStatus("Backend unavailable", "danger");
    setTraceMessage(error.message || "Live tracing failed.", "error");
  } finally {
    setLoading(false);
  }
}

async function clearSavedTraces() {
  setLoading(true);
  try {
    await apiRequest("/api/traces", { method: "DELETE" });
    state.backendReady = true;
    setBackendStatus("Backend ready", "success");
    loadTraces([]);
    setTraceMessage("Stored traces cleared from the local backend.", "success");
  } catch (error) {
    state.backendReady = false;
    setBackendStatus("Backend unavailable", "danger");
    setTraceMessage(error.message || "Unable to clear stored traces.", "error");
  } finally {
    setLoading(false);
  }
}

els.loadSavedTracesButton.addEventListener("click", () => {
  loadSavedTraces(true);
});
els.clearSavedTracesButton.addEventListener("click", clearSavedTraces);
[els.runTraceButton, els.runTraceButtonSecondary]
  .filter(Boolean)
  .forEach((button) => {
    button.addEventListener("click", runLiveTrace);
  });

if (els.bulkImportInput) {
  els.bulkImportInput.addEventListener("change", (event) => {
    importBulkFiles(event.target.files);
  });
}

if (els.clearImportedLinksButton) {
  els.clearImportedLinksButton.addEventListener("click", () => {
    clearImportedCandidates();
  });
}

if (els.importReviewPanel) {
  els.importReviewPanel.addEventListener("click", (event) => {
    if (event.target.closest(TAP_TARGET_LINK_SELECTOR)) {
      return;
    }

    const action = event.target.closest("[data-import-action]")?.dataset.importAction;
    if (!action) {
      const candidateCard = event.target.closest(".import-candidate");
      if (!candidateCard) {
        return;
      }

      const checkbox = candidateCard.querySelector("[data-import-candidate-id]");
      if (!checkbox || event.target === checkbox) {
        return;
      }

      checkbox.checked = !checkbox.checked;
      checkbox.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }

    if (action === "select-all") {
      setImportCandidateSelection(true);
      return;
    }

    if (action === "clear-selection") {
      setImportCandidateSelection(false);
      return;
    }

    if (action === "add-to-input") {
      appendSelectedImportsToComposer();
      return;
    }

    if (action === "run-selected") {
      runLiveTrace({ importsOnly: true });
    }
  });

  els.importReviewPanel.addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-import-candidate-id]");
    if (!checkbox) {
      return;
    }

    const candidateId = checkbox.dataset.importCandidateId;
    state.importCandidates = state.importCandidates.map((candidate) =>
      candidate.id === candidateId
        ? { ...candidate, selected: checkbox.checked }
        : candidate
    );
    renderImportReview();
  });
}

els.searchInput.addEventListener("input", (event) => {
  state.search = event.target.value.trim();
  render();
});

[els.simpleModeButton, els.technicalModeButton].forEach((button) => {
  button.addEventListener("click", () => {
    state.mode = button.dataset.mode;
    if (state.mode === "simple" && ["technical", "raw"].includes(state.detailSection)) {
      state.detailSection = "overview";
    }
    els.simpleModeButton.classList.toggle("is-active", state.mode === "simple");
    els.technicalModeButton.classList.toggle("is-active", state.mode === "technical");
    els.simpleModeButton.setAttribute("aria-selected", String(state.mode === "simple"));
    els.technicalModeButton.setAttribute("aria-selected", String(state.mode === "technical"));
    render();
  });
});

els.showOnlyIssues.addEventListener("change", (event) => {
  state.showOnlyIssues = event.target.checked;
  render();
});

els.showOnlyHandoffs.addEventListener("change", (event) => {
  state.showOnlyHandoffs = event.target.checked;
  render();
});

setBackendStatus("Checking backend...", "warn");
setDefaultTraceMessage();
loadTraces([]);
loadBackendHealth(false);

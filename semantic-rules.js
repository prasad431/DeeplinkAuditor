const fs = require("node:fs");
const path = require("node:path");

const LOCAL_RULES_PATH = path.join(__dirname, "semantic-rules.local.json");

const SEMANTIC_CONFIG = {
  appRouteHostTokens: ["app", "mobile", "m", "open", "launch", "link", "native", "wallet"],
  appRoutePathTokens: [
    "app",
    "apps",
    "mobile",
    "open",
    "launch",
    "deeplink",
    "deep",
    "link",
    "route",
    "screen",
    "native",
    "universal",
    "intent"
  ],
  redirectPathTokens: [
    "redirect",
    "redir",
    "go",
    "out",
    "open",
    "launch",
    "continue",
    "forward",
    "jump",
    "click",
    "track",
    "link",
    "resolve",
    "deeplink",
    "deep"
  ],
  deepLinkQueryTokens: [
    "target",
    "screen",
    "page",
    "route",
    "link",
    "deeplink",
    "deep",
    "redirect",
    "redirecturi",
    "redirecturl",
    "destination",
    "dest",
    "url",
    "uri",
    "scheme",
    "action",
    "intent",
    "next",
    "continue",
    "fallback",
    "fallbackurl",
    "browserfallbackurl"
  ],
  trackingQueryPatterns: [
    /^utm_/i,
    /^wt\./i,
    /^mc_/i,
    /^(gclid|fbclid|msclkid|dclid|cmpid|campaignid|cid|source|ref|referrer)$/i
  ],
  wrapperPayloadKeys: [
    "q",
    "qs",
    "payload",
    "data",
    "blob",
    "enc",
    "encrypted",
    "token",
    "state",
    "redirectdata",
    "redirdata",
    "destinationdata"
  ],
  endpointFileExtensions: [".go", ".php", ".aspx", ".ashx", ".jsp", ".do", ".action", ".cgi"],
  opaquePayloadMinLength: 24,
  commercialProviderHosts: {
    branch: ["app.link", "bnc.lt"],
    firebase: ["page.link"],
    appsflyer: ["onelink.me", "app.appsflyer.com"],
    adjust: ["adj.st", "app.adjust.com", "go.link"],
    kochava: ["smart.link", "lnk.to", "kochava.com"]
  },
  storeHosts: {
    appStore: ["apps.apple.com", "itunes.apple.com"],
    playStore: ["play.google.com"]
  }
};

let cachedLocalRuleState = {
  mtimeMs: null,
  rules: []
};

function evaluateUrlSemantics(urlString, details, options = {}) {
  const context = buildSemanticContext(urlString, details);
  const signals = [];
  const artifacts = [];

  if (context.commercialProviderName) {
    signals.push("Commercial deep-link provider");
    artifacts.push(`Commercial provider host: ${context.commercialProviderLabel}`);
  }

  if (context.storeDestinationType === "app-store-target") {
    signals.push("App Store destination");
    artifacts.push(`Store destination: ${details.host || "App Store"}`);
  } else if (context.storeDestinationType === "play-store-target") {
    signals.push("Play Store destination");
    artifacts.push(`Store destination: ${details.host || "Play Store"}`);
  }

  const appRouteScore =
    (context.hasAppLikeHostLabel ? 2 : 0) +
    (context.appLikeSegmentCount >= 2 ? 2 : context.appLikeSegmentCount === 1 ? 1 : 0) +
    (context.looksLikeLandingDocument ? 1 : 0) +
    (context.deepLinkHintQueryCount >= 1 ? 1 : 0) +
    (context.nestedDestinationParams.length > 0 ? 1 : 0);

  if (appRouteScore >= 4) {
    signals.push("Potential app-route landing URL");
    artifacts.push(`App-route style path: ${details.pathname || "/"}`);
  }

  const redirectEndpointScore =
    (context.redirectLikeSegmentCount >= 1 ? 2 : 0) +
    (context.deepLinkHintQueryCount >= 1 ? 1 : 0) +
    (context.nestedDestinationParams.length > 0 ? 2 : 0) +
    (context.opaquePayloadParams.length > 0 ? 1 : 0) +
    (context.looksLikeEndpointFile ? 1 : 0);

  if (redirectEndpointScore >= 3) {
    signals.push("Potential deep-link redirect endpoint");
    artifacts.push(`Redirect-style path: ${details.pathname || "/"}`);
  }

  if (
    context.deepLinkHintQueryCount >= 2 ||
    (context.deepLinkHintQueryCount >= 1 &&
      (context.nestedDestinationParams.length > 0 || context.opaquePayloadParams.length > 0))
  ) {
    signals.push("Deep-link parameter bundle");
  }

  if (context.trackingHintKeys.length) {
    signals.push("Campaign or tracking parameters");
    artifacts.push(`Tracking query keys: ${context.trackingHintKeys.join(", ")}`);
  }

  if (context.nestedDestinationParams.length) {
    signals.push("Nested destination parameter");
    artifacts.push(
      `Nested destination params: ${context.nestedDestinationParams
        .map((item) => `${item.key} -> ${truncateValue(item.value, 120)}`)
        .join(" | ")}`
    );
  }

  if (context.opaquePayloadParams.length) {
    signals.push("Wrapped or opaque destination payload");
    artifacts.push(
      `Opaque payload params: ${context.opaquePayloadParams
        .map((item) => `${item.key} (${item.length} chars)`)
        .join(", ")}`
    );
  }

  if (context.queryKeys.length >= 3 && context.looksLikeEndpointFile) {
    signals.push("Parameter-driven endpoint");
  }

  const customRules = [
    ...loadLocalSemanticRules(),
    ...(Array.isArray(options.customRules) ? options.customRules : [])
  ];
  const customMatches = evaluateCustomRules(context, customRules);

  return {
    signals: uniqueValues([...signals, ...customMatches.signals]),
    artifacts: uniqueValues([...artifacts, ...customMatches.artifacts])
  };
}

function buildSemanticContext(_urlString, details) {
  const host = String(details.host || "").toLowerCase();
  const path = String(details.pathname || "").toLowerCase();
  const hostLabels = host.split(".").filter(Boolean);
  const pathSegments = path.split("/").filter(Boolean);
  const compactPathSegments = pathSegments.map(compactToken);
  const queryKeys = (details.queryParams || []).map((param) => String(param.key || "").toLowerCase());
  const compactQueryKeys = queryKeys.map(compactToken);
  const lastSegment = pathSegments[pathSegments.length - 1] || "";

  const hasAppLikeHostLabel = hostLabels.some((label) =>
    matchesAnyToken([compactToken(label), ...extractTokens(label)], SEMANTIC_CONFIG.appRouteHostTokens)
  );

  const appLikeSegmentCount = compactPathSegments.filter((segment) =>
    matchesAnyToken([segment], SEMANTIC_CONFIG.appRoutePathTokens)
  ).length;

  const redirectLikeSegmentCount = compactPathSegments.filter((segment) =>
    matchesAnyToken([segment], SEMANTIC_CONFIG.redirectPathTokens)
  ).length;

  const deepLinkHintQueryCount = compactQueryKeys.filter((key) =>
    matchesAnyToken([key], SEMANTIC_CONFIG.deepLinkQueryTokens)
  ).length;

  const trackingHintKeys = queryKeys.filter((key) =>
    SEMANTIC_CONFIG.trackingQueryPatterns.some((pattern) => pattern.test(key))
  );

  const nestedDestinationParams = (details.queryParams || [])
    .map((param) => ({
      key: String(param.key || ""),
      value: decodeMaybe(param.value || "")
    }))
    .filter((param) => looksLikeDestinationValue(param.value));

  const opaquePayloadParams = (details.queryParams || [])
    .map((param) => ({
      key: String(param.key || ""),
      compactKey: compactToken(param.key || ""),
      value: String(param.value || "")
    }))
    .filter((param) =>
      SEMANTIC_CONFIG.wrapperPayloadKeys.includes(param.compactKey) &&
      isLikelyOpaquePayload(param.value)
    )
    .map((param) => ({
      key: param.key,
      length: param.value.length
    }));

  const commercialProviderName = detectCommercialProvider(host);
  const storeDestinationType = classifyStoreDestination(details);
  const commercialProviderLabels = {
    branch: "Branch",
    firebase: "Firebase Dynamic Links",
    appsflyer: "AppsFlyer OneLink",
    adjust: "Adjust",
    kochava: "Kochava"
  };

  return {
    urlString: _urlString,
    details,
    queryKeys,
    hasAppLikeHostLabel,
    appLikeSegmentCount,
    redirectLikeSegmentCount,
    deepLinkHintQueryCount,
    trackingHintKeys,
    nestedDestinationParams,
    opaquePayloadParams,
    commercialProviderName,
    commercialProviderLabel: commercialProviderName
      ? `${commercialProviderLabels[commercialProviderName]} (${details.host || host})`
      : "",
    storeDestinationType,
    looksLikeLandingDocument:
      lastSegment === "index.html" || lastSegment.endsWith(".html") || lastSegment.endsWith(".htm"),
    looksLikeEndpointFile: SEMANTIC_CONFIG.endpointFileExtensions.some((extension) =>
      lastSegment.endsWith(extension)
    )
  };
}

function detectCommercialProvider(host) {
  const normalizedHost = String(host || "").toLowerCase();

  for (const [provider, hostPatterns] of Object.entries(SEMANTIC_CONFIG.commercialProviderHosts)) {
    if (hostPatterns.some((pattern) => normalizedHost === pattern || normalizedHost.endsWith(`.${pattern}`))) {
      return provider;
    }
  }

  return "";
}

function classifyStoreDestination(details) {
  const host = String(details.host || "").toLowerCase();
  const path = String(details.pathname || "").toLowerCase();

  if (
    SEMANTIC_CONFIG.storeHosts.appStore.some(
      (pattern) => host === pattern || host.endsWith(`.${pattern}`)
    )
  ) {
    return "app-store-target";
  }

  if (
    SEMANTIC_CONFIG.storeHosts.playStore.some(
      (pattern) => (host === pattern || host.endsWith(`.${pattern}`)) && path.startsWith("/store/apps")
    )
  ) {
    return "play-store-target";
  }

  return "";
}

function matchesAnyToken(candidateTokens, ruleTokens) {
  return candidateTokens.some((candidate) =>
    ruleTokens.some((ruleToken) => candidate === compactToken(ruleToken) || candidate.includes(compactToken(ruleToken)))
  );
}

function extractTokens(value) {
  return String(value || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(compactToken);
}

function compactToken(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function decodeMaybe(value) {
  const text = String(value || "");
  try {
    return decodeURIComponent(text);
  } catch (_error) {
    return text;
  }
}

function looksLikeDestinationValue(value) {
  const decoded = String(value || "").trim();
  return (
    /^https?:\/\//i.test(decoded) ||
    /^intent:/i.test(decoded) ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(decoded) ||
    /^[a-z][a-z0-9+.-]*:/i.test(decoded)
  );
}

function isLikelyOpaquePayload(value) {
  const text = String(value || "").trim();
  if (text.length < SEMANTIC_CONFIG.opaquePayloadMinLength) {
    return false;
  }
  if (/^https?:\/\//i.test(text)) {
    return false;
  }
  return /^[a-z0-9%+/_=-]+$/i.test(text) && !/\s/.test(text);
}

function truncateValue(value, maxLength) {
  const text = String(value || "");
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

function uniqueValues(values) {
  return [...new Set(values)];
}

function loadLocalSemanticRules() {
  try {
    const stats = fs.statSync(LOCAL_RULES_PATH);
    if (cachedLocalRuleState.mtimeMs === stats.mtimeMs) {
      return cachedLocalRuleState.rules;
    }

    const raw = fs.readFileSync(LOCAL_RULES_PATH, "utf8");
    const parsed = JSON.parse(raw);
    const rules = Array.isArray(parsed?.rules) ? parsed.rules : [];
    cachedLocalRuleState = {
      mtimeMs: stats.mtimeMs,
      rules
    };
    return rules;
  } catch (_error) {
    cachedLocalRuleState = {
      mtimeMs: null,
      rules: []
    };
    return [];
  }
}

function evaluateCustomRules(context, rules) {
  const signals = [];
  const artifacts = [];

  for (const rule of rules) {
    if (!rule || typeof rule !== "object") {
      continue;
    }

    if (!matchesCustomRule(context, rule.match || {})) {
      continue;
    }

    if (Array.isArray(rule.signals)) {
      signals.push(...rule.signals.filter(Boolean));
    }

    if (Array.isArray(rule.artifacts)) {
      artifacts.push(
        ...rule.artifacts
          .filter(Boolean)
          .map((artifact) => renderArtifactTemplate(String(artifact), rule, context))
      );
    }

    if (rule.id) {
      artifacts.push(`Matched custom semantic rule: ${rule.id}`);
    }
  }

  return {
    signals: uniqueValues(signals),
    artifacts: uniqueValues(artifacts)
  };
}

function matchesCustomRule(context, match) {
  if (!match || typeof match !== "object") {
    return false;
  }

  const checks = [
    checkIncludesAny(context.details.host, match.hostIncludesAny),
    checkRegexAny(context.details.host, match.hostRegexAny),
    checkIncludesAny(context.details.pathname, match.pathIncludesAny),
    checkRegexAny(context.details.pathname, match.pathRegexAny),
    checkIncludesAny(context.urlString, match.urlIncludesAny),
    checkRegexAny(context.urlString, match.urlRegexAny),
    checkArrayAny(context.queryKeys, match.queryKeysAny, compactToken),
    checkArrayAll(context.queryKeys, match.queryKeysAll, compactToken),
    checkQueryValueIncludesAny(context, match.queryValueIncludesAny),
    checkQueryValueRegexAny(context, match.queryValueRegexAny),
    checkArrayAny(
      context.nestedDestinationParams.map((item) => item.key),
      match.nestedDestinationParamKeysAny,
      compactToken
    ),
    checkArrayAny(
      context.opaquePayloadParams.map((item) => item.key),
      match.opaquePayloadKeysAny,
      compactToken
    ),
    checkNumericMin(context.deepLinkHintQueryCount, match.minDeepLinkHintQueryCount),
    checkNumericMin(context.appLikeSegmentCount, match.minAppLikeSegmentCount),
    checkNumericMin(context.redirectLikeSegmentCount, match.minRedirectLikeSegmentCount)
  ].filter((result) => result !== null);

  return checks.length > 0 && checks.every(Boolean);
}

function checkIncludesAny(value, needles) {
  if (!Array.isArray(needles) || !needles.length) {
    return null;
  }
  const haystack = String(value || "").toLowerCase();
  return needles.some((needle) => haystack.includes(String(needle || "").toLowerCase()));
}

function checkRegexAny(value, regexStrings) {
  if (!Array.isArray(regexStrings) || !regexStrings.length) {
    return null;
  }
  const haystack = String(value || "");
  return regexStrings.some((pattern) => safeRegexTest(pattern, haystack));
}

function checkArrayAny(values, expectedValues, normalizer = (value) => String(value || "").toLowerCase()) {
  if (!Array.isArray(expectedValues) || !expectedValues.length) {
    return null;
  }
  const actual = values.map(normalizer);
  return expectedValues.some((expected) => actual.includes(normalizer(expected)));
}

function checkArrayAll(values, expectedValues, normalizer = (value) => String(value || "").toLowerCase()) {
  if (!Array.isArray(expectedValues) || !expectedValues.length) {
    return null;
  }
  const actual = values.map(normalizer);
  return expectedValues.every((expected) => actual.includes(normalizer(expected)));
}

function checkQueryValueIncludesAny(context, needles) {
  if (!Array.isArray(needles) || !needles.length) {
    return null;
  }
  const queryValues = context.details.queryParams.map((param) => decodeMaybe(param.value || "").toLowerCase());
  return needles.some((needle) =>
    queryValues.some((value) => value.includes(String(needle || "").toLowerCase()))
  );
}

function checkQueryValueRegexAny(context, regexStrings) {
  if (!Array.isArray(regexStrings) || !regexStrings.length) {
    return null;
  }
  const queryValues = context.details.queryParams.map((param) => decodeMaybe(param.value || ""));
  return regexStrings.some((pattern) => queryValues.some((value) => safeRegexTest(pattern, value)));
}

function checkNumericMin(actual, expected) {
  if (expected === undefined || expected === null) {
    return null;
  }
  const expectedNumber = Number(expected);
  if (!Number.isFinite(expectedNumber)) {
    return null;
  }
  return Number(actual) >= expectedNumber;
}

function safeRegexTest(pattern, value) {
  try {
    return new RegExp(pattern, "i").test(String(value || ""));
  } catch (_error) {
    return false;
  }
}

function renderArtifactTemplate(template, rule, context) {
  return template
    .replaceAll("{ruleId}", String(rule.id || "custom-rule"))
    .replaceAll("{host}", String(context.details.host || ""))
    .replaceAll("{path}", String(context.details.pathname || ""))
    .replaceAll("{url}", String(context.urlString || ""));
}

module.exports = {
  LOCAL_RULES_PATH,
  SEMANTIC_CONFIG,
  evaluateUrlSemantics,
  evaluateCustomRules,
  loadLocalSemanticRules
};

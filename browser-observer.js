const fs = require("node:fs");

const DEFAULT_BROWSER_OPTIONS = {
  browserNavigationTimeoutMs: 15000,
  browserSettlingTimeMs: 2500,
  maxPayloadPreviewChars: 2400
};

const BROWSER_INSTRUMENTATION = `
(() => {
  const recorder = (payload) => {
    try {
      if (typeof window.__deepLinkAuditRecord === "function") {
        window.__deepLinkAuditRecord({
          href: String(window.location.href || ""),
          timestamp: Date.now(),
          ...payload
        });
      }
    } catch (_error) {
      // Best effort only.
    }
  };

  const previewValue = (value) => {
    if (value === null || value === undefined) {
      return "";
    }

    try {
      if (typeof value === "string") {
        return value.slice(0, 240);
      }
      return JSON.stringify(value).slice(0, 240);
    } catch (_error) {
      return String(value).slice(0, 240);
    }
  };

  const absoluteUrl = (target) => {
    if (target === null || target === undefined || target === "") {
      return "";
    }

    try {
      return String(new URL(String(target), window.location.href));
    } catch (_error) {
      return String(target);
    }
  };

  const patchMethod = (owner, methodName, eventType, payloadBuilder) => {
    const original = owner && owner[methodName];
    if (typeof original !== "function") {
      return;
    }

    Object.defineProperty(owner, methodName, {
      configurable: true,
      writable: true,
      value(...args) {
        try {
          recorder({
            type: eventType,
            ...payloadBuilder(...args)
          });
        } catch (_error) {
          // Ignore instrumentation issues and let the page continue.
        }
        return original.apply(this, args);
      }
    });
  };

  patchMethod(window.history, "pushState", "history.pushState", (_state, _title, url) => ({
    target: absoluteUrl(url),
    detail: "history.pushState"
  }));

  patchMethod(window.history, "replaceState", "history.replaceState", (_state, _title, url) => ({
    target: absoluteUrl(url),
    detail: "history.replaceState"
  }));

  const locationPrototype = Object.getPrototypeOf(window.location);
  if (locationPrototype) {
    patchMethod(locationPrototype, "assign", "location.assign", (url) => ({
      target: absoluteUrl(url),
      detail: "window.location.assign"
    }));

    patchMethod(locationPrototype, "replace", "location.replace", (url) => ({
      target: absoluteUrl(url),
      detail: "window.location.replace"
    }));
  }

  patchMethod(window, "open", "window.open", (url, target) => ({
    target: absoluteUrl(url),
    detail: target ? String(target) : "window.open"
  }));

  patchMethod(window, "postMessage", "window.postMessage", (message, targetOrigin) => ({
    target: String(window.location.href || ""),
    detail: "window.postMessage",
    targetOrigin: targetOrigin ? String(targetOrigin) : "",
    messagePreview: previewValue(message)
  }));

  if (window.HTMLFormElement && window.HTMLFormElement.prototype) {
    patchMethod(window.HTMLFormElement.prototype, "submit", "form.submit", function submitPatch() {
      const action = this && this.action ? absoluteUrl(this.action) : window.location.href;
      return {
        target: action,
        method: this && this.method ? String(this.method).toUpperCase() : "GET",
        detail: "HTMLFormElement.submit"
      };
    });
  }

  window.addEventListener(
    "click",
    (event) => {
      const anchor = event.target && event.target.closest ? event.target.closest("a[href]") : null;
      if (!anchor) {
        return;
      }
      recorder({
        type: "anchor.click",
        target: absoluteUrl(anchor.getAttribute("href")),
        detail: anchor.target || "anchor.click"
      });
    },
    true
  );

  window.addEventListener("hashchange", () => {
    recorder({
      type: "hashchange",
      target: String(window.location.href || ""),
      detail: "hashchange"
    });
  });

  window.addEventListener("popstate", () => {
    recorder({
      type: "popstate",
      target: String(window.location.href || ""),
      detail: "popstate"
    });
  });

  const patchDocumentCookie = () => {
    try {
      const prototypeChain = [
        window.Document && window.Document.prototype,
        Object.getPrototypeOf(document)
      ].filter(Boolean);

      const descriptor = prototypeChain
        .map((owner) => Object.getOwnPropertyDescriptor(owner, "cookie"))
        .find((candidate) => candidate && typeof candidate.set === "function");

      if (!descriptor || typeof descriptor.set !== "function") {
        return;
      }

      Object.defineProperty(document, "cookie", {
        configurable: true,
        enumerable: descriptor.enumerable ?? true,
        get() {
          return typeof descriptor.get === "function" ? descriptor.get.call(document) : "";
        },
        set(value) {
          const cookieValue = String(value ?? "");
          try {
            recorder({
              type: "document.cookie.set",
              target: String(window.location.href || ""),
              detail: "document.cookie",
              cookieValue
            });
          } catch (_error) {
            // Ignore instrumentation issues and let the page continue.
          }
          return descriptor.set.call(document, value);
        }
      });
    } catch (_error) {
      // Ignore instrumentation issues and let the page continue.
    }
  };

  const buildCookieMutationString = (name, value, options = {}) => {
    const normalizedName = String(name || "").trim();
    if (!normalizedName) {
      return "";
    }

    const parts = [normalizedName + "=" + String(value ?? "")];
    if (options.path) {
      parts.push("Path=" + String(options.path));
    }
    if (options.domain) {
      parts.push("Domain=" + String(options.domain));
    }
    if (options.secure) {
      parts.push("Secure");
    }
    if (options.httpOnly) {
      parts.push("HttpOnly");
    }
    if (options.sameSite) {
      parts.push("SameSite=" + String(options.sameSite));
    }
    if (options.expires) {
      const expiresAt = new Date(options.expires);
      if (!Number.isNaN(expiresAt.getTime())) {
        parts.push("Expires=" + expiresAt.toUTCString());
      }
    }
    if (Number.isFinite(Number(options.maxAge))) {
      parts.push("Max-Age=" + Number(options.maxAge));
    }
    return parts.join("; ");
  };

  const normalizeCookieStoreSetArgs = (args) => {
    if (!args.length) {
      return null;
    }

    if (typeof args[0] === "string") {
      return {
        name: String(args[0] || ""),
        value: String(args[1] ?? "")
      };
    }

    if (args[0] && typeof args[0] === "object") {
      return {
        name: String(args[0].name || ""),
        value: String(args[0].value ?? ""),
        domain: args[0].domain ? String(args[0].domain) : "",
        path: args[0].path ? String(args[0].path) : "",
        secure: Boolean(args[0].secure),
        httpOnly: Boolean(args[0].httpOnly),
        sameSite: args[0].sameSite ? String(args[0].sameSite) : "",
        expires: args[0].expires || ""
      };
    }

    return null;
  };

  const normalizeCookieStoreDeleteArgs = (args) => {
    if (!args.length) {
      return null;
    }

    if (typeof args[0] === "string") {
      return {
        name: String(args[0] || ""),
        value: "",
        maxAge: 0
      };
    }

    if (args[0] && typeof args[0] === "object") {
      return {
        name: String(args[0].name || ""),
        value: "",
        domain: args[0].domain ? String(args[0].domain) : "",
        path: args[0].path ? String(args[0].path) : "",
        secure: Boolean(args[0].secure),
        httpOnly: Boolean(args[0].httpOnly),
        sameSite: args[0].sameSite ? String(args[0].sameSite) : "",
        expires: new Date(0).toISOString(),
        maxAge: 0
      };
    }

    return null;
  };

  const patchCookieStore = () => {
    if (!window.cookieStore || typeof window.cookieStore !== "object") {
      return;
    }

    patchMethod(window.cookieStore, "set", "cookieStore.set", (...args) => {
      const details = normalizeCookieStoreSetArgs(args);
      return {
        target: String(window.location.href || ""),
        detail: "cookieStore.set",
        cookieValue: details
          ? buildCookieMutationString(details.name, details.value, details)
          : ""
      };
    });

    patchMethod(window.cookieStore, "delete", "cookieStore.delete", (...args) => {
      const details = normalizeCookieStoreDeleteArgs(args);
      return {
        target: String(window.location.href || ""),
        detail: "cookieStore.delete",
        cookieValue: details
          ? buildCookieMutationString(details.name, details.value, details)
          : ""
      };
    });
  };

  const patchServiceWorker = () => {
    if (!navigator.serviceWorker || typeof navigator.serviceWorker !== "object") {
      return;
    }

    patchMethod(navigator.serviceWorker, "register", "serviceWorker.register", (scriptUrl, options) => ({
      target: absoluteUrl(scriptUrl),
      detail: "serviceWorker.register",
      scopeUrl: options && options.scope ? absoluteUrl(options.scope) : ""
    }));

    try {
      navigator.serviceWorker.addEventListener("message", (event) => {
        recorder({
          type: "serviceWorker.message",
          target: String(window.location.href || ""),
          detail: "serviceWorker.message",
          eventOrigin: event && event.origin ? String(event.origin) : "",
          messagePreview: previewValue(event ? event.data : "")
        });
      });

      navigator.serviceWorker.addEventListener("controllerchange", () => {
        recorder({
          type: "serviceWorker.controllerchange",
          target: String(window.location.href || ""),
          detail: "serviceWorker.controllerchange"
        });
      });
    } catch (_error) {
      // Ignore instrumentation issues and let the page continue.
    }

    try {
      navigator.serviceWorker.ready
        .then((registration) => {
          recorder({
            type: "serviceWorker.ready",
            target: String(window.location.href || ""),
            detail: "serviceWorker.ready",
            scopeUrl: registration && registration.scope ? absoluteUrl(registration.scope) : ""
          });
        })
        .catch(() => {});
    } catch (_error) {
      // Ignore instrumentation issues and let the page continue.
    }
  };

  window.addEventListener("message", (event) => {
    recorder({
      type: "message.receive",
      target: String(window.location.href || ""),
      detail: "message",
      eventOrigin: event && event.origin ? String(event.origin) : "",
      messagePreview: previewValue(event ? event.data : "")
    });
  }, true);

  patchCookieStore();
  patchDocumentCookie();
  patchServiceWorker();
})();
`;

let cachedCapability = null;

function getBrowserObserverCapability() {
  if (cachedCapability) {
    return cachedCapability;
  }

  let puppeteer;
  let packageName = "";

  try {
    puppeteer = require("puppeteer");
    packageName = "puppeteer";
  } catch (_error) {
    try {
      puppeteer = require("puppeteer-core");
      packageName = "puppeteer-core";
    } catch (innerError) {
      cachedCapability = {
        available: false,
        engine: "Puppeteer",
        packageName: "",
        executablePath: "",
        reason: innerError.message || "Puppeteer is not installed."
      };
      return cachedCapability;
    }
  }

  const executablePath = resolveBrowserExecutable(puppeteer);
  if (packageName === "puppeteer-core" && !executablePath) {
    cachedCapability = {
      available: false,
      engine: "Puppeteer",
      packageName,
      executablePath: "",
      reason: "No Chrome or Chromium executable was found for puppeteer-core."
    };
    return cachedCapability;
  }

  cachedCapability = {
    available: true,
    engine: "Puppeteer",
    packageName,
    executablePath,
    puppeteer,
    reason: ""
  };
  return cachedCapability;
}

async function observeUrlInBrowser(inputUrl, options = {}) {
  const capability = getBrowserObserverCapability();
  if (!capability.available) {
    return createUnavailableObservation(capability.reason || "Browser observer is unavailable.");
  }

  const settings = {
    ...DEFAULT_BROWSER_OPTIONS,
    ...options
  };
  const startedAt = new Date().toISOString();
  const events = [];
  let browser = null;
  let page = null;
  let lastMainDocument = null;
  let navigationError = null;

  try {
    browser = await capability.puppeteer.launch({
      headless: true,
      executablePath: capability.executablePath || undefined,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-background-networking",
        "--disable-background-timer-throttling"
      ]
    });

    page = await browser.newPage();
    await applyProfileToPage(page, settings.requestProfile || {}, settings.deviceProfile || "ios");
    await page.setExtraHTTPHeaders({
      "accept-language": "en-US,en;q=0.9",
      "cache-control": "no-cache",
      pragma: "no-cache"
    });
    await page.setDefaultNavigationTimeout(settings.browserNavigationTimeoutMs);

    await page.exposeFunction("__deepLinkAuditRecord", (payload) => {
      const event = normalizeInstrumentedEvent(payload);
      if (event) {
        events.push(event);
      }
    });
    await page.evaluateOnNewDocument(BROWSER_INSTRUMENTATION);

    page.on("request", (request) => {
      if (!shouldRecordBrowserRequest(request, page)) {
        return;
      }

      events.push(
        createBrowserEvent({
          kind: isNonHttpScheme(request.url()) ? "handoff" : "request",
          title: "Browser navigation requested",
          source: safePageUrl(page) || inputUrl,
          target: request.url(),
          statusCode: "",
          mechanism: "Browser Navigation Request",
          notes: "The browser started a top-level document navigation request.",
          request: buildBrowserRequestSnapshot(request, settings.maxPayloadPreviewChars),
          response: createEmptyResponseSnapshot("browser-request"),
          navigation: buildNavigationSnapshot({
            resolvedTarget: request.url()
          }),
          observedBy: "browser"
        })
      );
    });

    page.on("response", async (response) => {
      const request = response.request();
      if (!shouldRecordBrowserRequest(request, page)) {
        return;
      }

      lastMainDocument = {
        url: response.url(),
        statusCode: response.status()
      };

      const headers = response.headers();
      const locationHeader = headers.location || headers.Location || "";
      const resolvedLocation = locationHeader ? resolveTargetUrl(response.url(), locationHeader) : "";
      const bodyPreview = "";

      events.push(
        createBrowserEvent({
          kind: isNonHttpScheme(resolvedLocation)
            ? "handoff"
            : isRedirectStatus(response.status())
              ? "redirect"
              : response.status() >= 400
                ? "error"
                : "final",
          title: isRedirectStatus(response.status())
            ? "Browser redirect response observed"
            : "Browser document response observed",
          source: request.url(),
          target: resolvedLocation || response.url(),
          statusCode: response.status(),
          mechanism: "Browser Navigation Response",
          notes: buildBrowserResponseNote(response.status(), resolvedLocation || response.url()),
          request: buildBrowserRequestSnapshot(request, settings.maxPayloadPreviewChars),
          response: {
            statusCode: response.status(),
            statusText: response.statusText() || "",
            headers,
            headerCount: Object.keys(headers).length,
            contentType: trimContentType(headers["content-type"] || ""),
            contentLength: headers["content-length"] ? Number(headers["content-length"]) || headers["content-length"] : null,
            locationHeader,
            resolvedLocation,
            setCookieHeaders: normalizeSetCookieHeaders(headers["set-cookie"]),
            setCookies: normalizeSetCookieHeaders(headers["set-cookie"])
              .map((headerValue) => parseCookieMutation(headerValue, response.url()))
              .filter(Boolean),
            bodyPreview,
            bodyBytesSampled: 0,
            bodyPreviewTruncated: false
          },
          navigation: buildNavigationSnapshot({
            resolvedTarget: resolvedLocation || response.url()
          }),
          observedBy: "browser"
        })
      );
    });

    page.on("framenavigated", (frame) => {
      const isMainFrame = frame === page.mainFrame();
      const target = frame.url();
      events.push(
        createBrowserEvent({
          kind: isNonHttpScheme(target) ? "handoff" : "redirect",
          title: isMainFrame ? "Browser committed a new page URL" : "Iframe navigated or loaded",
          source: isMainFrame
            ? safePageUrl(page) || inputUrl
            : safeFrameUrl(frame.parentFrame()) || safePageUrl(page) || inputUrl,
          target,
          statusCode: "",
          mechanism: isMainFrame ? "Browser Frame Navigation" : "Browser Iframe Navigation",
          notes: isMainFrame
            ? "The browser committed a top-level navigation after loading or script execution."
            : "A non-top-level frame navigated. This can matter if an embedded redirect bridge later influences the top window.",
          request: null,
          response: createEmptyResponseSnapshot(
            isMainFrame ? "browser-frame-navigation" : "browser-iframe-navigation"
          ),
          navigation: buildNavigationSnapshot({
            resolvedTarget: target
          }),
          observedBy: "browser"
        })
      );
    });

    page.on("requestfailed", (request) => {
      if (!shouldRecordBrowserRequest(request, page)) {
        return;
      }

      const failure = request.failure() || {};
      const target = request.url();
      const appLaunchAttempt =
        isNonHttpScheme(target) ||
        /unknown url scheme|cannot navigate|unsupported url|ERR_UNKNOWN_URL_SCHEME/i.test(
          failure.errorText || ""
        );

      events.push(
        createBrowserEvent({
          kind: appLaunchAttempt ? "handoff" : "error",
          title: appLaunchAttempt
            ? "Browser attempted an app or custom-scheme launch"
            : "Browser navigation failed",
          source: safePageUrl(page) || inputUrl,
          target,
          statusCode: "browser-failed",
          mechanism: appLaunchAttempt ? "Browser App Launch Attempt" : "Browser Navigation Failure",
          notes:
            failure.errorText ||
            "The browser could not complete the navigation request.",
          request: buildBrowserRequestSnapshot(request, settings.maxPayloadPreviewChars),
          response: createEmptyResponseSnapshot(failure.errorText || "browser-request-failed"),
          navigation: buildNavigationSnapshot({
            resolvedTarget: target
          }),
          observedBy: "browser"
        })
      );
    });

    try {
      await launchInitialBrowserRequest(page, inputUrl, settings);
    } catch (error) {
      navigationError = error;
    }

    await delay(settings.browserSettlingTimeMs);
    const completedAt = new Date().toISOString();
    const browserCookies = await page.cookies().catch(() => []);
    const normalizedEvents = finalizeBrowserEvents(events);
    const committedUrl = safePageUrl(page) || inputUrl;
    const observedFinal = deriveLatestObservedBrowserDestination(
      normalizedEvents,
      committedUrl,
      lastMainDocument
    );
    const finalUrl = observedFinal.url || inputUrl;
    const finalStatusCode = observedFinal.statusCode;
    const signals = deriveBrowserSignals(normalizedEvents, finalUrl, inputUrl, lastMainDocument);
    const artifacts = deriveBrowserArtifacts(
      normalizedEvents,
      finalUrl,
      committedUrl,
      browserCookies,
      capability
    );

    return {
      available: true,
      used: true,
      engine: capability.engine,
      packageName: capability.packageName,
      executablePath: capability.executablePath || "",
      startedAt,
      completedAt,
      requestedUrl: inputUrl,
      finalUrl,
      finalDetails: describeUrl(finalUrl),
      finalStatusCode,
      committedUrl,
      committedDetails: describeUrl(committedUrl),
      postLoadNavigationDetected: signals.includes("Browser-observed client navigation"),
      signals,
      artifacts,
      sessionCookies: browserCookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        secure: Boolean(cookie.secure),
        httpOnly: Boolean(cookie.httpOnly),
        sameSite: cookie.sameSite || "",
        expiresAt:
          typeof cookie.expires === "number" && cookie.expires > 0
            ? new Date(cookie.expires * 1000).toISOString()
            : null
      })),
      navigationError: navigationError ? navigationError.message || String(navigationError) : "",
      summary: buildBrowserSummary(
        normalizedEvents,
        finalUrl,
        committedUrl,
        lastMainDocument,
        navigationError
      ),
      events: normalizedEvents
    };
  } catch (error) {
    return {
      ...createUnavailableObservation(error.message || "Browser observation failed."),
      available: true,
      used: false,
      engine: capability.engine,
      packageName: capability.packageName,
      executablePath: capability.executablePath || "",
      startedAt,
      completedAt: new Date().toISOString()
    };
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

function createUnavailableObservation(reason) {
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
    navigationError: reason,
    summary: reason,
    events: []
  };
}

async function launchInitialBrowserRequest(page, inputUrl, settings) {
  const initialRequest = normalizeInitialBrowserRequest(inputUrl, settings.initialRequest || null);

  if (initialRequest.method === "GET") {
    await page.goto(inputUrl, {
      waitUntil: "domcontentloaded",
      timeout: settings.browserNavigationTimeoutMs
    });
    return;
  }

  if (!canReplayAsBrowserForm(initialRequest)) {
    throw new Error(
      "Browser observer can only replay GET requests or form-style POST requests. The fetch tracer still recorded the network flow."
    );
  }

  await page.goto("about:blank", {
    waitUntil: "domcontentloaded",
    timeout: settings.browserNavigationTimeoutMs
  });

  const navigationPromise = page.waitForNavigation({
    waitUntil: "domcontentloaded",
    timeout: settings.browserNavigationTimeoutMs
  });

  await page.evaluate((payload) => {
    const form = document.createElement("form");
    form.method = payload.method;
    form.action = payload.url;
    form.style.display = "none";

    payload.fields.forEach((field) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = field.name;
      input.value = field.value;
      form.appendChild(input);
    });

    document.body.innerHTML = "";
    document.body.appendChild(form);
    form.submit();
  }, {
    method: initialRequest.method,
    url: initialRequest.url,
    fields: initialRequest.fields
  });

  await navigationPromise;
}

async function applyProfileToPage(page, requestProfile, profileKey) {
  if (requestProfile.userAgent) {
    await page.setUserAgent(requestProfile.userAgent);
  }

  const isMobile = profileKey !== "desktop";
  await page.setViewport({
    width: isMobile ? 390 : 1440,
    height: isMobile ? 844 : 900,
    isMobile,
    hasTouch: isMobile,
    deviceScaleFactor: isMobile ? 3 : 1
  });
}

function normalizeInitialBrowserRequest(inputUrl, request) {
  const method = String(request?.method || "GET").toUpperCase();
  const headers = normalizeHeaders(request?.headers || {});
  const body = String(request?.body || request?.payloadPreview || "");
  const contentType = String(headers["content-type"] || "").toLowerCase();
  const fields = buildFormFieldsFromPayload(body, contentType);

  return {
    url: inputUrl,
    method,
    headers,
    payloadPreview: String(request?.payloadPreview || body || ""),
    body,
    fields
  };
}

function canReplayAsBrowserForm(request) {
  if (request.method === "GET") {
    return true;
  }

  if (request.method !== "POST") {
    return false;
  }

  return Array.isArray(request.fields);
}

function buildFormFieldsFromPayload(payloadPreview, contentType) {
  if (!payloadPreview) {
    return [];
  }

  if (!contentType || contentType.includes("application/x-www-form-urlencoded")) {
    return [...new URLSearchParams(payloadPreview).entries()].map(([name, value]) => ({
      name,
      value
    }));
  }

  return null;
}

function shouldRecordBrowserRequest(request, page) {
  if (!request || typeof request.url !== "function") {
    return false;
  }

  const frame = typeof request.frame === "function" ? request.frame() : null;
  const isMainFrame = !frame || frame === page.mainFrame();
  const isNavigationRequest =
    typeof request.isNavigationRequest === "function" ? request.isNavigationRequest() : false;
  const resourceType = typeof request.resourceType === "function" ? request.resourceType() : "";

  return isMainFrame && (isNavigationRequest || resourceType === "document");
}

function normalizeHeaders(headers) {
  if (!headers || typeof headers !== "object") {
    return {};
  }

  return Object.fromEntries(
    Object.entries(headers)
      .filter(([key, value]) => key && value !== undefined && value !== null)
      .map(([key, value]) => [String(key).toLowerCase(), String(value)])
  );
}

function buildBrowserRequestSnapshot(request, maxPayloadPreviewChars) {
  const url = request.url();
  const details = describeUrl(url);
  const headers = typeof request.headers === "function" ? request.headers() : {};
  const payloadPreview = (() => {
    try {
      const value = typeof request.postData === "function" ? request.postData() : "";
      if (!value) {
        return null;
      }
      return String(value).slice(0, maxPayloadPreviewChars);
    } catch (_error) {
      return null;
    }
  })();

  return {
    method: typeof request.method === "function" ? request.method() : "GET",
    url,
    ...details,
    headers,
    headerCount: Object.keys(headers).length,
    cookiesSent: parseCookieHeader(headers.cookie || ""),
    cookieHeader: headers.cookie || "",
    payloadPreview
  };
}

function normalizeInstrumentedEvent(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const target = String(payload.target || payload.href || "");
  const detail = String(payload.detail || payload.type || "");
  const cookieValue = String(payload.cookieValue || "");
  const mechanism = browserMechanismForInstrumentedType(payload.type);
  const title = browserTitleForInstrumentedType(payload.type, target);
  const parsedCookie = isCookieMutationType(payload.type)
    ? parseCookieMutation(cookieValue, payload.href || target)
    : null;
  const evidence = buildInstrumentedEvidence(payload);

  return createBrowserEvent({
    kind:
      isCookieMutationType(payload.type)
        ? "cookie"
        : isBridgeOrServiceWorkerType(payload.type)
          ? "signal"
        : isNonHttpScheme(target)
          ? "handoff"
          : "redirect",
    title,
    source: String(payload.href || ""),
    target,
    statusCode: "",
    mechanism,
    notes:
      isCookieMutationType(payload.type)
        ? `The page invoked ${detail || payload.type || "cookie mutation"} after the document loaded.`
        : isBridgeOrServiceWorkerType(payload.type)
          ? `The browser observed ${detail || payload.type || "cross-context activity"} after the document loaded.`
        : `The page invoked ${detail || payload.type || "browser navigation logic"} after the document loaded.`,
    evidence,
    request: null,
    response:
      isCookieMutationType(payload.type)
        ? {
            ...createEmptyResponseSnapshot("browser-cookie-write"),
            setCookieHeaders: cookieValue ? [cookieValue] : [],
            setCookies: parsedCookie ? [parsedCookie] : []
          }
        : createEmptyResponseSnapshot(detail || "browser-script"),
    navigation: buildNavigationSnapshot({
      resolvedTarget: target
    }),
    observedBy: "browser"
  });
}

function browserMechanismForInstrumentedType(type) {
  switch (type) {
    case "window.postMessage":
    case "message.receive":
      return "Browser Message Bridge";
    case "serviceWorker.register":
    case "serviceWorker.ready":
    case "serviceWorker.message":
    case "serviceWorker.controllerchange":
      return "Browser Service Worker";
    case "history.pushState":
    case "history.replaceState":
    case "popstate":
    case "hashchange":
      return "History API Navigation";
    case "location.assign":
    case "location.replace":
      return "Window Location Call";
    case "window.open":
      return "Browser Window Open";
    case "form.submit":
      return "Browser Form Submission";
    case "anchor.click":
      return "Browser Link Click";
    case "document.cookie.set":
    case "cookieStore.set":
      return "Browser Cookie Write";
    case "cookieStore.delete":
      return "Browser Cookie Delete";
    default:
      return "Browser Script Navigation";
  }
}

function browserTitleForInstrumentedType(type, target) {
  switch (type) {
    case "window.postMessage":
      return "Page posted a cross-context message";
    case "message.receive":
      return "Page received a cross-context message";
    case "serviceWorker.register":
      return "Page registered a service worker";
    case "serviceWorker.ready":
      return "Service worker became ready";
    case "serviceWorker.message":
      return "Service worker sent a page message";
    case "serviceWorker.controllerchange":
      return "Service worker controller changed";
    case "history.pushState":
    case "history.replaceState":
      return "History route change observed";
    case "location.assign":
    case "location.replace":
      return isNonHttpScheme(target)
        ? "Script attempted an app or custom-scheme navigation"
        : "Script attempted another browser navigation";
    case "window.open":
      return "Page attempted to open another destination";
    case "form.submit":
      return "Page submitted a form navigation";
    case "anchor.click":
      return "Page triggered a link click";
    case "hashchange":
    case "popstate":
      return "In-document history navigation observed";
    case "document.cookie.set":
    case "cookieStore.set":
      return "Page wrote a browser cookie";
    case "cookieStore.delete":
      return "Page deleted a browser cookie";
    default:
      return "Browser-side navigation logic observed";
  }
}

function buildBrowserResponseNote(statusCode, target) {
  if (isRedirectStatus(statusCode)) {
    return `The browser received a redirecting document response (${statusCode}) toward ${target}.`;
  }
  if (statusCode >= 200 && statusCode < 300) {
    return `The browser received a successful document response (${statusCode}), which may still continue navigating afterward.`;
  }
  return `The browser received a document response with status ${statusCode}.`;
}

function deriveBrowserSignals(events, finalUrl, inputUrl, lastMainDocument) {
  const signals = [];

  if (events.some((event) => event.mechanism === "Browser Iframe Navigation")) {
    signals.push("Browser-observed iframe navigation");
  }
  if (events.some((event) => event.mechanism === "Browser Message Bridge")) {
    signals.push("Browser-observed message bridge");
  }
  if (events.some((event) => event.mechanism === "Browser Service Worker")) {
    signals.push("Browser-observed service worker activity");
  }
  if (events.some((event) => event.mechanism === "History API Navigation")) {
    signals.push("Browser-observed client navigation");
  }
  if (
    events.some((event) =>
      ["Window Location Call", "Browser Window Open", "Browser Form Submission"].includes(
        event.mechanism
      )
    )
  ) {
    signals.push("Browser-observed scripted navigation");
  }
  if (
    events.some((event) =>
      ["Browser App Launch Attempt"].includes(event.mechanism) || isNonHttpScheme(event.target)
    )
  ) {
    signals.push("Browser-observed app launch attempt");
  }
  if (events.some((event) => Number(event.statusCode) === 201)) {
    signals.push("201 Created document response");
  }
  if (events.some((event) => event.mechanism === "Browser Cookie Write")) {
    signals.push("Browser-observed cookie write");
  }
  if (events.some((event) => event.mechanism === "Browser Cookie Delete")) {
    signals.push("Browser-observed cookie delete");
  }
  if (finalUrl && finalUrl !== inputUrl) {
    signals.push("Browser-observed destination change");
  }
  if (lastMainDocument?.statusCode >= 200 && lastMainDocument?.statusCode < 300) {
    signals.push("Browser-observed 2xx document");
  }

  return [...new Set(signals)];
}

function deriveBrowserArtifacts(events, finalUrl, committedUrl, cookies, capability) {
  const artifacts = [];
  if (finalUrl) {
    artifacts.push(`Latest observed browser destination: ${finalUrl}`);
  }
  if (committedUrl && committedUrl !== finalUrl) {
    artifacts.push(`Last committed browser URL: ${committedUrl}`);
  }
  if (cookies.length) {
    artifacts.push(`Browser cookie jar size: ${cookies.length}`);
  }
  const cookieWriteCount = events.filter((event) => event.mechanism === "Browser Cookie Write").length;
  if (cookieWriteCount) {
    artifacts.push(`Browser-observed cookie writes: ${cookieWriteCount}`);
  }
  const cookieDeleteCount = events.filter((event) => event.mechanism === "Browser Cookie Delete").length;
  if (cookieDeleteCount) {
    artifacts.push(`Browser-observed cookie deletions: ${cookieDeleteCount}`);
  }
  const messageCount = events.filter((event) => event.mechanism === "Browser Message Bridge").length;
  if (messageCount) {
    artifacts.push(`Browser-observed message bridge events: ${messageCount}`);
  }
  const serviceWorkerCount = events.filter((event) => event.mechanism === "Browser Service Worker").length;
  if (serviceWorkerCount) {
    artifacts.push(`Browser-observed service worker events: ${serviceWorkerCount}`);
  }
  if (events.length) {
    artifacts.push(`Browser events captured: ${events.length}`);
  }
  if (capability.executablePath) {
    artifacts.push(`Browser executable: ${capability.executablePath}`);
  }
  return artifacts;
}

function buildBrowserSummary(events, finalUrl, committedUrl, lastMainDocument, navigationError) {
  const postLoadEvents = events.filter((event) =>
    [
      "History API Navigation",
      "Window Location Call",
      "Browser Window Open",
      "Browser Form Submission",
      "Browser App Launch Attempt"
    ].includes(event.mechanism)
  );

  const parts = [
    `Browser observer captured ${events.length} browser observation${events.length === 1 ? "" : "s"}.`
  ];

  if (lastMainDocument?.statusCode) {
    parts.push(`Last browser document status: ${lastMainDocument.statusCode}.`);
  }
  if (postLoadEvents.length) {
    parts.push(
      `${postLoadEvents.length} browser-side navigation trigger${postLoadEvents.length === 1 ? "" : "s"} happened after the document loaded.`
    );
  }
  const cookieWriteCount = events.filter((event) => event.mechanism === "Browser Cookie Write").length;
  if (cookieWriteCount) {
    parts.push(
      `${cookieWriteCount} client-side cookie write${cookieWriteCount === 1 ? "" : "s"} happened after the document loaded.`
    );
  }
  const cookieDeleteCount = events.filter((event) => event.mechanism === "Browser Cookie Delete").length;
  if (cookieDeleteCount) {
    parts.push(
      `${cookieDeleteCount} client-side cookie deletion${cookieDeleteCount === 1 ? "" : "s"} happened after the document loaded.`
    );
  }
  const messageCount = events.filter((event) => event.mechanism === "Browser Message Bridge").length;
  if (messageCount) {
    parts.push(
      `${messageCount} postMessage or cross-context message event${messageCount === 1 ? "" : "s"} was observed.`
    );
  }
  const serviceWorkerCount = events.filter((event) => event.mechanism === "Browser Service Worker").length;
  if (serviceWorkerCount) {
    parts.push(
      `${serviceWorkerCount} service-worker activity signal${serviceWorkerCount === 1 ? "" : "s"} was observed.`
    );
  }
  if (finalUrl) {
    parts.push(`Latest observed browser destination: ${finalUrl}.`);
  }
  if (committedUrl && committedUrl !== finalUrl) {
    parts.push(`Last committed browser URL: ${committedUrl}.`);
  }
  if (navigationError) {
    parts.push(`Browser note: ${navigationError.message || String(navigationError)}.`);
  }

  return parts.join(" ");
}

function finalizeBrowserEvents(events) {
  const deduped = [];
  const seen = new Set();

  events.forEach((event) => {
    const signature = [
      event.mechanism,
      event.source,
      event.target,
      event.statusCode,
      event.notes
    ].join("::");

    if (seen.has(signature)) {
      return;
    }
    seen.add(signature);
    deduped.push(event);
  });

  return deduped.map((event, index) => ({
    ...event,
    step: index + 1
  }));
}

function deriveLatestObservedBrowserDestination(events, currentPageUrl, lastMainDocument) {
  const latestEvent = findLatestObservedBrowserEvent(events);
  if (latestEvent?.target) {
    const eventStatus = normalizeObservedStatusCode(latestEvent.statusCode);
    if (eventStatus !== null) {
      return {
        url: latestEvent.target,
        statusCode: eventStatus
      };
    }

    if (currentPageUrl && currentPageUrl === latestEvent.target) {
      return {
        url: latestEvent.target,
        statusCode: normalizeObservedStatusCode(lastMainDocument?.statusCode)
      };
    }

    return {
      url: latestEvent.target,
      statusCode: null
    };
  }

  return {
    url: currentPageUrl || "",
    statusCode: normalizeObservedStatusCode(lastMainDocument?.statusCode)
  };
}

function findLatestObservedBrowserEvent(events) {
  return [...(events || [])]
    .reverse()
    .find((event) => {
      const target = String(event?.target || "");
      return Boolean(target) && target !== "about:blank";
    }) || null;
}

function normalizeObservedStatusCode(statusCode) {
  const value = Number(statusCode);
  return Number.isFinite(value) ? value : null;
}

function createBrowserEvent({
  kind,
  title,
  source,
  target,
  statusCode,
  mechanism,
  notes,
  evidence = [],
  request,
  response,
  navigation,
  observedBy
}) {
  return {
    step: 0,
    kind,
    title,
    source,
    target,
    statusCode,
    mechanism,
    notes,
    durationMs: 0,
    evidence,
    request,
    response,
    navigation,
    observedBy
  };
}

function isBridgeOrServiceWorkerType(type) {
  return [
    "window.postMessage",
    "message.receive",
    "serviceWorker.register",
    "serviceWorker.ready",
    "serviceWorker.message",
    "serviceWorker.controllerchange"
  ].includes(type);
}

function buildInstrumentedEvidence(payload) {
  const evidence = [];
  if (payload?.targetOrigin) {
    evidence.push(`Target origin: ${payload.targetOrigin}`);
  }
  if (payload?.eventOrigin) {
    evidence.push(`Event origin: ${payload.eventOrigin}`);
  }
  if (payload?.scopeUrl) {
    evidence.push(`Scope: ${payload.scopeUrl}`);
  }
  if (payload?.messagePreview) {
    evidence.push(`Message preview: ${payload.messagePreview}`);
  }
  return evidence;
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

function buildNavigationSnapshot({ resolvedTarget = "" } = {}) {
  const details = describeUrl(resolvedTarget);
  return {
    metaRefreshTarget: null,
    scriptTarget: null,
    appLinkTargets: isNonHttpScheme(resolvedTarget) ? [resolvedTarget] : [],
    intentFallbackUrl: null,
    resolvedTarget: resolvedTarget || null,
    targetDetails: resolvedTarget ? details : null,
    targetQueryParams: details.queryParams || []
  };
}

function describeUrl(urlString) {
  try {
    const url = new URL(urlString);
    return {
      scheme: url.protocol.replace(":", ""),
      host: url.host || "native app",
      origin: url.origin === "null" ? "" : url.origin,
      pathname: url.pathname || "/",
      search: url.search || "",
      hash: url.hash || "",
      queryParams: [...url.searchParams.entries()].map(([key, value]) => ({ key, value }))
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

function resolveBrowserExecutable(puppeteer) {
  const candidates = [];

  if (puppeteer && typeof puppeteer.executablePath === "function") {
    try {
      const resolved = puppeteer.executablePath();
      if (resolved) {
        candidates.push(resolved);
      }
    } catch (_error) {
      // Fall through to common paths.
    }
  }

  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    candidates.push(process.env.PUPPETEER_EXECUTABLE_PATH);
  }

  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    );
  } else if (process.platform === "linux") {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser"
    );
  } else if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
    );
  }

  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || "";
}

function normalizeSetCookieHeaders(value) {
  if (!value) {
    return [];
  }
  return Array.isArray(value) ? value : String(value).split(/,(?=[^;,\s]+=)/);
}

function parseCookieMutation(cookieString, currentUrl) {
  if (!cookieString) {
    return null;
  }

  let url;
  try {
    url = new URL(currentUrl || "https://example.invalid/");
  } catch (_error) {
    url = new URL("https://example.invalid/");
  }

  const parts = String(cookieString)
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  const [nameValue, ...attributes] = parts;
  const separator = nameValue ? nameValue.indexOf("=") : -1;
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
    raw: String(cookieString)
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

function isCookieMutationType(type) {
  return ["document.cookie.set", "cookieStore.set", "cookieStore.delete"].includes(String(type || ""));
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

function isRedirectStatus(statusCode) {
  return [301, 302, 303, 307, 308].includes(Number(statusCode));
}

function isNonHttpScheme(target) {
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

function resolveTargetUrl(baseUrl, target) {
  if (!target) {
    return "";
  }
  if (String(target).toLowerCase().startsWith("intent:")) {
    return target;
  }
  if (isNonHttpScheme(target)) {
    return target;
  }

  try {
    return new URL(target, baseUrl).toString();
  } catch (_error) {
    return String(target);
  }
}

function safeUrlHost(value) {
  try {
    return new URL(value).host;
  } catch (_error) {
    return "Unknown host";
  }
}

function safePageUrl(page) {
  try {
    return page.url();
  } catch (_error) {
    return "";
  }
}

function safeFrameUrl(frame) {
  try {
    return frame ? frame.url() : "";
  } catch (_error) {
    return "";
  }
}

function trimContentType(contentType) {
  return String(contentType || "").split(";")[0].trim();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  DEFAULT_BROWSER_OPTIONS,
  getBrowserObserverCapability,
  observeUrlInBrowser
};

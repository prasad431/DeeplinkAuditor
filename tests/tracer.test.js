const test = require("node:test");
const assert = require("node:assert/strict");

const { traceUrl } = require("../tracer");
const { evaluateUrlSemantics } = require("../semantic-rules");

function withMockFetch(routeMap, runTest) {
  const originalFetch = global.fetch;
  const requests = [];

  global.fetch = async (input, options = {}) => {
    const url = String(input);
    requests.push({ url, options });

    const handler = routeMap[url];
    assert.ok(handler, `Unexpected fetch for ${url}`);

    const result = await handler({ url, options, requests });
    return new Response(result.body || "", {
      status: result.status || 200,
      statusText: result.statusText || "",
      headers: result.headers || {}
    });
  };

  return runTest(requests).finally(() => {
    global.fetch = originalFetch;
  });
}

test("traceUrl follows redirects, meta refresh, and JavaScript app handoffs", async () => {
  await withMockFetch(
    {
      "https://trace.test/start": async () => ({
        status: 302,
        headers: {
          location: "https://trace.test/middle?from=start",
          "set-cookie": "trace_session=alpha123; Path=/; HttpOnly"
        }
      }),
      "https://trace.test/middle?from=start": async ({ options }) => {
        assert.match(options.headers.cookie || "", /trace_session=alpha123/);
        return {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8"
          },
          body: '<meta http-equiv="refresh" content="0;url=/landing">'
        };
      },
      "https://trace.test/landing": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<script>window.location='demoapp://open/account'</script>"
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/start", {
        deviceProfile: "ios",
        traceMode: "fetch"
      });
      assert.equal(trace.finalHop.type, "app-target");
      assert.equal(trace.finalHop.url, "demoapp://open/account");
      assert.ok(trace.events.some((event) => event.mechanism === "HTTP Redirect"));
      assert.ok(trace.events.some((event) => event.mechanism === "Meta Refresh"));
      assert.ok(trace.events.some((event) => event.mechanism === "JavaScript Navigation"));
      assert.equal(trace.aggregate.totalSetCookies, 1);
      assert.equal(trace.sessionCookies[0].name, "trace_session");
      assert.equal(trace.events[0].response.setCookies[0].name, "trace_session");
      assert.ok(trace.events[1].request.cookiesSent.some((cookie) => cookie.name === "trace_session"));
      assert.equal(trace.inputDetails.queryParams.length, 0);
    }
  );
});

test("traceUrl follows Android intent fallbacks when present", async () => {
  await withMockFetch(
    {
      "https://trace.test/intent": async () => ({
        status: 302,
        headers: {
          location:
            "intent://scan/#Intent;scheme=zxing;package=com.example.app;S.browser_fallback_url=https%3A%2F%2Ftrace.test%2Fstore%3Fsource%3Dintent;end"
        }
      }),
      "https://trace.test/store?source=intent": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Store fallback</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/intent", {
        deviceProfile: "android",
        traceMode: "fetch"
      });
      assert.equal(trace.finalHop.type, "final-web");
      assert.equal(trace.finalHop.url, "https://trace.test/store?source=intent");
      assert.ok(trace.events.some((event) => event.mechanism === "Intent Fallback"));
      assert.ok(trace.detectedSignals.includes("Intent fallback"));
      assert.equal(trace.finalHop.details.queryParams[0].key, "source");
    }
  );
});

test("traceUrl treats generic app-route landing URLs as deep-link landers even on 200 responses", async () => {
  await withMockFetch(
    {
      "https://mobile-app.example.com/mobile/app/manage-income/index.html?utm_source=email": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Manage income landing page</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl(
        "https://mobile-app.example.com/mobile/app/manage-income/index.html?utm_source=email",
        { deviceProfile: "ios", traceMode: "fetch" }
      );
      assert.ok(trace.detectedSignals.includes("Potential app-route landing URL"));
      assert.ok(trace.detectedSignals.includes("Campaign or tracking parameters"));
      assert.equal(trace.verdict.label, "Deep-link landing route");
      assert.equal(trace.finalHop.statusCode, 200);
      assert.equal(trace.finalHop.type, "final-web");
    }
  );
});

test("traceUrl treats generic redirect endpoints as deep-link redirect patterns", async () => {
  await withMockFetch(
    {
      "https://links.example.com/deeplink/redirect?target=documents&screen=StatementsHome": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Redirect entry point</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl(
        "https://links.example.com/deeplink/redirect?target=documents&screen=StatementsHome",
        { deviceProfile: "ios", traceMode: "fetch" }
      );
      assert.ok(trace.detectedSignals.includes("Potential deep-link redirect endpoint"));
      assert.ok(trace.detectedSignals.includes("Deep-link parameter bundle"));
      assert.equal(trace.verdict.label, "Deep-link landing route");
    }
  );
});

test("hybrid traces preserve 201 responses and attach browser-observed continuation", async () => {
  await withMockFetch(
    {
      "https://trace.test/created": async () => ({
        status: 201,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Created</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/created", {
        deviceProfile: "ios",
        traceMode: "hybrid",
        browserObserver: async () => ({
          available: true,
          used: true,
          engine: "MockBrowser",
          startedAt: "2026-03-31T12:00:00.000Z",
          completedAt: "2026-03-31T12:00:02.000Z",
          requestedUrl: "https://trace.test/created",
          finalUrl: "https://trace.test/app-bridge",
          finalDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/app-bridge",
            search: "",
            hash: "",
            queryParams: []
          },
          finalStatusCode: 201,
          postLoadNavigationDetected: true,
          signals: ["Browser-observed client navigation", "201 Created document response"],
          artifacts: ["Browser final URL: https://trace.test/app-bridge"],
          sessionCookies: [],
          navigationError: "",
          summary: "Browser observer captured a post-load navigation after a 201 response.",
          events: [
            {
              step: 1,
              kind: "redirect",
              title: "History route change observed",
              source: "https://trace.test/created",
              target: "https://trace.test/app-bridge",
              statusCode: "",
              mechanism: "History API Navigation",
              notes: "The page updated its route after the 201 document response.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: "",
                statusText: "",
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
              },
              navigation: {
                metaRefreshTarget: null,
                scriptTarget: null,
                appLinkTargets: [],
                intentFallbackUrl: null,
                resolvedTarget: "https://trace.test/app-bridge",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/app-bridge",
                  search: "",
                  hash: "",
                  queryParams: []
                },
                targetQueryParams: []
              },
              observedBy: "browser"
            }
          ]
        })
      });

      assert.equal(trace.execution.usedMode, "hybrid");
      assert.equal(trace.finalHop.statusCode, 201);
      assert.equal(trace.latestObservedDestination.url, "https://trace.test/app-bridge");
      assert.ok(trace.browserObservation.used);
      assert.ok(trace.detectedSignals.includes("201 Created document response"));
      assert.ok(trace.detectedSignals.includes("Browser-observed client navigation"));
      assert.ok(Array.isArray(trace.journeyEvents));
      assert.ok(trace.journeyEvents.length > trace.events.length);
      assert.ok(
        trace.journeyEvents.some((event) => event.mechanism === "History API Navigation")
      );
      assert.equal(trace.verdict.label, "Client-side redirect logic");
    }
  );
});

test("hybrid traces capture browser-side document.cookie writes as cookie updates", async () => {
  await withMockFetch(
    {
      "https://trace.test/manage-income?WT.mc_id=123456": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Entry</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/manage-income?WT.mc_id=123456", {
        deviceProfile: "ios",
        traceMode: "hybrid",
        browserObserver: async () => ({
          available: true,
          used: true,
          engine: "MockBrowser",
          startedAt: "2026-03-31T12:00:00.000Z",
          completedAt: "2026-03-31T12:00:02.000Z",
          requestedUrl: "https://trace.test/manage-income?WT.mc_id=123456",
          finalUrl: "https://trace.test/manage-income?WT.mc_id=123456",
          finalDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/manage-income",
            search: "?WT.mc_id=123456",
            hash: "",
            queryParams: [{ key: "WT.mc_id", value: "123456" }]
          },
          finalStatusCode: 200,
          committedUrl: "https://trace.test/manage-income?WT.mc_id=123456",
          committedDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/manage-income",
            search: "?WT.mc_id=123456",
            hash: "",
            queryParams: [{ key: "WT.mc_id", value: "123456" }]
          },
          postLoadNavigationDetected: false,
          signals: ["Browser-observed cookie write"],
          artifacts: ["Browser-observed cookie writes: 1"],
          sessionCookies: [
            {
              name: "deeplinkcampaign",
              value: "123456",
              domain: ".trace.test",
              path: "/",
              secure: true,
              httpOnly: false,
              sameSite: "Lax",
              expiresAt: "2026-04-01T12:00:00.000Z"
            }
          ],
          navigationError: "",
          summary: "Browser observer captured a client-side cookie write after the document loaded.",
          events: [
            {
              step: 1,
              kind: "cookie",
              title: "Page wrote a browser cookie",
              source: "https://trace.test/manage-income?WT.mc_id=123456",
              target: "https://trace.test/manage-income?WT.mc_id=123456",
              statusCode: "",
              mechanism: "Browser Cookie Write",
              notes: "The page invoked document.cookie after the document loaded.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: "",
                statusText: "browser-cookie-write",
                headers: {},
                headerCount: 0,
                contentType: "",
                contentLength: null,
                locationHeader: "",
                resolvedLocation: "",
                setCookieHeaders: [
                  "deeplinkcampaign=123456; Path=/; domain=.trace.test; Secure; SameSite=Lax; Max-Age=86400"
                ],
                setCookies: [
                  {
                    name: "deeplinkcampaign",
                    value: "123456",
                    domain: "trace.test",
                    path: "/",
                    secure: true,
                    httpOnly: false,
                    sameSite: "Lax",
                    expiresAt: "2026-04-01T12:00:00.000Z",
                    raw: "deeplinkcampaign=123456; Path=/; domain=.trace.test; Secure; SameSite=Lax; Max-Age=86400"
                  }
                ],
                bodyPreview: "",
                bodyBytesSampled: 0,
                bodyPreviewTruncated: false
              },
              navigation: {
                metaRefreshTarget: null,
                scriptTarget: null,
                appLinkTargets: [],
                intentFallbackUrl: null,
                resolvedTarget: "https://trace.test/manage-income?WT.mc_id=123456",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/manage-income",
                  search: "?WT.mc_id=123456",
                  hash: "",
                  queryParams: [{ key: "WT.mc_id", value: "123456" }]
                },
                targetQueryParams: [{ key: "WT.mc_id", value: "123456" }]
              },
              observedBy: "browser"
            }
          ]
        })
      });

      assert.ok(trace.browserObservation.used);
      assert.ok(trace.detectedSignals.includes("Browser-observed cookie write"));
      assert.ok(trace.journeyEvents.some((event) => event.mechanism === "Browser Cookie Write"));
      assert.equal(trace.aggregate.totalSetCookies, 1);
      assert.equal(trace.aggregate.finalCookieJarSize, 1);
      assert.equal(
        trace.journeyEvents.find((event) => event.mechanism === "Browser Cookie Write")?.response
          ?.setCookies?.[0]?.name,
        "deeplinkcampaign"
      );
    }
  );
});

test("hybrid traces prefer the last browser-observed document over a stale browser finalUrl", async () => {
  await withMockFetch(
    {
      "https://trace.test/mobile-entry": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Entry</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/mobile-entry", {
        deviceProfile: "ios",
        traceMode: "hybrid",
        browserObserver: async () => ({
          available: true,
          used: true,
          engine: "MockBrowser",
          startedAt: "2026-03-31T12:00:00.000Z",
          completedAt: "2026-03-31T12:00:02.000Z",
          requestedUrl: "https://trace.test/mobile-entry",
          finalUrl: "https://trace.test/secure-auth",
          finalDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/secure-auth",
            search: "",
            hash: "",
            queryParams: []
          },
          finalStatusCode: 200,
          postLoadNavigationDetected: true,
          signals: ["Browser-observed destination change", "Browser-observed 2xx document"],
          artifacts: ["Latest observed browser destination: https://trace.test/secure-auth"],
          sessionCookies: [],
          navigationError: "",
          summary: "Browser observer captured post-load continuation.",
          events: [
            {
              step: 1,
              kind: "request",
              title: "Browser navigation requested",
              source: "https://trace.test/mobile-entry",
              target: "https://trace.test/secure-auth",
              statusCode: "",
              mechanism: "Browser Navigation Request",
              notes: "The browser started a top-level document navigation request.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: "",
                statusText: "",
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
              },
              navigation: {
                metaRefreshTarget: null,
                scriptTarget: null,
                appLinkTargets: [],
                intentFallbackUrl: null,
                resolvedTarget: "https://trace.test/secure-auth",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/secure-auth",
                  search: "",
                  hash: "",
                  queryParams: []
                },
                targetQueryParams: []
              },
              observedBy: "browser"
            },
            {
              step: 2,
              kind: "final",
              title: "Browser document response observed",
              source: "https://trace.test/secure-auth",
              target: "https://trace.test/secure-auth",
              statusCode: 200,
              mechanism: "Browser Navigation Response",
              notes: "The browser received a successful document response (200), which may still continue navigating afterward.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: 200,
                statusText: "OK",
                headers: {},
                headerCount: 0,
                contentType: "text/html",
                contentLength: null,
                locationHeader: "",
                resolvedLocation: "",
                setCookieHeaders: [],
                setCookies: [],
                bodyPreview: "",
                bodyBytesSampled: 0,
                bodyPreviewTruncated: false
              },
              navigation: {
                metaRefreshTarget: null,
                scriptTarget: null,
                appLinkTargets: [],
                intentFallbackUrl: null,
                resolvedTarget: "https://trace.test/secure-auth",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/secure-auth",
                  search: "",
                  hash: "",
                  queryParams: []
                },
                targetQueryParams: []
              },
              observedBy: "browser"
            },
            {
              step: 3,
              kind: "request",
              title: "Browser navigation requested",
              source: "https://trace.test/secure-auth",
              target: "https://trace.test/real-last-document",
              statusCode: "",
              mechanism: "Browser Navigation Request",
              notes: "The browser started a top-level document navigation request.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: "",
                statusText: "",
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
              },
              navigation: {
                metaRefreshTarget: null,
                scriptTarget: null,
                appLinkTargets: [],
                intentFallbackUrl: null,
                resolvedTarget: "https://trace.test/real-last-document",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/real-last-document",
                  search: "",
                  hash: "",
                  queryParams: []
                },
                targetQueryParams: []
              },
              observedBy: "browser"
            },
            {
              step: 4,
              kind: "final",
              title: "Browser document response observed",
              source: "https://trace.test/real-last-document",
              target: "https://trace.test/real-last-document",
              statusCode: 200,
              mechanism: "Browser Navigation Response",
              notes: "The browser received a successful document response (200), which may still continue navigating afterward.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: 200,
                statusText: "OK",
                headers: {},
                headerCount: 0,
                contentType: "text/html",
                contentLength: null,
                locationHeader: "",
                resolvedLocation: "",
                setCookieHeaders: [],
                setCookies: [],
                bodyPreview: "",
                bodyBytesSampled: 0,
                bodyPreviewTruncated: false
              },
              navigation: {
                metaRefreshTarget: null,
                scriptTarget: null,
                appLinkTargets: [],
                intentFallbackUrl: null,
                resolvedTarget: "https://trace.test/real-last-document",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/real-last-document",
                  search: "",
                  hash: "",
                  queryParams: []
                },
                targetQueryParams: []
              },
              observedBy: "browser"
            }
          ]
        })
      });

      assert.equal(trace.latestObservedDestination.url, "https://trace.test/real-last-document");
      assert.equal(trace.latestObservedDestination.statusCode, 200);
      assert.match(trace.technicalSummary, /real-last-document/);
    }
  );
});

test("traceUrl classifies store destinations as first-class outcomes", async () => {
  await withMockFetch(
    {
      "https://links.example.com/install": async () => ({
        status: 302,
        headers: {
          location: "https://play.google.com/store/apps/details?id=com.example.app"
        }
      }),
      "https://play.google.com/store/apps/details?id=com.example.app": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Play Store listing</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://links.example.com/install", {
        deviceProfile: "android",
        traceMode: "fetch"
      });

      assert.equal(trace.finalHop.url, "https://play.google.com/store/apps/details?id=com.example.app");
      assert.equal(trace.finalHop.type, "play-store-target");
      assert.equal(trace.userOutcome, "The user was likely sent to the app store instead of landing in the app itself.");
      assert.equal(trace.verdict.label, "Store destination detected");
    }
  );
});

test("traceUrl follows 307 and 308 redirects as hop-producing endpoints", async () => {
  await withMockFetch(
    {
      "https://links.example.com/temp": async () => ({
        status: 307,
        headers: {
          location: "https://links.example.com/permanent?from=307"
        }
      }),
      "https://links.example.com/permanent?from=307": async () => ({
        status: 308,
        headers: {
          location: "https://app.example.com/final?source=308"
        }
      }),
      "https://app.example.com/final?source=308": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Final destination</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://links.example.com/temp", {
        deviceProfile: "ios",
        traceMode: "fetch"
      });

      assert.equal(trace.finalHop.url, "https://app.example.com/final?source=308");
      assert.ok(trace.events.some((event) => event.statusCode === 307));
      assert.ok(trace.events.some((event) => event.statusCode === 308));
      assert.equal(
        trace.events.filter((event) => event.mechanism === "HTTP Redirect").length,
        2
      );
    }
  );
});

test("semantic rules detect nested destination parameters and opaque wrapped payloads generically", async () => {
  const nestedDestination = evaluateUrlSemantics(
    "https://router.example.com/open?next=mybank%3A%2F%2Faccount%2Fsummary&ref=campaign",
    {
      scheme: "https",
      host: "router.example.com",
      origin: "https://router.example.com",
      pathname: "/open",
      search: "?next=mybank%3A%2F%2Faccount%2Fsummary&ref=campaign",
      hash: "",
      queryParams: [
        { key: "next", value: "mybank%3A%2F%2Faccount%2Fsummary" },
        { key: "ref", value: "campaign" }
      ]
    }
  );

  assert.ok(nestedDestination.signals.includes("Nested destination parameter"));
  assert.ok(nestedDestination.signals.includes("Potential deep-link redirect endpoint"));

  const opaquePayload = evaluateUrlSemantics(
    "https://mailer.example.com/click?qs=eyJkZWVwTGluayI6Im15YXBwOi8vb3BlbiJ9&cid=abc123",
    {
      scheme: "https",
      host: "mailer.example.com",
      origin: "https://mailer.example.com",
      pathname: "/click",
      search: "?qs=eyJkZWVwTGluayI6Im15YXBwOi8vb3BlbiJ9&cid=abc123",
      hash: "",
      queryParams: [
        { key: "qs", value: "eyJkZWVwTGluayI6Im15YXBwOi8vb3BlbiJ9" },
        { key: "cid", value: "abc123" }
      ]
    }
  );

  assert.ok(opaquePayload.signals.includes("Wrapped or opaque destination payload"));
  assert.ok(opaquePayload.signals.includes("Campaign or tracking parameters"));
});

test("semantic rules detect commercial deep-link providers and store destinations", async () => {
  const provider = evaluateUrlSemantics(
    "https://brand.onelink.me/AbCd/install?pid=email&c=spring",
    {
      scheme: "https",
      host: "brand.onelink.me",
      origin: "https://brand.onelink.me",
      pathname: "/AbCd/install",
      search: "?pid=email&c=spring",
      hash: "",
      queryParams: [
        { key: "pid", value: "email" },
        { key: "c", value: "spring" }
      ]
    }
  );

  assert.ok(provider.signals.includes("Commercial deep-link provider"));
  assert.ok(provider.artifacts.some((artifact) => artifact.includes("AppsFlyer OneLink")));

  const firebaseProvider = evaluateUrlSemantics(
    "https://banking.page.link/open?link=https%3A%2F%2Fexample.com%2Flaunch",
    {
      scheme: "https",
      host: "banking.page.link",
      origin: "https://banking.page.link",
      pathname: "/open",
      search: "?link=https%3A%2F%2Fexample.com%2Flaunch",
      hash: "",
      queryParams: [{ key: "link", value: "https%3A%2F%2Fexample.com%2Flaunch" }]
    }
  );

  assert.ok(firebaseProvider.signals.includes("Commercial deep-link provider"));
  assert.ok(firebaseProvider.artifacts.some((artifact) => artifact.includes("Firebase Dynamic Links")));

  const adjustProvider = evaluateUrlSemantics(
    "https://app.adjust.com/abc123?campaign=spring&deep_link=myapp%3A%2F%2Fopen",
    {
      scheme: "https",
      host: "app.adjust.com",
      origin: "https://app.adjust.com",
      pathname: "/abc123",
      search: "?campaign=spring&deep_link=myapp%3A%2F%2Fopen",
      hash: "",
      queryParams: [
        { key: "campaign", value: "spring" },
        { key: "deep_link", value: "myapp%3A%2F%2Fopen" }
      ]
    }
  );

  assert.ok(adjustProvider.signals.includes("Commercial deep-link provider"));
  assert.ok(adjustProvider.artifacts.some((artifact) => artifact.includes("Adjust")));

  const store = evaluateUrlSemantics(
    "https://apps.apple.com/us/app/example-app/id123456789",
    {
      scheme: "https",
      host: "apps.apple.com",
      origin: "https://apps.apple.com",
      pathname: "/us/app/example-app/id123456789",
      search: "",
      hash: "",
      queryParams: []
    }
  );

  assert.ok(store.signals.includes("App Store destination"));
});

test("semantic rules accept caller-provided custom rules for new redirect conventions", async () => {
  const custom = evaluateUrlSemantics(
    "https://partner.example.com/bridge?flow=launch&payload=abc1234567890abc1234567890",
    {
      scheme: "https",
      host: "partner.example.com",
      origin: "https://partner.example.com",
      pathname: "/bridge",
      search: "?flow=launch&payload=abc1234567890abc1234567890",
      hash: "",
      queryParams: [
        { key: "flow", value: "launch" },
        { key: "payload", value: "abc1234567890abc1234567890" }
      ]
    },
    {
      customRules: [
        {
          id: "partner-launch-bridge",
          match: {
            hostIncludesAny: ["partner.example.com"],
            pathIncludesAny: ["/bridge"],
            queryKeysAny: ["payload"]
          },
          signals: ["Custom partner launch bridge"],
          artifacts: ["Matched {ruleId} on {host}{path}"]
        }
      ]
    }
  );

  assert.ok(custom.signals.includes("Custom partner launch bridge"));
  assert.ok(custom.artifacts.some((artifact) => artifact.includes("partner-launch-bridge")));
});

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

test("traceUrl supports POST-started journeys and preserves method semantics across 307 then 303", async () => {
  await withMockFetch(
    {
      "https://trace.test/post-start": async ({ options }) => {
        assert.equal(options.method, "POST");
        assert.equal(options.body, "entry=alpha&step=one");
        return {
          status: 307,
          headers: {
            location: "https://trace.test/post-mid?from=307",
            "set-cookie": "flow_session=posted123; Path=/; SameSite=Lax"
          }
        };
      },
      "https://trace.test/post-mid?from=307": async ({ options }) => {
        assert.equal(options.method, "POST");
        assert.equal(options.body, "entry=alpha&step=one");
        assert.match(options.headers.cookie || "", /flow_session=posted123/);
        return {
          status: 303,
          headers: {
            location: "https://trace.test/post-final?source=303"
          }
        };
      },
      "https://trace.test/post-final?source=303": async ({ options }) => {
        assert.equal(options.method, "GET");
        assert.equal(options.body, undefined);
        assert.match(options.headers.cookie || "", /flow_session=posted123/);
        return {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8"
          },
          body: "<html><body>POST complete</body></html>"
        };
      }
    },
    async () => {
      const trace = await traceUrl(
        "POST https://trace.test/post-start || entry=alpha&step=one",
        {
          deviceProfile: "ios",
          traceMode: "fetch"
        }
      );

      assert.equal(trace.inputRequest.method, "POST");
      assert.equal(trace.inputRequest.payloadPreview, "entry=alpha&step=one");
      assert.equal(trace.finalHop.url, "https://trace.test/post-final?source=303");
      assert.ok(trace.events.some((event) => event.statusCode === 307));
      assert.ok(trace.events.some((event) => event.statusCode === 303));
      assert.equal(trace.sessionCookies[0].name, "flow_session");
    }
  );
});

test("traceUrl follows HTTP Refresh response headers as browser continuation clues", async () => {
  await withMockFetch(
    {
      "https://trace.test/refresh-start": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          refresh: "0;url=/refresh-final?from=header"
        },
        body: "<html><body>Refresh header start</body></html>"
      }),
      "https://trace.test/refresh-final?from=header": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Refresh final</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/refresh-start", {
        deviceProfile: "ios",
        traceMode: "fetch"
      });

      assert.equal(trace.finalHop.url, "https://trace.test/refresh-final?from=header");
      assert.ok(trace.detectedSignals.includes("HTTP refresh header"));
      assert.ok(trace.events.some((event) => event.mechanism === "HTTP Refresh Header"));
    }
  );
});

test("hybrid traces record iframe evidence without counting iframe routes as hops", async () => {
  await withMockFetch(
    {
      "https://trace.test/iframe-start": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: '<html><body><iframe src="/iframe-bridge?next=%2Fiframe-final%3Ffrom%3Diframe"></iframe></body></html>'
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/iframe-start", {
        deviceProfile: "ios",
        traceMode: "hybrid",
        browserObserver: async () => ({
          available: true,
          used: true,
          engine: "MockBrowser",
          startedAt: "2026-04-01T10:00:00.000Z",
          completedAt: "2026-04-01T10:00:02.000Z",
          requestedUrl: "https://trace.test/iframe-start",
          finalUrl: "https://trace.test/iframe-final?from=iframe",
          finalDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/iframe-final",
            search: "?from=iframe",
            hash: "",
            queryParams: [{ key: "from", value: "iframe" }]
          },
          finalStatusCode: 200,
          committedUrl: "https://trace.test/iframe-final?from=iframe",
          committedDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/iframe-final",
            search: "?from=iframe",
            hash: "",
            queryParams: [{ key: "from", value: "iframe" }]
          },
          postLoadNavigationDetected: true,
          signals: ["Browser-observed iframe navigation", "Browser-observed scripted navigation"],
          artifacts: ["Browser iframe route: https://trace.test/iframe-bridge?next=%2Fiframe-final%3Ffrom%3Diframe"],
          sessionCookies: [],
          navigationError: "",
          summary: "Browser observer captured an iframe route and a top-window redirect.",
          events: [
            {
              step: 1,
              kind: "redirect",
              title: "Iframe navigated or loaded",
              source: "https://trace.test/iframe-start",
              target: "https://trace.test/iframe-bridge?next=%2Fiframe-final%3Ffrom%3Diframe",
              statusCode: "",
              mechanism: "Browser Iframe Navigation",
              notes: "A non-top-level frame navigated.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: "",
                statusText: "browser-iframe-navigation",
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
                resolvedTarget: "https://trace.test/iframe-bridge?next=%2Fiframe-final%3Ffrom%3Diframe",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/iframe-bridge",
                  search: "?next=%2Fiframe-final%3Ffrom%3Diframe",
                  hash: "",
                  queryParams: [{ key: "next", value: "/iframe-final?from=iframe" }]
                },
                targetQueryParams: [{ key: "next", value: "/iframe-final?from=iframe" }]
              },
              observedBy: "browser"
            },
            {
              step: 2,
              kind: "redirect",
              title: "Script attempted another browser navigation",
              source: "https://trace.test/iframe-bridge?next=%2Fiframe-final%3Ffrom%3Diframe",
              target: "https://trace.test/iframe-final?from=iframe",
              statusCode: "",
              mechanism: "Window Location Call",
              notes: "The page invoked window.location.replace after the document loaded.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: "",
                statusText: "browser-script",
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
                resolvedTarget: "https://trace.test/iframe-final?from=iframe",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/iframe-final",
                  search: "?from=iframe",
                  hash: "",
                  queryParams: [{ key: "from", value: "iframe" }]
                },
                targetQueryParams: [{ key: "from", value: "iframe" }]
              },
              observedBy: "browser"
            },
            {
              step: 3,
              kind: "final",
              title: "Browser document response observed",
              source: "https://trace.test/iframe-final?from=iframe",
              target: "https://trace.test/iframe-final?from=iframe",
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
                resolvedTarget: "https://trace.test/iframe-final?from=iframe",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/iframe-final",
                  search: "?from=iframe",
                  hash: "",
                  queryParams: [{ key: "from", value: "iframe" }]
                },
                targetQueryParams: [{ key: "from", value: "iframe" }]
              },
              observedBy: "browser"
            }
          ]
        })
      });

      assert.ok(trace.detectedSignals.includes("Iframe bridge or embedded route"));
      assert.ok(trace.detectedSignals.includes("Browser-observed iframe navigation"));
      assert.equal(trace.latestObservedDestination.url, "https://trace.test/iframe-final?from=iframe");
      assert.ok(!trace.journeyEvents.some((event) => event.mechanism === "Browser Iframe Navigation"));
    }
  );
});

test("traceUrl records universal-link verification files when enabled", async () => {
  await withMockFetch(
    {
      "https://trace.test/verify-entry": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Verification entry</body></html>"
      }),
      "https://trace.test/.well-known/apple-app-site-association": async () => ({
        status: 200,
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          applinks: {
            apps: [],
            details: [{ appID: "ABCDE12345.com.example.app", paths: ["/verify-entry"] }]
          }
        })
      }),
      "https://trace.test/.well-known/assetlinks.json": async () => ({
        status: 200,
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify([
          {
            relation: ["delegate_permission/common.handle_all_urls"],
            target: { namespace: "android_app", package_name: "com.example.app" }
          }
        ])
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/verify-entry", {
        deviceProfile: "ios",
        traceMode: "fetch",
        enableVerificationChecks: true
      });

      assert.equal(trace.linkVerification.length, 2);
      assert.ok(
        trace.linkVerification.some((check) => check.signal === "Apple universal link file detected")
      );
      assert.ok(
        trace.linkVerification.some((check) => check.signal === "Android app link file detected")
      );
      assert.ok(trace.detectedSignals.includes("Apple universal link file detected"));
      assert.ok(trace.detectedSignals.includes("Android app link file detected"));
    }
  );
});

test("traceUrl can match verification files against expected app identifiers", async () => {
  await withMockFetch(
    {
      "https://trace.test/verify-match": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Verification entry</body></html>"
      }),
      "https://trace.test/.well-known/apple-app-site-association": async () => ({
        status: 200,
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          applinks: {
            apps: [],
            details: [{ appID: "ABCDE12345.com.example.iosapp", paths: ["/verify-match"] }]
          }
        })
      }),
      "https://trace.test/.well-known/assetlinks.json": async () => ({
        status: 200,
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify([
          {
            relation: ["delegate_permission/common.handle_all_urls"],
            target: { namespace: "android_app", package_name: "com.example.androidapp" }
          }
        ])
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/verify-match", {
        deviceProfile: "ios",
        traceMode: "fetch",
        enableVerificationChecks: true,
        verificationExpectations: {
          appleAppIds: ["ABCDE12345.com.example.iosapp"],
          androidPackages: ["com.example.androidapp"]
        }
      });

      assert.ok(
        trace.linkVerification.some(
          (check) =>
            check.kind === "apple" &&
            check.matchState === "matched" &&
            check.matchedIdentifiers.includes("ABCDE12345.com.example.iosapp")
        )
      );
      assert.ok(
        trace.linkVerification.some(
          (check) =>
            check.kind === "android" &&
            check.matchState === "matched" &&
            check.matchedIdentifiers.includes("com.example.androidapp")
        )
      );
    }
  );
});

test("traceUrl detects service-worker and postMessage bridge clues from a 200 page", async () => {
  await withMockFetch(
    {
      "https://trace.test/bridge-clues": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: `
          <html>
            <body>
              <script>
                navigator.serviceWorker.register('/sw.js');
                window.addEventListener('message', () => {});
                window.postMessage({ type: 'launch' }, '*');
              </script>
            </body>
          </html>
        `
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/bridge-clues", {
        deviceProfile: "ios",
        traceMode: "fetch"
      });

      assert.ok(trace.detectedSignals.includes("Service worker registration clue"));
      assert.ok(trace.detectedSignals.includes("Cross-context message bridge clue"));
      assert.ok(trace.artifacts.some((artifact) => artifact.includes("Service worker script: https://trace.test/sw.js")));
      assert.ok(
        trace.events[0].navigation.serviceWorkerScripts.includes("https://trace.test/sw.js")
      );
      assert.equal(trace.events[0].navigation.messageBridgeDetected, true);
    }
  );
});

test("hybrid traces keep message-bridge and service-worker clues out of hop events", async () => {
  await withMockFetch(
    {
      "https://trace.test/bridge-start": async () => ({
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8"
        },
        body: "<html><body>Bridge start</body></html>"
      })
    },
    async () => {
      const trace = await traceUrl("https://trace.test/bridge-start", {
        deviceProfile: "ios",
        traceMode: "hybrid",
        browserObserver: async () => ({
          available: true,
          used: true,
          engine: "MockBrowser",
          startedAt: "2026-04-02T09:00:00.000Z",
          completedAt: "2026-04-02T09:00:02.000Z",
          requestedUrl: "https://trace.test/bridge-start",
          finalUrl: "https://trace.test/bridge-final?from=message",
          finalDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/bridge-final",
            search: "?from=message",
            hash: "",
            queryParams: [{ key: "from", value: "message" }]
          },
          finalStatusCode: 200,
          committedUrl: "https://trace.test/bridge-final?from=message",
          committedDetails: {
            scheme: "https",
            host: "trace.test",
            origin: "https://trace.test",
            pathname: "/bridge-final",
            search: "?from=message",
            hash: "",
            queryParams: [{ key: "from", value: "message" }]
          },
          postLoadNavigationDetected: true,
          signals: ["Browser-observed message bridge", "Browser-observed service worker activity"],
          artifacts: ["Browser-observed message bridge events: 1", "Browser-observed service worker events: 1"],
          sessionCookies: [],
          navigationError: "",
          summary: "Browser observer captured bridge evidence and then a real navigation.",
          events: [
            {
              step: 1,
              kind: "signal",
              title: "Page posted a cross-context message",
              source: "https://trace.test/bridge-start",
              target: "https://trace.test/bridge-start",
              statusCode: "",
              mechanism: "Browser Message Bridge",
              notes: "The browser observed window.postMessage after the document loaded.",
              durationMs: 0,
              evidence: ["Message preview: {\"type\":\"launch\"}"],
              request: null,
              response: {
                statusCode: "",
                statusText: "browser-script",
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
                resolvedTarget: "https://trace.test/bridge-start",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/bridge-start",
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
              kind: "signal",
              title: "Page registered a service worker",
              source: "https://trace.test/bridge-start",
              target: "https://trace.test/sw.js",
              statusCode: "",
              mechanism: "Browser Service Worker",
              notes: "The browser observed serviceWorker.register after the document loaded.",
              durationMs: 0,
              evidence: ["Scope: https://trace.test/"],
              request: null,
              response: {
                statusCode: "",
                statusText: "browser-script",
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
                resolvedTarget: "https://trace.test/sw.js",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/sw.js",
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
              kind: "redirect",
              title: "Script attempted another browser navigation",
              source: "https://trace.test/bridge-start",
              target: "https://trace.test/bridge-final?from=message",
              statusCode: "",
              mechanism: "Window Location Call",
              notes: "The page invoked window.location.assign after the document loaded.",
              durationMs: 0,
              evidence: [],
              request: null,
              response: {
                statusCode: "",
                statusText: "browser-script",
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
                resolvedTarget: "https://trace.test/bridge-final?from=message",
                targetDetails: {
                  scheme: "https",
                  host: "trace.test",
                  origin: "https://trace.test",
                  pathname: "/bridge-final",
                  search: "?from=message",
                  hash: "",
                  queryParams: [{ key: "from", value: "message" }]
                },
                targetQueryParams: [{ key: "from", value: "message" }]
              },
              observedBy: "browser"
            }
          ]
        })
      });

      assert.ok(trace.detectedSignals.includes("Browser-observed message bridge"));
      assert.ok(trace.detectedSignals.includes("Browser-observed service worker activity"));
      assert.ok(!trace.journeyEvents.some((event) => event.mechanism === "Browser Message Bridge"));
      assert.ok(!trace.journeyEvents.some((event) => event.mechanism === "Browser Service Worker"));
      assert.ok(trace.journeyEvents.some((event) => event.mechanism === "Window Location Call"));
    }
  );
});

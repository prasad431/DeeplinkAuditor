const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildFlowSvg,
  buildReportHtml,
  buildTraceExportModel,
  normalizeExportFormat
} = require("../exporter");

function createSampleTrace() {
  return {
    id: "trace-sample-1",
    label: "links.example.com/open",
    platform: "iOS Safari",
    inputUrl: "https://links.example.com/open?campaign=spring",
    inputDetails: {
      queryParams: [{ key: "campaign", value: "spring" }]
    },
    startedAt: "2026-03-31T17:00:00.000Z",
    completedAt: "2026-03-31T17:00:05.000Z",
    audienceSummary:
      "The first successful page was not the real end of the journey. The browser kept going after load.",
    verdict: {
      label: "Client-side redirect logic",
      tone: "warn"
    },
    finalHop: {
      url: "https://mobile.example.com/landing?source=email",
      details: {
        queryParams: [{ key: "source", value: "email" }]
      }
    },
    latestObservedDestination: {
      url: "https://secure.example.com/app?screen=card",
      details: {
        queryParams: [{ key: "screen", value: "card" }]
      }
    },
    browserObservation: {
      committedUrl: "https://secure.example.com/app?screen=card"
    },
    execution: {
      usedMode: "hybrid"
    },
    journeyEvents: [
      {
        step: 1,
        statusCode: 302,
        mechanism: "HTTP Redirect",
        source: "https://links.example.com/open?campaign=spring",
        target: "https://mobile.example.com/landing?source=email",
        notes: "Tracking redirect.",
        request: {
          url: "https://links.example.com/open?campaign=spring",
          queryParams: [{ key: "campaign", value: "spring" }]
        },
        response: {
          setCookies: [
            {
              name: "trace_session",
              value: "alpha123",
              domain: ".example.com",
              path: "/"
            }
          ]
        },
        navigation: {
          resolvedTarget: "https://mobile.example.com/landing?source=email",
          targetQueryParams: [{ key: "source", value: "email" }]
        }
      },
      {
        step: 2,
        statusCode: 200,
        mechanism: "Browser Frame Navigation",
        source: "https://mobile.example.com/landing?source=email",
        target: "https://secure.example.com/app?screen=card",
        notes: "Browser-side continuation.",
        request: {
          url: "https://mobile.example.com/landing?source=email",
          queryParams: [{ key: "source", value: "email" }]
        },
        response: {
          setCookies: []
        },
        navigation: {
          resolvedTarget: "https://secure.example.com/app?screen=card",
          targetQueryParams: [{ key: "screen", value: "card" }]
        }
      }
    ]
  };
}

test("buildTraceExportModel focuses on redirects, query parameters, and cookie updates", () => {
  const model = buildTraceExportModel(createSampleTrace());

  assert.equal(model.totals.redirects, 2);
  assert.equal(model.totals.cookieUpdates, 1);
  assert.ok(model.queryGroups.some((group) => group.label === "Starting URL"));
  assert.ok(model.queryGroups.some((group) => group.label === "Latest observed destination"));
  assert.equal(model.cookieUpdates[0].name, "trace_session");
  assert.equal(model.flow.nodes[0].url, "https://links.example.com/open?campaign=spring");
  assert.equal(
    model.flow.nodes[model.flow.nodes.length - 1].url,
    "https://secure.example.com/app?screen=card"
  );
});

test("report and flow exports render the focused sections", () => {
  const model = buildTraceExportModel(createSampleTrace());
  const reportHtml = buildReportHtml(model);
  const flowSvg = buildFlowSvg(model);

  assert.equal(normalizeExportFormat("document"), "doc");
  assert.match(reportHtml, /URL redirections and continuation/);
  assert.match(reportHtml, /Query parameter information/);
  assert.match(reportHtml, /Cookie updates/);
  assert.match(reportHtml, /Full journey technical appendix/);
  assert.match(reportHtml, /Raw trace payload/);
  assert.match(flowSvg, /Deep link functional flow/);
  assert.match(flowSvg, /secure\.example\.com/);
});

function buildFixtureOrigin(requestUrl, fallbackOrigin = "http://127.0.0.1:3000") {
  try {
    const url = new URL(String(requestUrl || fallbackOrigin), fallbackOrigin);
    return `${url.protocol}//${url.host}`;
  } catch (_error) {
    return fallbackOrigin;
  }
}

function fixtureUrl(origin, pathname, search = "") {
  const url = new URL(pathname, origin);
  if (search) {
    url.search = search;
  }
  return url.toString();
}

function getFixtureManifest(origin) {
  const secureManageIncomeUrl = fixtureUrl(origin, "/fixtures/secure/manage-income");
  const ssoRedirectUrl = fixtureUrl(
    origin,
    "/fixtures/sso-redirect/app-entry-point",
    `appId=WBA&resumeUrl=${encodeURIComponent(secureManageIncomeUrl)}`
  );

  return [
    {
      id: "landing-200",
      name: "200 page continues after load",
      recommendedMode: "hybrid",
      startUrl: fixtureUrl(origin, "/fixtures/start/landing-200"),
      validates: [
        "A 200 landing page is not treated as the final destination.",
        "Client-side cookie writes are evidence, not hops.",
        "The redirecting source endpoint that triggers the next request is shown as a hop."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/landing-200"),
        secureManageIncomeUrl,
        ssoRedirectUrl,
        fixtureUrl(origin, "/fixtures/web-auth/signin/authenticate", "appId=WBA")
      ],
      expectedSignals: [
        "Successful 2xx document response",
        "Browser-observed client navigation",
        "Browser cookie write"
      ],
      whatToCheck: [
        "Summary should show the immediate next destination as /fixtures/secure/manage-income.",
        "Timeline hop count should be 4.",
        "Headers and cookies should show a browser cookie write for deeplinkcampaign."
      ]
    },
    {
      id: "created-201",
      name: "201 response continues after load",
      recommendedMode: "hybrid",
      startUrl: fixtureUrl(origin, "/fixtures/start/created-201"),
      validates: [
        "A 201 response can still continue navigating in the browser.",
        "The latest observed destination is separated from the first successful document."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/created-201"),
        fixtureUrl(origin, "/fixtures/created-next", "from=created")
      ],
      expectedSignals: ["201 Created document response", "Browser-observed client navigation"],
      whatToCheck: [
        "Summary should mention post-201 continuation.",
        "Timeline hop count should be 2."
      ]
    },
    {
      id: "click-redirect",
      name: "HTTP redirect gateway with cookie propagation",
      recommendedMode: "fetch",
      startUrl: fixtureUrl(origin, "/fixtures/start/click-redirect", "campaign=spring"),
      validates: [
        "Manual 302 redirect tracing.",
        "Set-Cookie capture on redirect responses.",
        "Meta refresh continuation after a 200 landing page."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/click-redirect", "campaign=spring"),
        fixtureUrl(origin, "/fixtures/landing/app-route", "campaign=spring"),
        fixtureUrl(origin, "/fixtures/final/account", "campaign=spring")
      ],
      expectedSignals: ["HTTP redirect chain", "Cookies issued by service", "Meta refresh"],
      whatToCheck: [
        "Headers and cookies should show redirect_session and account_state updates.",
        "Query parameters should preserve campaign=spring through the journey."
      ]
    },
    {
      id: "redirect-307",
      name: "307 temporary redirect",
      recommendedMode: "fetch",
      startUrl: fixtureUrl(origin, "/fixtures/start/redirect-307"),
      validates: [
        "Temporary redirects using 307 are followed.",
        "The redirecting source endpoint is counted as a hop."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/redirect-307"),
        fixtureUrl(origin, "/fixtures/final/redirect-307", "source=307")
      ],
      expectedSignals: ["HTTP redirect chain"],
      whatToCheck: [
        "Timeline hop count should be 2.",
        "The first hop should be the 307 source endpoint."
      ]
    },
    {
      id: "redirect-308",
      name: "308 permanent redirect",
      recommendedMode: "fetch",
      startUrl: fixtureUrl(origin, "/fixtures/start/redirect-308"),
      validates: [
        "Permanent redirects using 308 are followed.",
        "The redirecting source endpoint is counted as a hop."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/redirect-308"),
        fixtureUrl(origin, "/fixtures/final/redirect-308", "source=308")
      ],
      expectedSignals: ["HTTP redirect chain"],
      whatToCheck: [
        "Timeline hop count should be 2.",
        "The final destination should be /fixtures/final/redirect-308?source=308."
      ]
    },
    {
      id: "intent-fallback",
      name: "Intent URL with browser fallback",
      recommendedMode: "fetch",
      startUrl: fixtureUrl(origin, "/fixtures/start/intent"),
      validates: [
        "Intent fallback extraction.",
        "The browser fallback URL becomes the next hop when available."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/intent"),
        fixtureUrl(origin, "/fixtures/store-fallback", "source=intent")
      ],
      expectedSignals: ["Intent URL target", "Intent fallback"],
      whatToCheck: [
        "Signals and notes should mention the intent fallback URL.",
        "Timeline should show the fallback URL as the second hop."
      ]
    },
    {
      id: "form-submit",
      name: "Form submission after load",
      recommendedMode: "hybrid",
      startUrl: fixtureUrl(origin, "/fixtures/start/form-submit"),
      validates: [
        "Browser form submissions are observed after a successful document load.",
        "The submitted destination becomes the next hop."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/form-submit"),
        fixtureUrl(origin, "/fixtures/form-result", "step=submitted&channel=form")
      ],
      expectedSignals: ["Browser-observed scripted navigation"],
      whatToCheck: [
        "Browser behavior should include a Browser Form Submission event.",
        "Timeline hop count should be 2."
      ]
    },
    {
      id: "window-open",
      name: "Window open navigation",
      recommendedMode: "hybrid",
      startUrl: fixtureUrl(origin, "/fixtures/start/window-open"),
      validates: [
        "window.open-based navigation is observed after a successful document load.",
        "The target destination becomes the next hop."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/window-open"),
        fixtureUrl(origin, "/fixtures/window-target", "from=open")
      ],
      expectedSignals: ["Browser-observed scripted navigation"],
      whatToCheck: [
        "Browser behavior should include a Browser Window Open event.",
        "Timeline hop count should be 2."
      ]
    },
    {
      id: "play-store-handoff",
      name: "Play Store handoff",
      recommendedMode: "fetch",
      startUrl: fixtureUrl(origin, "/fixtures/start/play-store-handoff"),
      validates: [
        "Store targets are typed as first-class outcomes.",
        "Store handoffs are not flattened into generic web results."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/play-store-handoff"),
        "market://details?id=com.example.app"
      ],
      expectedSignals: ["Play Store destination"],
      whatToCheck: [
        "Verdict should be Store destination detected.",
        "Final hop type should be play-store-target."
      ]
    },
    {
      id: "app-store-handoff",
      name: "App Store handoff",
      recommendedMode: "fetch",
      startUrl: fixtureUrl(origin, "/fixtures/start/app-store-handoff"),
      validates: [
        "App Store targets are typed as first-class outcomes."
      ],
      expectedHops: [
        fixtureUrl(origin, "/fixtures/start/app-store-handoff"),
        "itms-apps://apps.apple.com/us/app/example-app/id123456789"
      ],
      expectedSignals: ["App Store destination"],
      whatToCheck: [
        "Verdict should be Store destination detected.",
        "Final hop type should be app-store-target."
      ]
    },
    {
      id: "provider-wrapper-semantic",
      name: "Provider wrapper semantic samples",
      recommendedMode: "automated",
      startUrl: "npm test",
      validates: [
        "Commercial provider host detection for Branch, OneLink, Firebase Dynamic Links, Adjust, and similar wrappers.",
        "Host-based provider semantics that cannot be reproduced faithfully on 127.0.0.1."
      ],
      expectedHops: [
        "See tests/tracer.test.js semantic sample coverage for provider host classification."
      ],
      expectedSignals: ["Commercial deep-link provider", "App Store destination", "Play Store destination"],
      whatToCheck: [
        "Run npm test and confirm the semantic-provider tests pass.",
        "Use live provider-host URLs in the UI after automated validation passes."
      ]
    }
  ];
}

function renderFixturePage(origin) {
  const scenarios = getFixtureManifest(origin);
  const cards = scenarios
    .map(
      (scenario) => `
        <article class="fixture-card">
          <div class="fixture-header">
            <span class="fixture-chip">${escapeHtml(scenario.recommendedMode.toUpperCase())}</span>
            <h2>${escapeHtml(scenario.name)}</h2>
          </div>
          <p class="fixture-copy">${escapeHtml(scenario.validates.join(" "))}</p>
          <div class="fixture-block">
            <span class="fixture-label">Starting URL</span>
            <code>${escapeHtml(scenario.startUrl)}</code>
          </div>
          <div class="fixture-block">
            <span class="fixture-label">Expected hops</span>
            <ol>
              ${scenario.expectedHops.map((hop) => `<li><code>${escapeHtml(hop)}</code></li>`).join("")}
            </ol>
          </div>
          <div class="fixture-block">
            <span class="fixture-label">What to verify in the app</span>
            <ul>
              ${scenario.whatToCheck.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
            </ul>
          </div>
        </article>
      `
    )
    .join("");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Deep Link Auditor Validation Pack</title>
    <style>
      :root {
        color-scheme: dark;
        --bg: #081018;
        --panel: rgba(12, 25, 38, 0.92);
        --panel-2: rgba(18, 34, 51, 0.96);
        --text: #eef4fb;
        --muted: #a7b7c9;
        --line: rgba(124, 158, 193, 0.22);
        --accent: #74d1b7;
        --accent-2: #f6b86e;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background:
          radial-gradient(circle at top left, rgba(116, 209, 183, 0.12), transparent 28rem),
          radial-gradient(circle at bottom right, rgba(246, 184, 110, 0.08), transparent 24rem),
          var(--bg);
        color: var(--text);
      }

      main {
        width: min(1120px, calc(100% - 2rem));
        margin: 0 auto;
        padding: 2.5rem 0 4rem;
      }

      .hero,
      .fixture-card {
        background: linear-gradient(180deg, rgba(15, 28, 43, 0.96), var(--panel));
        border: 1px solid var(--line);
        border-radius: 1.25rem;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.32);
      }

      .hero {
        padding: 1.75rem;
        margin-bottom: 1.5rem;
      }

      .eyebrow {
        display: inline-block;
        margin-bottom: 0.75rem;
        padding: 0.35rem 0.7rem;
        border-radius: 999px;
        background: rgba(116, 209, 183, 0.14);
        color: var(--accent);
        font-size: 0.8rem;
        font-weight: 700;
        letter-spacing: 0.04em;
      }

      h1 {
        margin: 0 0 0.5rem;
        font-size: clamp(2rem, 4vw, 2.8rem);
        line-height: 1.05;
      }

      p {
        margin: 0;
        color: var(--muted);
        line-height: 1.65;
      }

      .hero ul {
        margin: 1rem 0 0;
        padding-left: 1.2rem;
        color: var(--muted);
        line-height: 1.7;
      }

      .fixture-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
        gap: 1rem;
      }

      .fixture-card {
        padding: 1.25rem;
      }

      .fixture-header {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        margin-bottom: 0.75rem;
      }

      .fixture-header h2 {
        margin: 0;
        font-size: 1.05rem;
      }

      .fixture-chip {
        padding: 0.28rem 0.6rem;
        border-radius: 999px;
        background: rgba(246, 184, 110, 0.14);
        color: var(--accent-2);
        font-size: 0.72rem;
        font-weight: 700;
        letter-spacing: 0.04em;
      }

      .fixture-copy {
        margin-bottom: 1rem;
      }

      .fixture-block + .fixture-block {
        margin-top: 1rem;
      }

      .fixture-label {
        display: block;
        margin-bottom: 0.45rem;
        color: var(--text);
        font-size: 0.83rem;
        font-weight: 700;
      }

      code {
        display: block;
        padding: 0.8rem 0.9rem;
        border: 1px solid var(--line);
        border-radius: 0.9rem;
        background: var(--panel-2);
        color: #dbe8f6;
        overflow-wrap: anywhere;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.86rem;
        line-height: 1.55;
      }

      ol,
      ul {
        margin: 0;
        padding-left: 1.15rem;
        color: var(--muted);
      }

      li + li {
        margin-top: 0.4rem;
      }
    </style>
  </head>
  <body>
    <main>
      <section class="hero">
        <span class="eyebrow">Local validation pack</span>
        <h1>Deterministic deep-link test routes</h1>
        <p>
          Use these locally hosted starting URLs to validate hop counting, 200/201 continuation,
          cookie updates, intent fallbacks, and store handoff typing without depending on
          third-party services.
        </p>
        <ul>
          <li>Paste the starting URL into the Deep Link Auditor UI.</li>
          <li>Use the recommended trace mode shown on each card.</li>
          <li>Compare the observed hop path with the expected hops below.</li>
          <li>For provider-branded hosts like OneLink or Branch, use the automated semantic tests plus your live URLs.</li>
        </ul>
      </section>
      <section class="fixture-grid">
        ${cards}
      </section>
    </main>
  </body>
</html>`;
}

function getFixtureResponse(url, origin) {
  const pathname = url.pathname;

  if (pathname === "/fixtures/start/landing-200") {
    const nextUrl = fixtureUrl(origin, "/fixtures/secure/manage-income");
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture Landing 200</title></head>
  <body>
    <h1>Fixture Landing 200</h1>
    <script>
      document.cookie = [
        "deeplinkcampaign=spring-launch",
        "Path=/",
        "SameSite=Lax",
        "Max-Age=86400"
      ].join("; ");
      location.assign("${escapeHtml(nextUrl)}");
    </script>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/secure/manage-income") {
    return redirectResponse(
      fixtureUrl(
        origin,
        "/fixtures/sso-redirect/app-entry-point",
        `appId=WBA&resumeUrl=${encodeURIComponent(url.toString())}`
      )
    );
  }

  if (pathname === "/fixtures/sso-redirect/app-entry-point") {
    return redirectResponse(
      fixtureUrl(origin, "/fixtures/web-auth/signin/authenticate", "appId=WBA")
    );
  }

  if (pathname === "/fixtures/web-auth/signin/authenticate") {
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture Sign In</title></head>
  <body>
    <h1>Sign in</h1>
    <p>Final deterministic destination.</p>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/start/created-201") {
    const nextUrl = fixtureUrl(origin, "/fixtures/created-next", "from=created");
    return htmlResponse(
      `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture 201</title></head>
  <body>
    <h1>Created</h1>
    <script>
      location.assign("${escapeHtml(nextUrl)}");
    </script>
  </body>
</html>`,
      201
    );
  }

  if (pathname === "/fixtures/created-next") {
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Created Next</title></head>
  <body>
    <h1>Created follow-up destination</h1>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/start/click-redirect") {
    return redirectResponse(
      fixtureUrl(origin, "/fixtures/landing/app-route", url.search),
      ["redirect_session=alpha123; Path=/; SameSite=Lax; Max-Age=86400"]
    );
  }

  if (pathname === "/fixtures/start/redirect-307") {
    return redirectResponse(fixtureUrl(origin, "/fixtures/final/redirect-307", "source=307"), [], 307);
  }

  if (pathname === "/fixtures/start/redirect-308") {
    return redirectResponse(fixtureUrl(origin, "/fixtures/final/redirect-308", "source=308"), [], 308);
  }

  if (pathname === "/fixtures/landing/app-route") {
    const finalUrl = fixtureUrl(origin, "/fixtures/final/account", url.search);
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="refresh" content="0;url=${escapeHtml(finalUrl)}" />
    <title>Fixture App Route</title>
  </head>
  <body>
    <h1>App landing route</h1>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/final/account") {
    return htmlResponse(
      `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture Account</title></head>
  <body>
    <h1>Account destination</h1>
  </body>
</html>`,
      200,
      ["account_state=ready; Path=/; SameSite=Lax; Max-Age=86400"]
    );
  }

  if (pathname === "/fixtures/final/redirect-307") {
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>307 Redirect Target</title></head>
  <body>
    <h1>307 redirect target</h1>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/final/redirect-308") {
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>308 Redirect Target</title></head>
  <body>
    <h1>308 redirect target</h1>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/start/intent") {
    return redirectResponse(
      `intent://scan/#Intent;scheme=zxing;package=com.example.app;S.browser_fallback_url=${encodeURIComponent(
        fixtureUrl(origin, "/fixtures/store-fallback", "source=intent")
      )};end`
    );
  }

  if (pathname === "/fixtures/store-fallback") {
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Intent Fallback</title></head>
  <body>
    <h1>Intent fallback destination</h1>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/start/form-submit") {
    const resultUrl = fixtureUrl(origin, "/fixtures/form-result", "step=submitted&channel=form");
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture Form Submit</title></head>
  <body>
    <form id="flow-form" action="${escapeHtml(resultUrl)}" method="get">
    </form>
    <script>
      document.getElementById("flow-form").submit();
    </script>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/form-result") {
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Form Result</title></head>
  <body>
    <h1>Form submitted destination</h1>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/start/window-open") {
    const resultUrl = fixtureUrl(origin, "/fixtures/window-target", "from=open");
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture Window Open</title></head>
  <body>
    <script>
      window.open("${escapeHtml(resultUrl)}", "_self");
    </script>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/window-target") {
    return htmlResponse(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Window Target</title></head>
  <body>
    <h1>Window open target</h1>
  </body>
</html>`);
  }

  if (pathname === "/fixtures/start/play-store-handoff") {
    return redirectResponse("market://details?id=com.example.app");
  }

  if (pathname === "/fixtures/start/app-store-handoff") {
    return redirectResponse("itms-apps://apps.apple.com/us/app/example-app/id123456789");
  }

  return null;
}

function redirectResponse(target, setCookies = [], statusCode = 302) {
  return {
    statusCode,
    contentType: "text/plain; charset=utf-8",
    headers: {
      location: target
    },
    setCookies,
    body: `Redirecting to ${target}`
  };
}

function htmlResponse(body, statusCode = 200, setCookies = []) {
  return {
    statusCode,
    contentType: "text/html; charset=utf-8",
    headers: {},
    setCookies,
    body
  };
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

module.exports = {
  buildFixtureOrigin,
  getFixtureManifest,
  getFixtureResponse,
  renderFixturePage
};

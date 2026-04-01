const test = require("node:test");
const assert = require("node:assert/strict");

const { getFixtureManifest, getFixtureResponse } = require("../fixtures");

const ORIGIN = "http://127.0.0.1:3000";

test("fixture manifest includes deterministic validation scenarios", () => {
  const scenarios = getFixtureManifest(ORIGIN);
  assert.ok(Array.isArray(scenarios));
  assert.ok(scenarios.length >= 10);
  assert.ok(scenarios.some((scenario) => scenario.id === "landing-200"));
  assert.ok(scenarios.some((scenario) => scenario.id === "play-store-handoff"));
  assert.ok(scenarios.some((scenario) => scenario.id === "redirect-307"));
  assert.ok(scenarios.some((scenario) => scenario.id === "form-submit"));
  assert.ok(scenarios.some((scenario) => scenario.id === "provider-wrapper-semantic"));
});

test("landing-200 fixture writes a browser cookie and navigates to the secure route", () => {
  const response = getFixtureResponse(new URL(`${ORIGIN}/fixtures/start/landing-200`), ORIGIN);
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /document\.cookie/);
  assert.match(response.body, /location\.assign/);
  assert.match(response.body, /\/fixtures\/secure\/manage-income/);
});

test("click redirect fixture emits redirect and cookie headers", () => {
  const response = getFixtureResponse(
    new URL(`${ORIGIN}/fixtures/start/click-redirect?campaign=spring`),
    ORIGIN
  );
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, `${ORIGIN}/fixtures/landing/app-route?campaign=spring`);
  assert.ok(response.setCookies.some((header) => header.startsWith("redirect_session=")));
});

test("store handoff fixtures use store-specific targets", () => {
  const playStoreResponse = getFixtureResponse(
    new URL(`${ORIGIN}/fixtures/start/play-store-handoff`),
    ORIGIN
  );
  const appStoreResponse = getFixtureResponse(
    new URL(`${ORIGIN}/fixtures/start/app-store-handoff`),
    ORIGIN
  );

  assert.equal(playStoreResponse.headers.location, "market://details?id=com.example.app");
  assert.equal(
    appStoreResponse.headers.location,
    "itms-apps://apps.apple.com/us/app/example-app/id123456789"
  );
});

test("307 and 308 fixtures keep their explicit redirect status codes", () => {
  const temporaryResponse = getFixtureResponse(
    new URL(`${ORIGIN}/fixtures/start/redirect-307`),
    ORIGIN
  );
  const permanentResponse = getFixtureResponse(
    new URL(`${ORIGIN}/fixtures/start/redirect-308`),
    ORIGIN
  );

  assert.equal(temporaryResponse.statusCode, 307);
  assert.equal(permanentResponse.statusCode, 308);
  assert.equal(
    temporaryResponse.headers.location,
    `${ORIGIN}/fixtures/final/redirect-307?source=307`
  );
  assert.equal(
    permanentResponse.headers.location,
    `${ORIGIN}/fixtures/final/redirect-308?source=308`
  );
});

test("browser-observed fixture pages include form submit and window open scripts", () => {
  const formResponse = getFixtureResponse(new URL(`${ORIGIN}/fixtures/start/form-submit`), ORIGIN);
  const windowOpenResponse = getFixtureResponse(
    new URL(`${ORIGIN}/fixtures/start/window-open`),
    ORIGIN
  );

  assert.equal(formResponse.statusCode, 200);
  assert.match(formResponse.body, /submit\(\)/);
  assert.match(formResponse.body, /\/fixtures\/form-result\?step=submitted&amp;channel=form/);

  assert.equal(windowOpenResponse.statusCode, 200);
  assert.match(windowOpenResponse.body, /window\.open/);
  assert.match(windowOpenResponse.body, /\/fixtures\/window-target\?from=open/);
});

const test = require("node:test");
const assert = require("node:assert");
const P = require("../js/portal-perms.js");

test("areasOf: absent areas key means every area", () => {
  assert.strictEqual(P.areasOf({}), null);
  assert.strictEqual(P.areasOf(null), null);
  assert.strictEqual(P.areasOf(undefined), null);
});

test("areasOf: an explicit array is returned as given", () => {
  assert.deepStrictEqual(P.areasOf({ areas: ["calendar"] }), ["calendar"]);
});

test("areasOf: an empty array means no areas, not every area", () => {
  assert.deepStrictEqual(P.areasOf({ areas: [] }), []);
});

test("areasOf: unknown area keys are discarded", () => {
  assert.deepStrictEqual(P.areasOf({ areas: ["calendar", "nonsense"] }), ["calendar"]);
});

test("hasArea: absent areas key grants everything", () => {
  for (const a of P.PORTAL_AREAS) assert.ok(P.hasArea({}, a.key));
});

test("hasArea: an explicit array grants only those", () => {
  assert.ok(P.hasArea({ areas: ["calendar"] }, "calendar"));
  assert.ok(!P.hasArea({ areas: ["calendar"] }, "enquiries"));
});

test("hasArea: admin is never grantable", () => {
  assert.ok(!P.hasArea({}, "admin"));
  assert.ok(!P.hasArea({ areas: ["admin"] }, "admin"));
});

test("effectiveAreas: an owner gets every area the plan allows", () => {
  const r = P.effectiveAreas({
    perms: { areas: ["calendar"] }, isOwner: true, isAdmin: false,
    planAreas: ["enquiries", "clients", "settings"],
  });
  assert.deepStrictEqual(r, ["enquiries", "clients", "settings"]);
});

test("effectiveAreas: a Web-ly admin gets every area the plan allows", () => {
  const r = P.effectiveAreas({
    perms: { areas: [] }, isOwner: false, isAdmin: true,
    planAreas: ["enquiries", "settings"],
  });
  assert.deepStrictEqual(r, ["enquiries", "settings"]);
});

test("effectiveAreas: the plan gate wins over a granted area", () => {
  const r = P.effectiveAreas({
    perms: { areas: ["calendar", "enquiries"] }, isOwner: false, isAdmin: false,
    planAreas: ["enquiries", "clients"],
  });
  assert.deepStrictEqual(r, ["enquiries"]);
});

test("effectiveAreas: result is in nav order regardless of input order", () => {
  const r = P.effectiveAreas({
    perms: { areas: ["settings", "enquiries", "calendar"] }, isOwner: false, isAdmin: false,
    planAreas: ["settings", "calendar", "enquiries"],
  });
  assert.deepStrictEqual(r, ["enquiries", "calendar", "settings"]);
});

test("effectiveAreas: a member with nothing granted gets nothing", () => {
  const r = P.effectiveAreas({
    perms: { areas: [] }, isOwner: false, isAdmin: false,
    planAreas: ["enquiries", "clients"],
  });
  assert.deepStrictEqual(r, []);
});

test("PRESETS.full is the absent-areas shape, not an enumerated list", () => {
  assert.deepStrictEqual(P.PRESETS.full, {});
});

test("PRESETS name the areas they claim", () => {
  assert.deepStrictEqual(P.PRESETS.enquiries, { areas: ["enquiries", "clients"] });
  assert.deepStrictEqual(P.PRESETS.diary, { areas: ["calendar"] });
});

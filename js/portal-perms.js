/* Shared permission logic for the portal. Loaded by client-dashboard.html with a
   <script> tag and required by api/portal-onboard-link.js, so the browser and the
   server can never disagree about what an area is or who holds it.

   perms.areas ABSENT  -> every area (this is what every pre-existing membership row
                          has, so nothing needed a backfill).
   perms.areas = [...]  -> exactly those areas. An empty array means none. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PortalPerms = factory();
})(typeof self !== "undefined" ? self : this, function () {
  // Nav order. 'admin' is deliberately absent — it is webly_admins-only and can
  // never be granted through Settings.
  var PORTAL_AREAS = [
    { key: "enquiries", label: "Enquiries",  adminLabel: "Enquiries", desc: "The inbox of new leads." },
    { key: "clients",   label: "Customers",  adminLabel: "Clients",   desc: "People who have been in touch." },
    { key: "calendar",  label: "Calendar",   adminLabel: "Calendar",  desc: "The diary and its tasks." },
    { key: "beacon",    label: "Beacon",     adminLabel: "Beacon",    desc: "Lead alerts and API keys." },
    { key: "sentinel",  label: "Sentinel",   adminLabel: "Sentinel",  desc: "SEO scoring and reports." },
    { key: "billing",   label: "Plans",      adminLabel: "Plans",     desc: "Plan, add-ons and billing." },
    { key: "settings",  label: "Settings",   adminLabel: "Settings",  desc: "Business details, branding and who has access." },
  ];

  var KEYS = PORTAL_AREAS.map(function (a) { return a.key; });

  // 'full' is the absent-areas shape on purpose: a user on full access gains any
  // area added to the portal in future, which is what full access means.
  var PRESETS = {
    full:      {},
    enquiries: { areas: ["enquiries", "clients"] },
    diary:     { areas: ["calendar"] },
  };

  function areasOf(perms) {
    if (!perms || !Array.isArray(perms.areas)) return null;
    return perms.areas.filter(function (a) { return KEYS.indexOf(a) !== -1; });
  }

  function hasArea(perms, area) {
    if (KEYS.indexOf(area) === -1) return false;   // 'admin' and typos never pass
    var areas = areasOf(perms);
    return areas === null ? true : areas.indexOf(area) !== -1;
  }

  // planAreas is what the tenant's plan and add-ons allow. Permissions can only
  // ever narrow it, never widen it.
  function effectiveAreas(opts) {
    var o = opts || {};
    var plan = Array.isArray(o.planAreas) ? o.planAreas : [];
    var all = o.isOwner === true || o.isAdmin === true;
    return KEYS.filter(function (k) {
      return plan.indexOf(k) !== -1 && (all || hasArea(o.perms, k));
    });
  }

  return {
    PORTAL_AREAS: PORTAL_AREAS,
    AREA_KEYS: KEYS,
    PRESETS: PRESETS,
    areasOf: areasOf,
    hasArea: hasArea,
    effectiveAreas: effectiveAreas,
  };
});

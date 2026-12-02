// Hash routing:
//   "#/"                                  home (view "catalog")
//   "#/search"                            search
//   "#/series" / "#/series/<seriesId>"    series index / one series
//   "#/event/<eventId>[/<performanceId>]" event page (existing shared links)
// Any other hash (e.g. "#events") is an in-page anchor on the home view.

function decode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function parseRoute(hash) {
  const value = String(hash || "");
  if (!value || value === "#") return { view: "catalog", anchor: "" };
  if (!value.startsWith("#/")) return { view: "catalog", anchor: decode(value.slice(1)) };
  const parts = value.slice(2).split("/").filter(Boolean).map(decode);
  if (parts[0] === "event" && parts[1]) {
    return { view: "event", eventId: parts[1], performanceId: parts[2] || "" };
  }
  if (parts[0] === "search" && parts.length === 1) return { view: "search" };
  if (parts[0] === "series" && parts.length <= 2) return { view: "series", seriesId: parts[1] || "" };
  return { view: "catalog", anchor: "" };
}

export function eventHref(eventId, performanceId = "") {
  const base = `#/event/${encodeURIComponent(eventId)}`;
  return performanceId ? `${base}/${encodeURIComponent(performanceId)}` : base;
}

export function seriesHref(seriesId = "") {
  return seriesId ? `#/series/${encodeURIComponent(seriesId)}` : "#/series";
}

/** Index of the routed performance, or 0 when it is missing or unknown. */
export function performanceIndexFor(event, performanceId) {
  const list = Array.isArray(event?.performances) ? event.performances : [];
  if (!performanceId) return 0;
  const index = list.findIndex((p) => p?.id === performanceId);
  return index >= 0 ? index : 0;
}

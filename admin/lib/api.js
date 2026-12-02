// Calls to the local server (server.py). Every write goes straight to a file in the project.

async function request(method, path, body) {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `サーバーエラー（${response.status}）`);
  return result;
}

export const loadCatalog = () => request("GET", "/data/catalog.json");
export const loadChoices = () =>
  fetch("/admin/spotify-choices.json", { cache: "no-store" }).then((response) => (response.ok ? response.json() : {}));

export const createEvent = (event) => request("POST", "/api/events", { event });
export const saveEvent = (event, previousId) => request("PUT", `/api/events/${encodeURIComponent(previousId)}`, { event });
export const deleteEvent = (id) => request("DELETE", `/api/events/${encodeURIComponent(id)}`);
export const saveChoices = (choices) => request("PUT", "/api/spotify-choices", { choices });

export const llfansEvents = (refresh = false) => request("GET", `/api/llfans/events${refresh ? "?refresh=1" : ""}`);
export const llfansEvent = (number) => request("GET", `/api/llfans/events/${encodeURIComponent(number)}`);

export const publishStatus = () => request("GET", "/api/publish");
export const publish = () => request("POST", "/api/publish");

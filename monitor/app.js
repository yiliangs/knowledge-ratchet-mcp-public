import { formatPortalDate } from "./date-format.js";
import { DetailRequestTracker, resolveVisibleSelection } from "./selection-state.js";

const state = {
  ratchets: [],
  selectedId: decodeURIComponent(location.hash.replace(/^#/, "")),
  detailId: "",
  query: "",
  scope: "all",
};
const detailRequests = new DetailRequestTracker();

const elements = {
  detail: document.querySelector("#detail-pane"),
  list: document.querySelector("#ratchet-list"),
  resultCount: document.querySelector("#result-count"),
  search: document.querySelector("#search-input"),
  scope: document.querySelector("#scope-filter"),
  refresh: document.querySelector("#refresh-button"),
  serverState: document.querySelector("#server-state"),
  telemetry: document.querySelector("#telemetry"),
  storePath: document.querySelector("#store-path"),
  publishState: document.querySelector("#publish-state"),
  revision: document.querySelector("#store-revision"),
  toast: document.querySelector("#toast"),
};

const escapeHtml = (value = "") => String(value)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#039;");

const titleCase = (value) => value
  .replaceAll("_", " ")
  .replace(/\b\w/g, (letter) => letter.toUpperCase());

const relativeTime = (iso) => {
  if (!iso) return "Unknown";
  const elapsed = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(elapsed)) return iso;
  const minutes = Math.max(0, Math.floor(elapsed / 60_000));
  if (minutes < 1) return "Now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })
    .format(new Date(iso));
};

const fetchJson = async (url, options) => {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `Request failed (${response.status})`);
  return value;
};

const loadStatus = async (refresh = false) => {
  const status = refresh
    ? await fetchJson("/api/refresh", { method: "POST" })
    : await fetchJson("/api/status");

  elements.serverState.classList.add("is-ready");
  elements.serverState.innerHTML = "<i></i> Ready";
  elements.telemetry.innerHTML = `
    <div><dt>Transport</dt><dd>${escapeHtml(status.server.transport.toUpperCase())}</dd></div>
    <div><dt>Version</dt><dd>v${escapeHtml(status.server.version)}</dd></div>
    <div><dt>Mode</dt><dd>${escapeHtml(status.store.publicationMode.toUpperCase())}</dd></div>
    <div><dt>Canonical</dt><dd>${status.catalog.ratchets}</dd></div>
    <div><dt>Drafts</dt><dd>${status.drafts.byStatus.pending}</dd></div>
  `;
  elements.storePath.textContent = status.store.path;
  elements.publishState.textContent = status.store.autoPublish
    ? `Git auto-commit / ${status.store.publishBranch}`
    : "Git auto-commit off";
  elements.revision.textContent = `Revision ${status.catalog.revision.split(":")[0]}`;
};

const loadRatchets = async () => {
  const value = await fetchJson("/api/ratchets");
  state.ratchets = value.ratchets;
  renderList();

  const visible = filteredRatchets();
  const preferredId = visible.some((item) => item.id === state.selectedId)
    ? state.selectedId
    : visible[0]?.id;
  if (preferredId) await selectRatchet(preferredId, false);
  else renderEmpty("No ratchets match these filters.");
};

const filteredRatchets = () => {
  const needle = state.query.trim().toLowerCase();
  return state.ratchets.filter((ratchet) => {
    if (state.scope !== "all" && ratchet.scope !== state.scope) return false;
    if (!needle) return true;
    return [ratchet.title, ratchet.description, ratchet.project, ...ratchet.tags]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(needle));
  });
};

const renderList = () => {
  const visible = filteredRatchets();
  elements.resultCount.textContent = `${visible.length} ${visible.length === 1 ? "entry" : "entries"}`;

  if (visible.length === 0) {
    elements.list.innerHTML = '<div class="no-results">No matching operational knowledge.</div>';
    return;
  }

  elements.list.innerHTML = visible.map((ratchet, index) => `
    <button class="ratchet-row ${ratchet.id === state.selectedId ? "is-selected" : ""}"
      type="button" data-ratchet-id="${escapeHtml(ratchet.id)}">
      <span class="row-spine" aria-hidden="true"><i style="--step:${(index % 4) + 1}"></i></span>
      <span class="row-main">
        <span class="row-meta">
          <span class="scope-label">${escapeHtml(ratchet.project || titleCase(ratchet.scope))}</span>
          <time datetime="${escapeHtml(ratchet.activityAt)}">${relativeTime(ratchet.activityAt)}</time>
        </span>
        <strong>${escapeHtml(ratchet.title)}</strong>
        <span class="row-description">${escapeHtml(ratchet.description)}</span>
        <span class="row-badges">
          <em>Verified</em>
          ${ratchet.tags.slice(0, 2).map((tag) => `<em>${escapeHtml(tag)}</em>`).join("")}
        </span>
      </span>
    </button>
  `).join("");
};

const selectRatchet = async (id, updateHash = true) => {
  const request = detailRequests.begin(id);
  state.selectedId = id;
  if (updateHash) history.replaceState(null, "", `#${encodeURIComponent(id)}`);
  renderList();
  elements.detail.innerHTML = '<div class="detail-loading"><i></i><span>Loading evidence...</span></div>';
  try {
    const value = await fetchJson(`/api/ratchets/${encodeURIComponent(id)}`);
    if (!detailRequests.isCurrent(request, state.selectedId)) return;
    renderDetail(value.ratchet);
    state.detailId = id;
  } catch (error) {
    if (!detailRequests.isCurrent(request, state.selectedId)) return;
    renderEmpty(error.message);
  }
};

const detailSection = (label, value, className = "") => value ? `
  <section class="detail-section ${className}">
    <h3>${escapeHtml(label)}</h3>
    <p>${escapeHtml(value)}</p>
  </section>
` : "";

const renderDetail = (ratchet) => {
  const context = [titleCase(ratchet.scope), ratchet.project, ratchet.subsystem]
    .filter(Boolean)
    .join(" / ");
  elements.detail.innerHTML = `
    <div class="detail-header">
      <div class="detail-id-line">
        <span>${escapeHtml(ratchet.id)}</span>
        <span class="active-badge">${escapeHtml(ratchet.status)}</span>
      </div>
      <h2>${escapeHtml(ratchet.title)}</h2>
      <p>${escapeHtml(context)}</p>
      <div class="detail-actions">
        <button type="button" data-copy-uri="${escapeHtml(ratchet.uri)}">Copy ratchet URI</button>
        <span>Updated ${escapeHtml(formatPortalDate(ratchet.activityAt))}</span>
      </div>
    </div>

    <div class="detail-body">
      ${detailSection("Trigger", ratchet.trigger || ratchet.description, "is-trigger")}
      ${detailSection("Procedure", ratchet.procedure, "is-procedure")}
      ${detailSection("Known failure mode", ratchet.knownFailure, "is-warning")}
      ${detailSection("Verification", ratchet.verification, "is-evidence")}
      ${ratchet.environment ? `<p class="environment"><span>Environment</span>${escapeHtml(ratchet.environment)}</p>` : ""}
      ${detailSection("Retirement condition", ratchet.retirementCondition, "is-retirement")}

      <section class="detail-section provenance">
        <h3>Provenance</h3>
        <dl>
          <div><dt>Source</dt><dd>${escapeHtml(ratchet.source.path)}:${ratchet.source.startLine}</dd></div>
          <div><dt>Verified</dt><dd>${escapeHtml(formatPortalDate(ratchet.verifiedAt))}</dd></div>
          <div><dt>Created</dt><dd>${escapeHtml(formatPortalDate(ratchet.createdAt))}</dd></div>
        </dl>
        ${ratchet.evidencePaths.length ? `
          <div class="evidence-paths">
            <span>Evidence paths</span>
            ${ratchet.evidencePaths.map((path) => `<code>${escapeHtml(path)}</code>`).join("")}
          </div>` : ""}
      </section>
    </div>
  `;
};

const renderEmpty = (message) => {
  detailRequests.cancel();
  state.detailId = "";
  elements.detail.innerHTML = `
    <div class="detail-empty">
      <div class="empty-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <p>${escapeHtml(message)}</p>
    </div>`;
};

const applyFilters = async () => {
  const visible = filteredRatchets();
  const selection = resolveVisibleSelection(
    visible.map((ratchet) => ratchet.id),
    state.selectedId,
    state.detailId,
  );
  state.selectedId = selection.selectedId;
  state.detailId = selection.detailId;
  renderList();
  if (visible.length === 0) {
    renderEmpty("No ratchets match these filters.");
    return;
  }
  if (selection.loadId) await selectRatchet(selection.loadId);
};

const showToast = (message) => {
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  window.setTimeout(() => elements.toast.classList.remove("is-visible"), 2200);
};

elements.list.addEventListener("click", (event) => {
  const row = event.target.closest("[data-ratchet-id]");
  if (row) void selectRatchet(row.dataset.ratchetId);
});

elements.detail.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-copy-uri]");
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copyUri);
    showToast("Ratchet URI copied");
  } catch {
    showToast("Clipboard access is unavailable");
  }
});

elements.search.addEventListener("input", () => {
  state.query = elements.search.value;
  void applyFilters();
});

elements.scope.addEventListener("change", () => {
  state.scope = elements.scope.value;
  void applyFilters();
});

elements.refresh.addEventListener("click", async () => {
  elements.refresh.classList.add("is-refreshing");
  elements.refresh.disabled = true;
  try {
    await Promise.all([loadStatus(true), loadRatchets()]);
    showToast("Catalog refreshed");
  } catch (error) {
    showToast(error.message);
  } finally {
    elements.refresh.classList.remove("is-refreshing");
    elements.refresh.disabled = false;
  }
});

const initialize = async () => {
  try {
    await Promise.all([loadStatus(), loadRatchets()]);
  } catch (error) {
    elements.serverState.classList.add("is-error");
    elements.serverState.innerHTML = "<i></i> Degraded";
    renderEmpty(error.message);
  }
};

void initialize();
window.setInterval(() => void loadStatus().catch(() => undefined), 15_000);

export const resolveVisibleSelection = (visibleIds, selectedId, detailId) => {
  if (visibleIds.length === 0) {
    return { selectedId, detailId: "", loadId: "" };
  }

  const nextSelectedId = visibleIds.includes(selectedId) ? selectedId : visibleIds[0];
  return {
    selectedId: nextSelectedId,
    detailId,
    loadId: nextSelectedId === detailId ? "" : nextSelectedId,
  };
};

export class DetailRequestTracker {
  constructor() {
    this.activeRequest = 0;
  }

  begin(id) {
    return { id, request: ++this.activeRequest };
  }

  isCurrent(candidate, selectedId) {
    return candidate.request === this.activeRequest && candidate.id === selectedId;
  }

  cancel() {
    this.activeRequest += 1;
  }
}

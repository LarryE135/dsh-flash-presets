// Todo 列表健康度纯函数（无 DSH 依赖）。

const STATUSES = new Set(["pending", "in_progress", "completed"]);

function normalize(row, index) {
  const r = row !== null && typeof row === "object" ? row : {};
  const status = STATUSES.has(r.status) ? r.status : "pending";
  return { index, content: String(r.content ?? ""), status };
}

export function deriveProgress({ todos, turn, lastWriteTurn, threshold = 2 } = {}) {
  const list = Array.isArray(todos) ? todos : [];
  const items = list.map(normalize);
  const counts = { total: items.length, completed: 0, inProgress: 0, pending: 0 };
  for (const item of items) {
    if (item.status === "completed") counts.completed += 1;
    else if (item.status === "in_progress") counts.inProgress += 1;
    else counts.pending += 1;
  }
  const now = Number.isFinite(turn) ? Math.max(0, turn) : 0;
  const wrote = Number.isFinite(lastWriteTurn) ? Math.max(0, lastWriteTurn) : 0;
  const thr = Number.isFinite(threshold) && threshold >= 1 ? Math.floor(threshold) : 2;
  const lagTurns = counts.total === 0 ? 0 : Math.max(0, now - wrote);

  let health;
  if (counts.total === 0) health = "unused";
  else if (counts.pending === 0 && counts.inProgress === 0) health = "synced";
  else if (counts.inProgress === 0 && lagTurns >= thr + 2) health = "stalled";
  else if (lagTurns >= thr) health = "lagging";
  else health = "synced";

  return { items, counts, lagTurns, health };
}

export function syncLine(progress) {
  const lag = progress?.lagTurns ?? 0;
  const counts = progress?.counts ?? { pending: 0, completed: 0, total: 0 };
  const done = counts.completed + "/" + counts.total;
  return [
    "TODO SYNC (auto): you are " + lag + " turn(s) behind on todo status (" + done + " marked).",
    "Before any other work this turn, call todo_write with the current list — mark what is actually",
    "finished as completed and keep at most one item in_progress — then continue."
  ].join(" ");
}

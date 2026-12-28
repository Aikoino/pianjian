// 桌面端与移动端共用同一套时间戳和冲突规则。
function modifiedTime(note) {
  return Date.parse(note.updatedAt || note.createdAt) || 0;
}

function nextTimestamp(note) {
  return new Date(Math.max(Date.now(), modifiedTime(note) + 1)).toISOString();
}

// 只有完成状态改变时才记录时间，后续编辑不影响已办排序。
function withCompletionTime(note, changes, updatedAt) {
  if (typeof changes.completed !== 'boolean' || changes.completed === note.completed) return changes;
  return { ...changes, completedAt: changes.completed ? updatedAt : null };
}

function shouldApply(local, remote, remoteRole) {
  const diff = modifiedTime(remote) - modifiedTime(local);
  return diff > 0 || (diff === 0 && remoteRole === 'authority');
}

function mergeNotes(localNotes, remoteNotes, remoteRole) {
  const merged = new Map(localNotes.map(note => [note.id, note]));
  for (const note of remoteNotes) {
    if (!note || typeof note.id !== 'string' || !note.id) continue;
    const existing = merged.get(note.id);
    if (!existing || shouldApply(existing, note, remoteRole)) merged.set(note.id, note);
  }
  return Array.from(merged.values());
}

function localDateString(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

module.exports = { nextTimestamp, withCompletionTime, shouldApply, mergeNotes, localDateString };

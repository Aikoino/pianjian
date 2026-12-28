const state = (() => {
  let notes = [];
  const listeners = new Set();

  async function init() {
    const incoming = await window.electronAPI.getNotes();
    const existing = new Map(notes.map(n => [n.id, n]));
    notes = incoming.map(note => {
      const local = existing.get(note.id);
      if (!local) return note;
      for (const key of Object.keys(local)) {
        if (!(key in note)) delete local[key];
      }
      return Object.assign(local, note);
    });
    notify();
  }

  function getNotes() {
    return notes;
  }

  async function addNote(type, remindAt, { content = '', customDate } = {}) {
    const note = {
      id: uuid(),
      type,
      content,
      completed: false,
      collapsed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (type === 'timeline') {
      note.customDate = customDate || localDateString();
    }
    if (remindAt) {
      note.remindAt = remindAt;
    }
    await window.electronAPI.addNote(note);
    notes.push(note);
    notify();
    return note;
  }

  function applyChanges(id, changes) {
    const note = notes.find(n => n.id === id);
    if (!note || !changes) return;
    Object.assign(note, changes);
    notify();
  }

  async function updateNote(id, changes) {
    applyChanges(id, await window.electronAPI.updateNote(id, changes));
  }

  function deleteNote(id) {
    return updateNote(id, { deletedAt: new Date().toISOString() });
  }

  function restoreNote(id) {
    return updateNote(id, { deletedAt: null });
  }

  async function permanentDeleteNote(ids) {
    const removed = new Set(await window.electronAPI.deleteNote(ids));
    if (!removed.size) return;
    notes = notes.filter(n => !removed.has(n.id));
    notify();
  }

  function getDeletedNotes() {
    return notes.filter(n => n.deletedAt);
  }

  // 清除超过 30 天的已删除便签
  async function purgeOldNotes() {
    const now = Date.now();
    const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
    const toPurge = notes.filter(n => n.deletedAt && (now - new Date(n.deletedAt).getTime()) > THIRTY_DAYS);
    if (toPurge.length) await permanentDeleteNote(toPurge.map(n => n.id));
  }

  // 拖拽排序：将 noteId 移动到 targetId 之前/之后，或末尾
  async function reorderNotes(noteId, targetId, position) {
    const fromIdx = notes.findIndex(n => n.id === noteId);
    if (fromIdx === -1) return;
    const [moved] = notes.splice(fromIdx, 1);
    if (position === 'end' || targetId === null) {
      notes.push(moved);
    } else {
      let toIdx = notes.findIndex(n => n.id === targetId);
      if (toIdx === -1) toIdx = notes.length;
      if (position === 'after') toIdx++;
      notes.splice(toIdx, 0, moved);
    }
    // 持久化新顺序
    try {
      await window.electronAPI.saveAllNotes(notes.map(n => n.id));
    } catch (e) {
      console.error('[state] 保存排序失败:', e);
    }
    notify();
  }

  async function setReminder(id, remindAt) {
    applyChanges(id, await window.electronAPI.setReminder(id, remindAt));
  }

  function onChange(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
  }

  function notify() {
    listeners.forEach(fn => fn(notes));
  }

  return { init, getNotes, addNote, updateNote, deleteNote, restoreNote, permanentDeleteNote, getDeletedNotes, purgeOldNotes, reorderNotes, setReminder, onReminderTriggeredFromMain: applyChanges, onChange };
})();

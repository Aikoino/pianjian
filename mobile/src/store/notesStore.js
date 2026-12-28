import AsyncStorage from '@react-native-async-storage/async-storage';
import { scheduleReminder, cancelReminder } from '../utils/notifications';

import { localDateString, nextTimestamp, withCompletionTime } from '../../../shared/notes';

const STORAGE_KEY = '@pianjian_notes';

let notes = [];
let listeners = new Set();
let saveTimer = null;

async function loadNotes() {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  const loaded = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(loaded)) throw new Error('便签数据格式错误');
  notes = loaded;
  notify();
  return notes;
}

function saveNotesImmediate() {
  clearTimeout(saveTimer);
  return AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(notes)).catch(e => {
    console.warn('[notesStore] 保存失败:', e.message);
    saveTimer = setTimeout(saveNotesImmediate, 3000);
  });
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNotesImmediate, 300);
}

// 系统通知编号只属于安排通知的手机。
function getSyncNotes() {
  return notes.map(({ notificationId, ...note }) => note);
}

function getNotes() {
  return notes;
}

function addNote(type, customDate, remindAt) {
  const note = {
    id: uuid(),
    type,
    content: '',
    completed: false,
    collapsed: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (type === 'timeline' && customDate) {
    note.customDate = customDate;
  } else if (type === 'timeline') {
    note.customDate = localDateString();
  }
  if (remindAt) {
    note.remindAt = remindAt;
  }
  notes.push(note);
  scheduleSave();
  notify({ type: 'note_add', note: { ...note } });
  if (remindAt) refreshReminder(note);
  return note;
}

function updateNote(id, changes, remoteTime) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  const updatedAt = remoteTime || nextTimestamp(note);
  changes = withCompletionTime(note, changes, updatedAt);
  Object.assign(note, changes, { id, updatedAt });
  if ('remindAt' in changes || 'deletedAt' in changes) refreshReminder(note);
  scheduleSave();
  notify({ type: 'note_update', id, changes, updatedAt });
}

function deleteNote(id) {
  updateNote(id, { deletedAt: new Date().toISOString() });
}

function removeNote(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  notes = notes.filter(n => n.id !== id);
  refreshReminder(note);
  scheduleSave();
  notify();
}

function insertNote(note) {
  if (notes.some(n => n.id === note.id)) return;
  delete note.notificationId;
  notes.push(note);
  if (note.remindAt) refreshReminder(note);
  scheduleSave();
  notify();
}

const pendingReminders = new Map();

async function refreshReminder(note) {
  const { id, remindAt, notificationId } = note;
  const request = {};
  pendingReminders.set(id, request);
  delete note.notificationId;
  try {
    if (notificationId) await cancelReminder(notificationId);
    if (!remindAt || note.deletedAt || !notes.includes(note)) return;
    const newId = await scheduleReminder(id, note.content, remindAt);
    if (!newId) return;
    if (pendingReminders.get(id) !== request || !notes.includes(note)) {
      await cancelReminder(newId);
      return;
    }
    note.notificationId = newId;
    scheduleSave();
  } catch (error) {
    console.warn('[notesStore] 更新提醒失败:', error.message);
  } finally {
    if (pendingReminders.get(id) === request) pendingReminders.delete(id);
  }
}

function setReminder(id, remindAt) {
  updateNote(id, { remindAt, reminderRepeat: 'none', reminderRepeatDays: null,
    reminderRepeatDay: null, reminderRepeatInterval: null });
}

function setNotes(newNotes) {
  const previous = new Map(notes.map(n => [n.id, n]));
  notes = newNotes;
  for (const note of notes) {
    const old = previous.get(note.id);
    if (old === note) continue;
    note.notificationId = old?.notificationId;
    if (old?.remindAt !== note.remindAt || old?.deletedAt !== note.deletedAt) refreshReminder(note);
  }
  scheduleSave();
  notify();
}

function onChange(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function notify(change) {
  listeners.forEach(fn => fn(notes, change));
}

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : r & 0x3 | 0x8).toString(16);
  });
}

export default {
  loadNotes,
  getNotes,
  getSyncNotes,
  saveNotesImmediate,
  addNote,
  insertNote,
  updateNote,
  deleteNote,
  removeNote,
  setReminder,
  setNotes,
  onChange,
};

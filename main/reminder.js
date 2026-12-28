// 便签提醒系统
const { app, Notification } = require('electron');
const path = require('path');
const { loadNotes, saveNotes } = require('../server/data-store');
const { nextTimestamp } = require('../shared/notes');
const syncManager = require('../server/sync-manager');

const ICON_PATH = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build'), 'icon.ico');

let reminderInterval = null;
let mainWindow = null;
let showWindowFn = null; // 贴边状态下的 showWindow

function getNextRemindTime(note, now = new Date()) {
  const next = new Date(note.remindAt);
  const repeat = note.reminderRepeat;
  const days = note.reminderRepeatDays || [];
  const interval = Number(note.reminderRepeatInterval || 1);
  if (repeat === 'custom' && (!Number.isInteger(interval) || interval < 1)) return null;
  if (repeat === 'monthly' || repeat === 'yearly') {
    note.reminderRepeatDay ||= next.getDate();
  }

  // 长时间关机后只提醒一次，跳过已错过的周期。
  do {
    switch (repeat) {
      case 'daily':
      case 'custom':
        next.setDate(next.getDate() + (repeat === 'daily' ? 1 : interval));
        break;
      case 'weekly':
        if (!days.length) {
          next.setDate(next.getDate() + 7);
          break;
        }
        for (let i = 0; i < 7; i++) {
          next.setDate(next.getDate() + 1);
          if (days.includes(next.getDay())) break;
        }
        break;
      case 'monthly':
      case 'yearly': {
        // 从目标月份的第一天开始，避免 1 月 31 日直接溢出到 3 月。
        next.setMonth(next.getMonth() + (repeat === 'monthly' ? 1 : 12), 1);
        const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
        next.setDate(Math.min(Math.max(note.reminderRepeatDay, 1), lastDay));
        break;
      }
      default:
        return null;
    }
  } while (next <= now);
  return next.toISOString();
}

function checkReminders() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const notes = loadNotes();
  const now = new Date();
  const triggered = [];
  let modified = false;

  notes.forEach(note => {
    if (note.deletedAt || !note.remindAt) return;
    if (note.type !== 'daily' && note.type !== 'weekly' && note.type !== 'timeline') return;
    try {
      const remindTime = new Date(note.remindAt);
      if (remindTime <= now) {
        triggered.push(note);
        note.remindAt = getNextRemindTime(note, now);
        note.updatedAt = nextTimestamp(note);
        modified = true;
      }
    } catch (e) {
      console.error('提醒时间解析失败:', note.remindAt, e);
      note.remindAt = null;
      note.updatedAt = nextTimestamp(note);
      modified = true;
    }
  });

  if (modified) {
    saveNotes(notes);
    // 同步广播：通知其他设备提醒时间已更新
    triggered.forEach(note => {
      syncManager.broadcast({
        type: 'note_update',
        id: note.id,
        changes: { remindAt: note.remindAt, reminderRepeatDay: note.reminderRepeatDay },
        updatedAt: note.updatedAt
      });
    });
  }

  triggered.forEach(note => triggerReminder(note));
}

function triggerReminder(note) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (showWindowFn) showWindowFn();
      mainWindow.show();
      mainWindow.focus();
    }
  } catch (e) {
    console.error('提醒弹窗失败:', e);
  }

  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('reminder:triggered', note.id, {
        remindAt: note.remindAt, reminderRepeatDay: note.reminderRepeatDay, updatedAt: note.updatedAt
      });
    }
  } catch (e) {
    console.error('提醒 IPC 发送失败:', e);
  }

  try {
    const notification = new Notification({
      title: '片笺 - 便签提醒',
      body: (note.content || '(无内容)').substring(0, 200),
      icon: ICON_PATH
    });
    notification.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
    notification.show();
  } catch (e) {
    console.error('系统通知失败:', e);
  }
}

function startReminderCheck(win, snapShowFn) {
  mainWindow = win;
  showWindowFn = snapShowFn;
  reminderInterval = setInterval(checkReminders, 60000);
  checkReminders();
}

function stopReminderCheck() {
  if (reminderInterval) {
    clearInterval(reminderInterval);
    reminderInterval = null;
  }
}

module.exports = { startReminderCheck, stopReminderCheck };

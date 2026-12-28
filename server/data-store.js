const fs = require('fs');
const path = require('path');
const { app } = require('electron');

let dataPath;
let cachedNotes = null;
let saveTimer = null;
let dirty = false;
let canBackUp = false;

function getDataPath() {
  if (!dataPath) {
    const base = global.__PIANJIAN_DATA_OVERRIDE || app.getPath('appData');
    const dir = path.join(base, 'pianjian');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    dataPath = path.join(dir, 'data.json');
  }
  return dataPath;
}

function readNotes(filePath) {
  const notes = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(notes) || notes.some(note => !note || typeof note.id !== 'string')) {
    throw new Error('便签数据格式错误');
  }
  return notes;
}

function loadNotes() {
  if (cachedNotes) return cachedNotes;
  const filePath = getDataPath();
  const backup = filePath + '.bak';
  try {
    cachedNotes = readNotes(filePath);
    canBackUp = true;
  } catch (error) {
    if (!fs.existsSync(backup)) {
      if (error.code !== 'ENOENT') throw new Error('请检查 ' + filePath + '。' + error.message);
      cachedNotes = [];
    } else {
      // 读取失败时保留原件，避免下次保存时用空数组覆盖数据。
      const recovered = readNotes(backup);
      if (error.code !== 'ENOENT') fs.copyFileSync(filePath, filePath + '.damaged-' + Date.now());
      saveNotes(recovered);
    }
  }
  return cachedNotes;
}

function saveNotes(notes) {
  cachedNotes = notes;
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushNotes, 300);
}

// 同步写入，用于退出前确保数据落盘
function flushNotes() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!dirty) return true;
  try {
    const filePath = getDataPath();
    const temp = filePath + '.tmp';
    const fd = fs.openSync(temp, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify(cachedNotes), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (canBackUp && fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, filePath + '.bak.tmp');
      fs.renameSync(filePath + '.bak.tmp', filePath + '.bak');
    }
    fs.renameSync(temp, filePath);
    canBackUp = true;
    dirty = false;
    return true;
  } catch (e) {
    console.error('[data-store] 写入失败:', e);
    saveTimer = setTimeout(flushNotes, 3000);
    return false;
  }
}

module.exports = { loadNotes, saveNotes, flushNotes };

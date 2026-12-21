const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function files(root) {
  function read(name, fallback) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) return fallback;
    if (!fs.lstatSync(file).isFile()) throw new Error('Seuls les fichiers réguliers sont acceptés.');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  function write(name, data) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (data === null) return fs.rmSync(file, { force: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  function list(dir) {
    const folder = path.join(root, dir);
    return fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => entry.name) : [];
  }
  function banner(file) {
    const name = path.join(root, 'welcome-banners', file);
    return fs.existsSync(name) ? name : null;
  }
  return { read, write, list, banner };
}
module.exports = files;

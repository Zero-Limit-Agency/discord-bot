const types = {
  'image/png': bytes => bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  'image/jpeg': bytes => bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
  'image/gif': bytes => /^GIF8[79]a/.test(bytes.toString('ascii', 0, 6)),
  'image/webp': bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP',
  'application/pdf': bytes => bytes.toString('ascii', 0, 5) === '%PDF-',
};

async function download(file, { text = false, pdf = false, max = 8 * 1024 ** 2, timeout = 10000, transport = fetch } = {}) {
  const url = new URL(file.url);
  const type = file.contentType?.split(';')[0];
  if (!['https://cdn.discordapp.com', 'https://media.discordapp.net'].includes(url.origin)
    || /[/\\]/.test(file.name || '') || file.size > max || !Number.isSafeInteger(max) || max <= 0) {
    throw new Error('Fichier, taille ou origine non autorisé.');
  }
  if (!text && (!Object.hasOwn(types, type) || (!pdf && type === 'application/pdf'))) throw new Error('Type de fichier refusé.');
  const response = await transport(url.href, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok || !response.body) throw new Error('Téléchargement impossible.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new Error('Fichier trop volumineux.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (!text && !types[type](bytes)) throw new Error('Contenu incompatible avec le type annoncé.');
  if (text && bytes.includes(0)) throw new Error('Texte invalide.');
  return bytes;
}
module.exports = { download };

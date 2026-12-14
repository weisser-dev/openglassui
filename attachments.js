import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readdir, stat, rm } from 'node:fs/promises';
import path from 'node:path';

// Photo attachments from paired devices. The companion stores each image inside the project it is meant for
// (`<project>/.openglass/attachments/`, git-ignored) so every agent can read it with its normal file tools,
// and tells the agent the file path in the prompt. Nothing here is specific to one agent or provider.

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PER_PROMPT = 4;
export const MAX_STORED_FILES = 50;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

const SIGNATURES = [
  { ext: '.jpg', check: b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: '.png', check: b => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: '.webp', check: b => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];

// The file type comes from the bytes, never from a name or MIME type sent by the client.
export function detectImage(buffer) {
  return SIGNATURES.find(item => item.check(buffer))?.ext ?? null;
}

export function decodeImage(data) {
  if (typeof data !== 'string' || data.length === 0 || data.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8) return { error: 'Image is empty or too large (limit 5 MB).' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: 'Image data must be plain base64.' };
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) return { error: 'Image is empty or too large (limit 5 MB).' };
  const ext = detectImage(buffer);
  if (!ext) return { error: 'Only JPEG, PNG and WebP images are supported.' };
  return { buffer, ext };
}

export function attachmentDir(projectPath) {
  return path.join(projectPath, '.openglass', 'attachments');
}

export async function pruneAttachments(dir, now = Date.now(), maxAge = MAX_AGE_MS) {
  let names;
  try { names = await readdir(dir); } catch { return 0; }
  let kept = 0;
  for (const name of names) {
    if (name === '.gitignore') continue;
    try {
      if (now - (await stat(path.join(dir, name))).mtimeMs > maxAge) await rm(path.join(dir, name), { force: true });
      else kept++;
    } catch { /* already gone */ }
  }
  return kept;
}

export async function saveAttachment(projectPath, buffer, ext) {
  const dir = attachmentDir(projectPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, '.gitignore'), '*\n', { flag: 'w' });
  if (await pruneAttachments(dir) >= MAX_STORED_FILES) return { error: 'Too many stored photos; wait until older ones expire (24 h).' };
  const id = randomUUID();
  const file = path.join(dir, `${id}${ext}`);
  await writeFile(file, buffer, { mode: 0o600, flag: 'wx' });
  return { id, file };
}

// The text the agent receives in addition to the user's own message.
export function withAttachments(prompt, files) {
  if (!files?.length) return prompt;
  const list = files.map(file => `- ${file}`).join('\n');
  return `${prompt}\n\nThe user attached ${files.length === 1 ? 'a photo' : `${files.length} photos`} taken with a camera. Look at ${files.length === 1 ? 'it' : 'them'} before answering (read the image file${files.length === 1 ? '' : 's'}):\n${list}`;
}

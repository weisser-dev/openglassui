import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, utimes, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeImage, detectImage, withAttachments, pruneAttachments, saveAttachment, attachmentDir, MAX_IMAGE_BYTES } from '../attachments.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(16)]);

test('image type comes from the bytes, not from client claims', () => {
  assert.equal(detectImage(JPEG), '.jpg');
  assert.equal(detectImage(PNG), '.png');
  assert.equal(detectImage(WEBP), '.webp');
  assert.equal(detectImage(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(detectImage(Buffer.from('#!/bin/sh\nrm -rf /')), null);
  assert.equal(detectImage(Buffer.alloc(0)), null);
});

test('decodeImage rejects bad, oversized and non-image data', () => {
  assert.equal(decodeImage(JPEG.toString('base64')).ext, '.jpg');
  for (const bad of [undefined, null, 42, '', 'not base64!!', '../../etc/passwd', Buffer.from('hello world, no image').toString('base64')]) assert.ok(decodeImage(bad).error, String(bad));
  assert.ok(decodeImage(Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)]).toString('base64')).error);
});

test('withAttachments adds paths and leaves plain prompts untouched', () => {
  assert.equal(withAttachments('hello', []), 'hello');
  assert.equal(withAttachments('hello', undefined), 'hello');
  const one = withAttachments('What is this?', ['/p/a.jpg']);
  assert.match(one, /^What is this\?/);
  assert.match(one, /a photo/);
  assert.match(one, /- \/p\/a\.jpg/);
  assert.match(withAttachments('x', ['/a.jpg', '/b.png']), /2 photos/);
});

test('attachments are stored in the project, git-ignored, and pruned after a day', async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), 'openglass-att-'));
  try {
    const saved = await saveAttachment(project, JPEG, '.jpg');
    assert.ok(saved.id && saved.file.startsWith(attachmentDir(project)));
    assert.deepEqual(await readFile(saved.file), JPEG);
    assert.equal(await readFile(path.join(attachmentDir(project), '.gitignore'), 'utf8'), '*\n');
    assert.equal((await stat(saved.file)).mode & 0o077, 0);
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    await utimes(saved.file, old, old);
    assert.equal(await pruneAttachments(attachmentDir(project)), 0);
    assert.deepEqual(await readdir(attachmentDir(project)), ['.gitignore']);
  } finally { await rm(project, { recursive: true, force: true }); }
});

test('gateway flow: upload, attach to a task and a follow-up, reject misuse', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'openglass-att-srv-'));
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const base = `http://127.0.0.1:${port}`;
  await writeFile(path.join(dir, 'config.json'), JSON.stringify({ workspace: dir, agents: [{ id: 'mock', name: 'Test', command: process.execPath, args: ['-e', "process.stdin.on('data', x => process.stdout.write('GOT:'+x))"], input: 'stdin' }] }));
  const server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: port, OPENGLASS_CONFIG: path.join(dir, 'config.json'), OPENGLASS_DATA_DIR: path.join(dir, 'data') }, stdio: 'ignore' });
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
  try {
    let ready = false;
    for (let i = 0; i < 80; i++) { try { await fetch(base + '/api/state'); ready = true; break; } catch { await delay(50); } }
    assert.ok(ready);
    // misuse
    assert.equal((await post('/api/attachments', { data: Buffer.from('<?php system($_GET[1]);').toString('base64') })).status, 400);
    assert.equal((await post('/api/attachments', { data: JPEG.toString('base64'), projectId: 'nope' })).status, 400);
    assert.equal((await fetch(base + '/api/attachments', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ data: JPEG.toString('base64') }) })).status, 403);
    assert.equal((await post('/api/tasks', { agentId: 'mock', prompt: 'x', attachments: ['00000000-0000-0000-0000-000000000000'] })).status, 400);
    assert.equal((await post('/api/tasks', { agentId: 'mock', prompt: 'x', attachments: 'nope' })).status, 400);
    // happy path
    const up = await post('/api/attachments', { data: JPEG.toString('base64') });
    assert.equal(up.status, 201);
    const { id } = await up.json();
    const created = await post('/api/tasks', { agentId: 'mock', prompt: 'What is this?', attachments: [id] });
    assert.equal(created.status, 201);
    let task;
    for (let i = 0; i < 80; i++) { task = (await (await fetch(base + '/api/state')).json()).tasks[0]; if (task.status !== 'running') break; await delay(50); }
    assert.equal(task.status, 'completed');
    assert.match(task.output, /What is this\?/);
    assert.match(task.output, /attachments[\\/][0-9a-f-]{36}\.jpg/);
    assert.equal(task.prompt, 'What is this?', 'the stored prompt stays the user\'s own text');
    assert.equal((await readdir(path.join(dir, '.openglass', 'attachments'))).filter(n => n.endsWith('.jpg')).length, 1);
    // an attachment can be used only once
    assert.equal((await post('/api/tasks', { agentId: 'mock', prompt: 'again', attachments: [id] })).status, 400);
    // more than four per prompt
    assert.equal((await post('/api/tasks', { agentId: 'mock', prompt: 'x', attachments: ['a', 'b', 'c', 'd', 'e'] })).status, 400);
  } finally { server.kill(); await rm(dir, { recursive: true, force: true }); }
});

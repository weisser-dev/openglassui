import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../public/photos.js', import.meta.url), 'utf8'), context);
const { fitSize, toJpegBase64, createPhotoStore } = context.WearablePhotos;

test('fitSize shrinks large pictures and never enlarges small ones', () => {
  assert.deepEqual({ ...fitSize(4000, 3000) }, { width: 1600, height: 1200 });
  assert.deepEqual({ ...fitSize(3000, 4000) }, { width: 1200, height: 1600 });
  assert.deepEqual({ ...fitSize(640, 480) }, { width: 640, height: 480 });
  assert.equal(fitSize(0, 10), null);
});

test('photo store keeps up to four ids per composer and clears on success', () => {
  const store = createPhotoStore();
  for (const id of ['a', 'b', 'c', 'd']) assert.equal(store.add('new:x', id), true);
  assert.equal(store.add('new:x', 'e'), false);
  assert.equal(store.count('new:x'), 4);
  assert.equal(store.payload('new:x').attachments.join(','), 'a,b,c,d');
  assert.deepEqual({ ...store.payload('other') }, {});
  store.clear('new:x');
  assert.equal(store.count('new:x'), 0);
});

test('toJpegBase64 re-encodes through a canvas and rejects unsupported browsers', async () => {
  const drawn = [];
  const canvas = { getContext: () => ({ drawImage: (...a) => drawn.push(a) }), toDataURL: (type, q) => `data:${type};base64,QUJD` };
  const document = { createElement: () => canvas };
  let closed = false;
  const bitmap = { width: 3200, height: 1600, close: () => { closed = true; } };
  assert.equal(await toJpegBase64({}, { createImageBitmap: async () => bitmap, document }), 'QUJD');
  assert.equal(canvas.width, 1600);
  assert.equal(canvas.height, 800);
  assert.equal(closed, true);
  await assert.rejects(toJpegBase64({}, {}), /not supported/);
  await assert.rejects(toJpegBase64({}, { createImageBitmap: async () => bitmap, document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/png;base64,AA' }) } }), /converted/);
});

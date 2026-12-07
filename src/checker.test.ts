import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

interface CheckerCore {
  DEFAULT_RULES: {
    aspectRatio: string;
    minWidth: number;
    minHeight: number;
    minDuration: number;
    maxDuration: number;
    maxSizeMb: number;
    requireAudio: boolean;
  };
  VISUAL_ITEMS: ReadonlyArray<{ id: string; shortLabel: string }>;
  sanitizeRules: (raw: unknown) => CheckerCore['DEFAULT_RULES'];
  computeAspectInfo: (w: number, h: number) => { ratio: number; label: string; isVertical: boolean };
  matchesTargetAspect: (w: number, h: number, target: string) => boolean;
  formatDuration: (s: number) => string;
  formatTimestamp: (s: number) => string;
  formatSizeMb: (bytes: number) => string;
  formatAudioLabel: (hasAudio: boolean | null) => string;
  evaluateInspection: (
    meta: {
      fileName: string;
      sizeBytes: number;
      duration: number;
      width: number;
      height: number;
      hasAudio: boolean | null;
    } | null,
    rules: unknown,
    visualChecks: Record<string, boolean>,
  ) => {
    status: 'waiting' | 'pass' | 'fail';
    aspectInfo: { ratio: number; label: string; isVertical: boolean };
    autoChecks: Array<{
      id: string;
      label: string;
      ruleText: string;
      actualText: string;
      state: 'waiting' | 'pass' | 'fail';
      reason: string | null;
    }>;
    tickedCount: number;
    totalVisual: number;
    missingVisual: string[];
    reasons: string[];
  };
  buildCopyLine: (
    meta: {
      fileName: string;
      sizeBytes: number;
      duration: number;
      width: number;
      height: number;
      hasAudio: boolean | null;
    } | null,
    evaluation: ReturnType<CheckerCore['evaluateInspection']>,
  ) => string;
  inspectMp4MoovBytes: (bytes: Uint8Array) => { hasAudio: boolean; hasVideo: boolean; source: string } | null;
  inspectWebmHeaderBytes: (bytes: Uint8Array) => { hasAudio: boolean; hasVideo: boolean; source: string } | null;
}

const htmlPath = path.resolve(process.cwd(), 'index.html');
const htmlSource = fs.readFileSync(htmlPath, 'utf8');

function loadCoreFromIndexHtml(): CheckerCore {
  const match = htmlSource.match(/<script id="checker-core">([\s\S]*?)<\/script>/);
  assert.ok(match, 'index.html must contain <script id="checker-core">');
  const sandbox: { globalThis?: Record<string, unknown>; VideoCheckerCore?: CheckerCore } = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(match[1], sandbox);
  assert.ok(sandbox.VideoCheckerCore, 'VideoCheckerCore must be attached to globalThis');
  return sandbox.VideoCheckerCore;
}

const Core = loadCoreFromIndexHtml();

const ALL_VISUAL_TICKED: Record<string, boolean> = {
  subtitles: true,
  price: true,
  shopName: true,
  privacy: true,
  noRepeatComplaint: true,
};

test('index.html is genuinely self-contained with zero external assets or network APIs', () => {
  assert.equal(/<script[^>]+src=/i.test(htmlSource), false, 'Must not load external scripts');
  assert.equal(/<link[^>]+rel=["']stylesheet["']/i.test(htmlSource), false, 'Must not load external stylesheets');
  assert.equal(/\bfetch\s*\(/i.test(htmlSource), false, 'Must not call fetch()');
  assert.equal(/\bXMLHttpRequest\b/i.test(htmlSource), false, 'Must not use XMLHttpRequest');
  assert.equal(/https?:\/\//i.test(htmlSource), false, 'Must not reference external HTTP URLs');
  assert.match(htmlSource, /<input[^>]+type="file"[^>]+class="tap-file-input"/, 'Must have transparent file input');
});

test('default rules match specification and sanitizeRules handles malformed input', () => {
  assert.deepEqual(
    { ...Core.DEFAULT_RULES },
    {
      aspectRatio: '9:16',
      minWidth: 1080,
      minHeight: 1920,
      minDuration: 8,
      maxDuration: 60,
      maxSizeMb: 100,
      requireAudio: true,
    },
  );

  const sanitized = Core.sanitizeRules({
    aspectRatio: 'invalid',
    minWidth: -10,
    minHeight: 'NaN',
    minDuration: 30,
    maxDuration: 10,
    maxSizeMb: 0,
    requireAudio: 'yes',
  });
  assert.equal(sanitized.aspectRatio, '9:16');
  assert.equal(sanitized.minWidth, 1);
  assert.equal(sanitized.minHeight, 1920);
  assert.equal(sanitized.minDuration, 30);
  assert.equal(sanitized.maxDuration, 30);
  assert.equal(sanitized.maxSizeMb, 1);
  assert.equal(sanitized.requireAudio, true);
});

test('aspect ratio detection and matching work accurately', () => {
  assert.equal(Core.computeAspectInfo(1080, 1920).label, '9:16');
  assert.equal(Core.computeAspectInfo(720, 1280).label, '9:16');
  assert.equal(Core.computeAspectInfo(1920, 1080).label, '16:9');
  assert.equal(Core.computeAspectInfo(1080, 1080).label, '1:1');
  assert.equal(Core.matchesTargetAspect(1080, 1920, '9:16'), true);
  assert.equal(Core.matchesTargetAspect(1080, 1918, '9:16'), true);
  assert.equal(Core.matchesTargetAspect(1920, 1080, '9:16'), false);
  assert.equal(Core.matchesTargetAspect(640, 360, 'any'), true);
});

test('evaluateInspection passes only when all automatic rules AND all 5 visual boxes pass', () => {
  const goodMeta = {
    fileName: 'banh-gio-ba-thuy-tet.mp4',
    sizeBytes: 12 * 1024 * 1024,
    duration: 15.2,
    width: 1080,
    height: 1920,
    hasAudio: true,
  };

  // Waiting when no file
  const waiting = Core.evaluateInspection(null, Core.DEFAULT_RULES, {});
  assert.equal(waiting.status, 'waiting');

  // Auto rules pass, but visual boxes unticked -> CHƯA ĐẠT
  const missingVisual = Core.evaluateInspection(goodMeta, Core.DEFAULT_RULES, {
    subtitles: true,
    price: true,
    shopName: true,
    privacy: true,
    noRepeatComplaint: false,
  });
  assert.equal(missingVisual.status, 'fail');
  assert.equal(missingVisual.tickedCount, 4);
  assert.equal(missingVisual.reasons.length, 1);
  assert.match(missingVisual.reasons[0], /Không lặp lỗi lần trước/);

  // Everything passes -> ĐẠT
  const passed = Core.evaluateInspection(goodMeta, Core.DEFAULT_RULES, ALL_VISUAL_TICKED);
  assert.equal(passed.status, 'pass');
  assert.equal(passed.reasons.length, 0);

  const copyLine = Core.buildCopyLine(goodMeta, passed);
  assert.equal(
    copyLine,
    'KIỂM VIDEO · banh-gio-ba-thuy-tet.mp4 · 15.2s · 9:16 · 1080x1920 · Có âm thanh · ĐẠT · Đủ tiêu chuẩn kỹ thuật và tự rà soát',
  );
});

test('evaluateInspection catches every automatic rule failure and builds 1-line CHƯA ĐẠT report', () => {
  const badMeta = {
    fileName: 'nhap-ngang.webm',
    sizeBytes: 105 * 1024 * 1024,
    duration: 4.5,
    width: 640,
    height: 360,
    hasAudio: false,
  };

  const result = Core.evaluateInspection(badMeta, Core.DEFAULT_RULES, ALL_VISUAL_TICKED);
  assert.equal(result.status, 'fail');
  assert.equal(result.reasons.length, 5);

  const line = Core.buildCopyLine(badMeta, result);
  assert.match(line, /^KIỂM VIDEO · nhap-ngang\.webm · 4\.5s · 16:9 · 640x360 · Không âm thanh · CHƯA ĐẠT · /);
  assert.match(line, /16:9/);
  assert.match(line, /640×360/);
  assert.match(line, /4\.5s/);
  assert.match(line, /105\.0 MB/);
  assert.match(line, /không có âm thanh/i);

  // Relaxed custom rules allow it to pass
  const customRules = {
    aspectRatio: '16:9',
    minWidth: 640,
    minHeight: 360,
    minDuration: 3,
    maxDuration: 60,
    maxSizeMb: 200,
    requireAudio: false,
  };
  const passedCustom = Core.evaluateInspection(badMeta, customRules, ALL_VISUAL_TICKED);
  assert.equal(passedCustom.status, 'pass');
});

test('MP4 moov box parser accurately distinguishes tracks with and without audio', () => {
  function makeBox(type: string, payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(8 + payload.length);
    const len = out.length;
    out[0] = (len >>> 24) & 0xff;
    out[1] = (len >>> 16) & 0xff;
    out[2] = (len >>> 8) & 0xff;
    out[3] = len & 0xff;
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(payload, 8);
    return out;
  }

  function makeHdlr(handler: string): Uint8Array {
    const payload = new Uint8Array(12);
    for (let i = 0; i < 4; i++) payload[8 + i] = handler.charCodeAt(i);
    return makeBox('hdlr', payload);
  }

  function concat(...arrays: Uint8Array[]): Uint8Array {
    const total = arrays.reduce((s, a) => s + a.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const a of arrays) {
      out.set(a, off);
      off += a.length;
    }
    return out;
  }

  const videoTrack = makeBox('trak', makeBox('mdia', makeHdlr('vide')));
  const audioTrack = makeBox('trak', makeBox('mdia', makeHdlr('soun')));

  const moovWithAudio = makeBox('moov', concat(videoTrack, audioTrack));
  const moovSilent = makeBox('moov', videoTrack);

  assert.deepEqual(
    { ...Core.inspectMp4MoovBytes(moovWithAudio) },
    {
      hasAudio: true,
      hasVideo: true,
      source: 'mp4-moov',
    },
  );
  assert.deepEqual(
    { ...Core.inspectMp4MoovBytes(moovSilent) },
    {
      hasAudio: false,
      hasVideo: true,
      source: 'mp4-moov',
    },
  );
});

test('WebM EBML header parser accurately distinguishes tracks with and without audio', () => {
  // Minimal EBML + Segment + Tracks + TrackEntry(TrackType=1) [+ TrackEntry(TrackType=2)]
  const ebmlHeader = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80]); // size 0
  const videoEntry = new Uint8Array([0xae, 0x83, 0x83, 0x81, 0x01]); // TrackEntry(3): TrackType(1)=1
  const audioEntry = new Uint8Array([0xae, 0x83, 0x83, 0x81, 0x02]); // TrackEntry(3): TrackType(1)=2

  const tracksWithAudio = new Uint8Array([
    0x16, 0x54, 0xae, 0x6b,
    0x80 | (videoEntry.length + audioEntry.length),
    ...videoEntry,
    ...audioEntry,
  ]);
  const segWithAudio = new Uint8Array([
    ...ebmlHeader,
    0x18, 0x53, 0x80, 0x67,
    0x80 | tracksWithAudio.length,
    ...tracksWithAudio,
  ]);

  const tracksSilent = new Uint8Array([
    0x16, 0x54, 0xae, 0x6b,
    0x80 | videoEntry.length,
    ...videoEntry,
  ]);
  const segSilent = new Uint8Array([
    ...ebmlHeader,
    0x18, 0x53, 0x80, 0x67,
    0x80 | tracksSilent.length,
    ...tracksSilent,
  ]);

  assert.deepEqual(
    { ...Core.inspectWebmHeaderBytes(segWithAudio) },
    {
      hasAudio: true,
      hasVideo: true,
      source: 'webm-tracks',
    },
  );
  assert.deepEqual(
    { ...Core.inspectWebmHeaderBytes(segSilent) },
    {
      hasAudio: false,
      hasVideo: true,
      source: 'webm-tracks',
    },
  );
});

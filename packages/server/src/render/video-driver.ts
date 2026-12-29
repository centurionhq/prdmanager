/**
 * Runs *inside* the sandbox (WO-1097): drives the headless shell over its debugging pipe, puts every animation
 * of the page at the instant of each frame, and feeds the pictures to ffmpeg. The page is hostile; this script
 * is ours, and only the video leaves. Exit codes: 3, longer than the maximum; 4, nothing moves.
 */
export const VIDEO = { width: 1280, height: 720, fps: 30, maxSeconds: 30 } as const;
export const VIDEO_EXIT = { tooLong: 3, noAnimation: 4 } as const;

const SEEK = `(at) => {
  for (const one of document.getAnimations()) { one.pause(); one.currentTime = at; }
  for (const svg of document.querySelectorAll('svg')) { svg.pauseAnimations(); svg.setCurrentTime(at / 1000); }
}`;

/** Milliseconds of one run: what repeats forever counts once. */
const LENGTH = `(() => {
  const seconds = (value) => {
    const found = /^\\s*(\\d+(?:\\.\\d+)?)(ms|s|min)?\\s*$/.exec(value || '');
    return found ? Number(found[1]) * (found[2] === 'ms' ? 0.001 : found[2] === 'min' ? 60 : 1) : 0;
  };
  let length = 0;
  for (const one of document.getAnimations()) {
    const { delay, duration, iterations } = one.effect.getComputedTiming();
    length = Math.max(length, (delay || 0) + (Number(duration) || 0) * (iterations === Infinity ? 1 : iterations));
  }
  for (const at of document.querySelectorAll('animate, animateTransform, animateMotion, set')) {
    const times = Math.max(1, Number(at.getAttribute('repeatCount')) || 1);
    length = Math.max(length, (seconds(at.getAttribute('begin')) + seconds(at.getAttribute('dur')) * times) * 1000);
  }
  return length;
})()`;

export const VIDEO_DRIVER = `
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const [browser, ffmpeg] = process.argv.slice(2);
const VIDEO = ${JSON.stringify(VIDEO)};

const chrome = spawn(browser, ['--headless', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-device-scale-factor=1', '--user-data-dir=/tmp/profile', '--remote-debugging-pipe', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const waiting = new Map();
let last = 0;
let received = [];
chrome.stdio[4].on('data', (chunk) => {
  let from = 0;
  for (let end = chunk.indexOf(0, from); end >= 0; end = chunk.indexOf(0, from)) {
    received.push(chunk.subarray(from, end));
    const message = JSON.parse(Buffer.concat(received).toString('utf8'));
    received = [];
    from = end + 1;
    const answer = waiting.get(message.id);
    if (!answer) continue;
    waiting.delete(message.id);
    if (message.error) answer.reject(new Error(message.error.message));
    else answer.resolve(message.result);
  }
  received.push(chunk.subarray(from));
});
chrome.on('exit', () => process.exit(1));
const call = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    last += 1;
    waiting.set(last, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id: last, method, params, sessionId }) + '\\0');
  });
const quit = (code) => {
  chrome.removeAllListeners('exit');
  chrome.kill('SIGKILL');
  process.exit(code);
};

(async () => {
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => call(method, params, sessionId);
  const evaluate = async (expression) => (await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  await page('Emulation.setDeviceMetricsOverride', { width: VIDEO.width, height: VIDEO.height, deviceScaleFactor: 1, mobile: false });
  await page('Page.navigate', { url: 'file:///in/page.html' });
  await evaluate("new Promise((done) => { const wait = () => location.protocol === 'file:' && document.readyState === 'complete' ? done() : setTimeout(wait, 20); wait(); })");
  const length = await evaluate(${JSON.stringify(LENGTH)});
  if (!(length > 0)) quit(${VIDEO_EXIT.noAnimation});
  if (length > VIDEO.maxSeconds * 1000) quit(${VIDEO_EXIT.tooLong});

  const encoder = spawn(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(VIDEO.fps), '-i', 'pipe:0', '-an', '-c:v', 'libvpx', '-b:v', '2M', '-deadline', 'realtime', '-cpu-used', '4', '/out/video.webm'], { stdio: ['pipe', 'ignore', 'ignore'] });
  const encoded = once(encoder, 'exit');
  const frames = Math.max(1, Math.ceil((length / 1000) * VIDEO.fps));
  for (let frame = 0; frame < frames; frame += 1) {
    await evaluate('(' + ${JSON.stringify(SEEK)} + ')(' + (frame * 1000) / VIDEO.fps + ')');
    const { data } = await page('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
    if (!encoder.stdin.write(Buffer.from(data, 'base64'))) await once(encoder.stdin, 'drain');
  }
  encoder.stdin.end();
  const [code] = await encoded;
  quit(code === 0 ? 0 : 1);
})().catch(() => quit(1));
`;

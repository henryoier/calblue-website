import { offThread, testAsync } from "./runner.js";

// The test page's own tools. offThread is what a test puts around a wait for work the browser
// does away from the page's own thread (runner.js says why).

testAsync("[runner] offThread hands back the promise it was given, with its answer or its refusal", async (t) => {
  const given = Promise.resolve(7);
  t.equal(offThread(given), given);
  t.equal(await offThread(Promise.resolve("a picture")), "a picture");
  let refused = "";
  try { await offThread(Promise.reject(new Error("no picture"))); } catch (error) { refused = error.message; }
  t.equal(refused, "no picture");
});

testAsync("[runner] while offThread waits, the page's other tasks still get their turn", async (t) => {
  let release;
  const waited = offThread(new Promise((resolve) => { release = resolve; }));
  const other = new MessageChannel();
  const arrived = new Promise((resolve) => { other.port1.onmessage = () => resolve("arrived"); });
  other.port2.postMessage(0);
  t.equal(await arrived, "arrived");
  other.port1.close();
  release("done");
  t.equal(await waited, "done");
});

// A picture the browser needs a while to decode: 1200 by 1200 pixels of noise, as a PNG file.
function slowPicture() {
  const canvas = document.createElement("canvas");
  canvas.width = 1200; canvas.height = 1200;
  const context = canvas.getContext("2d");
  const data = context.createImageData(1200, 1200);
  let seed = 2463534242;
  for (let at = 0; at < data.data.length; at += 1) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    data.data[at] = at % 4 === 3 ? 255 : seed & 255;
  }
  context.putImageData(data, 0, 0);
  return new Promise((resolve) => { canvas.toBlob(resolve, "image/png"); });
}
const canDecode = (() => {
  try { return typeof createImageBitmap === "function" && Boolean(document.createElement("canvas").getContext("2d")); } catch { return false; }
})();

// In the headless run this is the test that fails the whole page when offThread does not hold
// the clock: without it the clock runs out during the decode, and the page never reports.
testAsync("[runner] offThread waits for a picture that takes the browser a while to decode, and timers run again afterwards", async (t) => {
  if (!canDecode) return;   // no canvas here
  const bitmap = await offThread(createImageBitmap(await slowPicture()));
  t.equal(`${bitmap.width}x${bitmap.height}`, "1200x1200");
  bitmap.close();
  const before = performance.now();
  await new Promise((resolve) => setTimeout(resolve, 20));
  t.assert(performance.now() - before >= 19, `a timer set afterwards takes its time: ${performance.now() - before} ms`);
});

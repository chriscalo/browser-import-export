import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import framework from "../index.js";

const { module, define, require } = framework;

async function fixture(t, source) {
  const dir = await mkdtemp(join(tmpdir(), "browser-import-export-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "fixture.mjs");
  await writeFile(path, source);
  return pathToFileURL(path).href;
}

test("import and export share a promise and preserve the debug record", async () => {
  const pending = module.import("original");
  const record = module.debug().original;
  assert.deepEqual(Reflect.ownKeys(record).sort(), ["data", "isResolved", "resolve"]);
  assert.equal(record.data, pending);
  assert.equal(typeof record.resolve, "function");
  assert.equal(record.isResolved, false);
  module.export("original", 42);
  assert.equal(record.isResolved, true);
  assert.equal(module.import("original"), pending);
  assert.equal(await pending, 42);
});

test("define and require still support callbacks with and without dependencies", async () => {
  await define("answer", async () => 42);
  await define("double", ["answer"], value => value * 2);
  await require(["double", "answer"], (...values) => {
    assert.deepEqual(values, [84, 42]);
  });
  let called = false;
  await require(() => { called = true; });
  assert.equal(called, true);
  await assert.rejects(define("invalid", null), /callback is not a function/);
  await assert.rejects(require([1], () => {}), /Array of strings/);
});

test("importmap registers the original ES module namespace", async t => {
  const url = await fixture(t, "export default 42; export const label = 'hello';");
  const loading = module.importmap({ single: url });
  assert.ok(loading instanceof Promise);
  await loading;
  assert.equal(module.debug().single.isResolved, true);
  assert.equal(await module.import("single"), await import(url));
  await module.importmap({});
});

test("modules start in parallel and satisfy earlier import, define and require calls", { timeout: 5000 }, async t => {
  const frameworkUrl = new URL("../index.js", import.meta.url).href;
  // A sequential loader would block on the first module forever.
  const first = await fixture(t, `
    import framework from "${frameworkUrl}";
    const second = await framework.module.import("second");
    export const value = second.value + 1;
  `);
  const second = await fixture(t, "export const value = 20;");
  const pending = module.import("first");
  const defined = define("sum", ["first", "second"], (a, b) => a.value + b.value);
  let result;
  const required = require(["sum", "second"], (sum, b) => {
    result = [sum, b.value];
  });
  await Promise.all([module.importmap({ first, second }), defined, required]);
  assert.equal((await pending).value, 21);
  assert.deepEqual(result, [41, 20]);
});

test("validation rejects invalid maps and URLs before starting any imports", () => {
  for (const map of [null, undefined, [], 1, true, "url", () => {}, new Date(), new Map()]) {
    assert.throws(() => module.importmap(map), /plain object/);
  }
  for (const invalid of [null, undefined, 1, false, {}, [], "", "   "]) {
    assert.throws(() => module.importmap({ untouched: "./unused.mjs", invalid }), /invalid.*non-empty string/);
  }
  assert.equal(module.debug().untouched, undefined);
});

test("plain dictionaries can map names inherited from Object.prototype", async t => {
  const url = await fixture(t, "export const value = 1;");
  const map = Object.create(null);
  map.__proto__ = map.constructor = url;
  await module.importmap(map);
  assert.equal((await module.import("__proto__")).value, 1);
  assert.equal((await module.import("constructor")).value, 1);
  assert.equal(Object.getPrototypeOf(module.debug()), Object.prototype);
});

test("failed imports reject both promises without blocking other modules", { timeout: 5000 }, async t => {
  const good = await fixture(t, "export default true;");
  const pending = module.import("missing");
  const loading = module.importmap({ missing: new URL("missing.mjs", good).href, good });
  const [batch, individual] = await Promise.allSettled([loading, pending]);
  assert.equal(batch.status, "rejected");
  assert.equal(individual.status, "rejected");
  assert.equal(batch.reason, individual.reason);
  assert.equal(module.debug().missing.isResolved, false);
  assert.equal((await module.import("good")).default, true);
});

test("a caller can handle only the named rejection", { timeout: 5000 }, async () => {
  module.importmap({ namedOnly: "https://[" });
  await assert.rejects(module.import("namedOnly"));
});

test("a caller can handle only the batch rejection", async () => {
  await assert.rejects(module.importmap({ batchOnly: "https://[" }));
});

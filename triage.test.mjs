import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createApp } from "./server.mjs";

const server = createApp();
let baseUrl;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await once(server, "close");
});

async function triage(body) {
  const response = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return { statusCode: response.status, body: await response.json() };
}

test("valid input returns a topic and draft", async () => {
  const result = await triage(JSON.stringify({ text: "Когда будет доставка?" }));
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.status, "ready");
  assert.equal(result.body.topic, "delivery");
  assert.ok(result.body.draft.trim());
});

test("empty, missing, non-string and malformed input are rejected", async () => {
  for (const body of [
    JSON.stringify({ text: "  " }),
    JSON.stringify({}),
    JSON.stringify({ text: 42 }),
    "{broken",
  ]) {
    assert.deepEqual(await triage(body), {
      statusCode: 400,
      body: { status: "invalid_input" },
    });
  }
});

test("model failures always require manual review without a draft", async () => {
  for (const marker of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    assert.deepEqual(await triage(JSON.stringify({ text: marker })), {
      statusCode: 200,
      body: { status: "manual_review", topic: null, draft: null },
    });
  }
});

test("model timeout returns manual review within the 300 ms limit", async () => {
  const started = performance.now();
  assert.deepEqual(await triage(JSON.stringify({ text: "[timeout]" })), {
    statusCode: 200,
    body: { status: "manual_review", topic: null, draft: null },
  });
  assert.ok(performance.now() - started < 700);
});

test("page clears an earlier draft when manual review is needed", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);

  const elements = new Map(
    ["#message", "button", "#status", "#answer", "#topic", "#draft"]
      .map((key) => [key, { value: "", textContent: "", hidden: true, disabled: false }]),
  );
  let submit;
  const form = {
    querySelector: (key) => elements.get(key),
    addEventListener: (_, handler) => { submit = handler; },
  };
  const responses = [
    { status: "ready", topic: "delivery", draft: "Старый черновик" },
    { status: "manual_review", topic: null, draft: null },
  ];
  runInNewContext(script, {
    document: { querySelector: (key) => key === "form" ? form : elements.get(key) },
    fetch: async () => ({ ok: true, json: async () => responses.shift() }),
  });

  elements.get("#message").value = "Заявка";
  await submit({ preventDefault() {} });
  assert.equal(elements.get("#draft").textContent, "Старый черновик");
  assert.equal(elements.get("#answer").hidden, false);

  await submit({ preventDefault() {} });
  assert.equal(elements.get("#draft").textContent, "");
  assert.equal(elements.get("#topic").textContent, "");
  assert.equal(elements.get("#answer").hidden, true);
  assert.match(elements.get("#status").textContent, /вручную/);
});

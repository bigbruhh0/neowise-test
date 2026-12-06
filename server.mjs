import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const topics = new Set(["delivery", "pricing", "other"]);
const manualReview = { status: "manual_review", topic: null, draft: null };

function sendManualReview(response, reason) {
  response.setHeader("X-Triage-Failure", reason);
  return json(response, 200, manualReview);
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function handleTriage(request, response) {
  let input;
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return json(response, 400, { status: "invalid_input" });
  }

  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof input.text !== "string" || !input.text.trim()) {
    return json(response, 400, { status: "invalid_input" });
  }

  const controller = new AbortController();
  let timeout;
  let timedOut = false;
  let raw;
  try {
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("Model timeout"));
      }, 300);
    });
    raw = await Promise.race([classify(input.text, { signal: controller.signal }), deadline]);
  } catch {
    return sendManualReview(response, timedOut ? "timeout" : "model_error");
  } finally {
    clearTimeout(timeout);
  }

  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    return sendManualReview(response, "invalid_json");
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return sendManualReview(response, "invalid_response");
  }
  if (!topics.has(result.topic)) {
    return sendManualReview(response, "invalid_topic");
  }
  if (typeof result.draft !== "string" || !result.draft.trim()) {
    return sendManualReview(response, "empty_draft");
  }
  return json(response, 200, { status: "ready", topic: result.topic, draft: result.draft });
}

export function createApp() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      if (!response.headersSent) json(response, 500, { status: "server_error" });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  createApp().listen(Number(process.env.PORT || 3000), "127.0.0.1");
}

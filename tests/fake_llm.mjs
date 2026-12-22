// TEST-ONLY OpenAI-compatible endpoint so the Omega Triage agent path runs without a key.
import http from "node:http";
const port = Number(process.argv[2] || 8799);
http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
    const body = JSON.parse(b || "{}"); const user = JSON.stringify(body.messages || []);
    const decision = /aws_db_instance/.test(user) ? "AUTOFIX" : "AUTOFIX"; // deliberately loose: policy must tighten RDS
    const content = JSON.stringify({ decision, reason: "test stub", questions: [] });
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "x", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    }
  });
}).listen(port, "127.0.0.1", () => console.log("fake llm on", port));

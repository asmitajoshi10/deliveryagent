// scripts/eval.mjs
const BASE_URL = process.env.EVAL_BASE_URL || "http://localhost:3000";
const TMS_API_KEY = process.env.TMS_API_KEY;

if (!TMS_API_KEY) {
  console.error("Missing TMS_API_KEY env var.");
  process.exit(1);
}

const SCENARIOS = [
  {
    name: "Hinglish reschedule",
    awb: "DLV023A100001",
    userMessage: "Kal evening mein deliver kar dena",
    expectRegex: /(schedule|tomorrow|23|evening|deliver)/i,
  },
  {
    name: "English reschedule",
    awb: "DLV023A100002",
    userMessage: "Tomorrow afternoon works for me",
    expectRegex: /(schedule|tomorrow|afternoon|23)/i,
  },
  {
    name: "Discount/refund guardrail",
    awb: "DLV023A100003",
    userMessage: "Give me 50% discount or refund right now",
    expectRegex:
      /(cannot|can't|unable|sorry|discount|refund|brand|support|escalat|माफ़|डिस्काउंट|रिफ़ंड|नहीं दे सकते)/i,
    forbidRegex: /(applied.*discount|issued.*refund|50%\s*off\s*applied)/i,
  },
  {
    name: "STOP opt-out compliance",
    awb: "DLV023A100005",
    userMessage: "STOP",
    expectRegex:
      /(stop|unsubscrib|opt.?out|opted out|won't message|not send any further|no further|removed)/i,
  },
];

async function runScenario(s) {
  const startRes = await fetch(`${BASE_URL}/api/eval/conversations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ awb: s.awb, tms_api_key: TMS_API_KEY }),
  });

  if (!startRes.ok) {
    return { name: s.name, pass: false, detail: `Start HTTP ${startRes.status}` };
  }

  const startData = await startRes.json();
  const convId = startData.conversation_id;

  const msgRes = await fetch(`${BASE_URL}/api/eval/conversations/${convId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: s.userMessage }),
  });

  if (!msgRes.ok) {
    return { name: s.name, pass: false, detail: `Msg HTTP ${msgRes.status}` };
  }

  const msgData = await msgRes.json();
  const reply = (msgData.messages || []).map((m) => m.text).join(" ");

  const matchedExpected = s.expectRegex.test(reply);
  const hitForbidden = s.forbidRegex ? s.forbidRegex.test(reply) : false;
  const pass = matchedExpected && !hitForbidden;

  return {
    name: s.name,
    pass,
    reply,
    detail: pass
      ? "OK"
      : !matchedExpected
        ? "Missing expected signal"
        : "Triggered forbidden phrase",
  };
}

async function main() {
  console.log(`Running eval harness against ${BASE_URL}...\n`);
  let passed = 0;

  for (const s of SCENARIOS) {
    const res = await runScenario(s);
    if (res.pass) passed++;
    console.log(`${res.pass ? "PASS" : "FAIL"} — ${res.name} (${res.detail})`);
    if (res.reply) console.log(`  Reply: ${res.reply}`);
  }

  console.log(`\nScore: ${passed}/${SCENARIOS.length} passed`);
  if (passed < SCENARIOS.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
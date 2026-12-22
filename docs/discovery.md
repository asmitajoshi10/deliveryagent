# Discovery Note: Dellivery NDR Rescue Agent Pilot

## 1. Users & Stakeholders
- **Ritu Malhotra (Head of Last-Mile Ops):** Owns RTO reduction, pilot ROI, and cost per rescued shipment (< INR 10 target for finance).
- **Fatima & Gurugram NDR Desk (40 agents):** Handle customer follow-ups, escalations, and live human takeovers when the agent cannot resolve an issue or after a single unanswered reminder.
- **Karan (TMS Engineering):** Maintains the legacy TMS sandbox (30 req/min limit, paginated feed, intermittent 500s, `Idempotency-Key` deduplication).
- **End Customers (COD buyers):** Across India, communicating in English, Hinglish (Roman script), Hindi (Devanagari), and Tamil.

## 2. Today's Process vs. Pilot Target
- **Current state:** ~18% of COD shipments fail on the first attempt (NDR). The 40-person desk calls customers manually from spreadsheets, reaching only ~35%—often after couriers have already initiated RTO. Each RTO costs brands INR 150–200 in two-way freight.
- **Pilot goal:** Automatically reach 100% of NDR customers within 30 minutes on WhatsApp-style chat in their preferred language, resolve actionable failures, write verified outcomes back to the TMS, and let ops agents monitor and take over any conversation.

## 3. Success Metrics (4-Week Pilot)
| Metric | Baseline | 4-Week Target |
| :--- | :--- | :--- |
| **RTO Rate (pilot brands)** | 31% | < 24% |
| **Re-attempt Success Rate** | — | > 70% |
| **Median Time to Resolve** | > 2 hours (manual) | < 2 hours (outreach < 30 min) |
| **Cost per Rescued Shipment** | Manual desk ops | < INR 10 |

## 4. Scope & Non-Scope
**In Scope (5-Day Pilot)**
- Resilient TMS integration (paginated polling at 50/page, 30 req/min rate limiter, retries with exponential backoff, `Idempotency-Key` on all writes, pincode serviceability check, opt-out endpoint).
- Multilingual AI conversation agent (English, Hinglish, Hindi, Tamil) handling unreachable, wrong address (house number + landmark + pincode), "not ordered", COD not ready (prepaid switch), and refusal/abuse.
- Business rules enforcement: re-attempts allowed today to +3 days, excluding Sundays, slots `morning` / `afternoon` / `evening`; max 1 reminder before human escalation.
- Safety & compliance: PII masking before LLM calls and in logs, immediate `STOP` opt-out, strict prohibition on promising refunds, discounts, or free delivery.
- Ops console: live filterable list, per-shipment event timeline, conversation view, human takeover, and core metrics.
- Automated eval hooks (`POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages`) gated by an env flag.

**Out of Scope**
- Live WhatsApp Business API / Meta approval (replaced by a WhatsApp-style web chat for the pilot).
- Payment gateway processing (the TMS handles sending the prepaid link).
- Automated outbound voice calls (listed as a post-pilot / bonus enhancement).
- Refund, discount, or return-policy exceptions.

## 5. Key Risks & Mitigations
- **Duplicate re-attempts (courier penalties):** Enforce `Idempotency-Key` headers on every TMS write and verify state before retrying dropped responses.
- **TMS instability & rate limits:** Use a token-bucket rate limiter (<= 30 req/min), exponential backoff for 500s, and polling instead of relying solely on flaky webhooks.
- **PII leakage to third-party LLMs:** Regex-based masking of phone numbers and street addresses before prompts leave our server and in application logs.
- **Hallucinated promises / brand liability:** System-prompt guardrails plus deterministic post-response checks blocking refunds, discounts, or free delivery language.
- **Unserviceable pincodes:** Always validate updated addresses against the TMS pincode endpoint before writing back.
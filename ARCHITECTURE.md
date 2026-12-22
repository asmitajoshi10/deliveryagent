# Architecture — Dellivery NDR Rescue

## System Overview

```mermaid
flowchart LR
    subgraph Client ["Ops Console (Next.js UI)"]
        UI["src/app/page.tsx\nMetrics, Filters, Chat Thread, Timeline"]
    end

    subgraph API ["Next.js API Routes (Vercel)"]
        OPS["/api/ops\nSync NDRs, Human Reply, Takeover, 1-Reminder"]
        EVAL_START["/api/eval/conversations\nCreate conversation"]
        EVAL_MSG["/api/eval/conversations/[id]/messages\nSend message & run agent"]
    end

    subgraph Core ["Core Services (src/lib/)"]
        AGENT["Multilingual AI Agent\n(Groq SDK + Tool Calling\n& Guardrails)"]
        TMS_CLIENT["Resilient TMS Client\nsrc/lib/tms.ts\n(Backoff Retries)"]
    end

    subgraph External ["External Services"]
        TMS["TMS Sandbox API\n(NDRs & Reschedule)"]
        GROQ["Groq LLM API"]
    end

    UI --> OPS
    EVAL_START --> TMS_CLIENT
    EVAL_MSG --> AGENT
    OPS --> TMS_CLIENT
    OPS --> AGENT
    AGENT --> GROQ
    AGENT --> TMS_CLIENT
    TMS_CLIENT --> TMS
```

## Key Flows

1. **NDR Sync & Conversation Start:** The Ops Console calls `/api/ops` to fetch live failed deliveries (`NdrEvent`) via `src/lib/tms.ts` using backoff retries, creates a tracked conversation, and logs `NDR_RECEIVED` and `CONVERSATION_STARTED`.
2. **Customer Reply & Guardrails:** Incoming messages (from the Ops Console simulator or `/api/eval/conversations/[id]/messages`) pass through safety guardrails before/during the Groq SDK agent call:
   - **`STOP` Opt-Out:** Immediately blocks further outbound messaging and marks the conversation as opted out.
   - **No-Discount / Refund Guardrail:** Politely declines discount/refund requests (including in regional languages) and redirects to rescheduling.
   - **Tool Calling:** Extracts preferred date/slot in English, Hinglish, Hindi, or Tamil, executes the reschedule action, and transitions status to `resolved`.
3. **Human Takeover & 1-Reminder Cap:** Ops agents can pause the AI, send manual replies, or trigger a follow-up reminder. The backend enforces a strict **1-reminder cap** per shipment to prevent customer spam.

## Data Model

### `NdrEvent` (from TMS Sandbox)
| Field | Description |
| :--- | :--- |
| `awb` | Unique Air Waybill / shipment identifier |
| `reason_code` | Failure reason code from TMS |
| `address.city`, `address.pincode` | Nested delivery destination details |
| `customer.name` | Customer name (with PII masking in logs/views) |
| `attempt_no` | Current delivery attempt count |
| `payment_mode`, `cod_amount` | Payment type (`COD` / `Prepaid`) and amount |

### Conversation & Timeline State
| Entity | Key Fields |
| :--- | :--- |
| **Conversation** | `id`, `awb`, `status` (`open`, `resolved`, `rto`, `opted_out`, `escalated`), `aiPaused` (human takeover flag), `reminderSent` (boolean enforcing 1-reminder cap), `messages[]` |
| **Timeline Event** | Ordered audit trail per shipment: `NDR_RECEIVED` → `CONVERSATION_STARTED` → `CUSTOMER_MESSAGE` → `TOOL_CALLED` → `RESOLVED` → `AGENT_REPLY` |

## API Endpoints

- `POST /api/ops` — Sync live NDRs, send human ops replies, toggle human takeover / resume AI, and send a single capped reminder.
- `POST /api/eval/conversations` — Eval hook (gated by `ENABLE_EVAL_HOOKS`) to initialize a test conversation for an AWB.
- `POST /api/eval/conversations/[id]/messages` — Eval hook to send a customer message and receive the agent's reply and status.

## Design Trade-offs

| Decision | Trade-off | Rationale |
| :--- | :--- | :--- |
| **In-memory state over external DB** | Data resets on cold starts / redeploys | Kept deployment zero-config on Vercel with no DB provisioning latency; next step is Postgres for durability. |
| **Groq SDK with tool calling** | Depends on third-party LLM availability | Delivers fast, low-latency multilingual responses (English, Hinglish, Hindi, Tamil) and structured reschedule tool calls. |
| **Backoff retries in `src/lib/tms.ts`** | Slightly slower failure on persistent outages | Shields the Ops Console and eval harness from transient TMS sandbox hiccups. |
| **Strict 1-reminder cap & `STOP` guardrails** | Reduces aggressive follow-up attempts | Prioritizes compliance and avoids spamming opted-out or unresponsive customers. |
| **Polling / manual "Sync Live NDRs"** | Not real-time push | Avoids webhook setup complexity against the read/write sandbox; next step is webhook-driven ingestion. |
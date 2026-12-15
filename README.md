# PesanSuara 🍜📞

**A voice ordering hotline for Indonesia's warung eateries — callers order by
phone in mixed Indonesian-English, interrupt and change their mind mid-sentence,
and the kitchen gets a ticket + SMS receipt. No app, no smartphone needed.**

Built for the Twilio Voice AI Hackathon (Track 1) with **Twilio Conversation
Relay**: Twilio handles the call, speech-to-text and text-to-speech; this server
exchanges JSON over a WebSocket and runs the ordering brain.

## Why it matters
Millions of small eateries take orders by phone/WhatsApp voice note. Callers
code-switch ("dua nasi ayam, eh one aja, tambah iced tea please") and correct
themselves constantly — exactly what rigid IVR menus fail at and what a
conversation agent handles naturally.

## Design: deterministic truth, LLM warmth
- `order-engine.js` — source of truth for menu, stock, quantities, totals.
  Handles corrections ("eh, satu aja" *replaces*), removals, out-of-stock,
  stock caps. Stock commits only on confirmation. A hallucinated price is
  architecturally impossible.
- Optional LLM (`OPENAI_API_KEY`) only *rephrases* replies; a guardrail rejects
  any rephrase that drops a number from the engine's reply.
- `server.js` — zero-framework Node: TwiML webhook (with Twilio signature
  validation), Conversation Relay WebSocket (`setup`/`prompt`/`interrupt`/
  `dtmf` → `text`/`end`), kitchen dashboard, SMS receipt via Twilio REST,
  and `/simulate` so anyone can try the identical dialogue without a phone.

## Run it
```bash
npm install
npm test            # dialogue engine tests
npm start           # http://localhost:8080  (dashboard + simulate box)
```
Try: `dua nasi ayam, eh nasi ayam satu aja, tambah es teh please` → `ya betul`.

## Connect a real number
1. Deploy anywhere with public HTTPS (set `PUBLIC_HOST=your.host`).
2. Twilio Console → your voice number → Voice webhook:
   `POST https://your.host/twiml`.
3. Set `TWILIO_AUTH_TOKEN` (signature validation) and optionally
   `TWILIO_ACCOUNT_SID` + `TWILIO_FROM` for SMS receipts. See `.env.example`.

## Demo script (video < 3 min)
0:00 live call, code-switched order with a mid-sentence correction →
out-of-stock item refused → confirm → ticket appears on dashboard → SMS receipt.

MIT licensed.

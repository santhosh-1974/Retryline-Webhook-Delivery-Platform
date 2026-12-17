# Build prompt

Put the six documents in a `docs/` folder of an empty repository, then paste everything below into your coding agent.

---

You are building Webhook Relay. Read all files in `docs/` completely before writing code.

**Order of authority:** 05 for data, 02 for behaviour and APIs, 01 for scope, 03 for flows, 04 for design, 06 for sequence. If documents conflict or something is missing, stop and ask me. Do not guess.

**How to work**
1. Build one phase of 06_EXECUTION_PLAN at a time. Start with phase 0.
2. Before each phase, list the files you will change and wait for my approval.
3. Write tests with the code. Run type check, lint and tests, and show me the real output,git push.
4. Never claim something works unless you ran it. Never skip, weaken or delete a test to make it pass.
5. No placeholder code, mock data in production paths, hardcoded secrets or unrequested features.
6. After each phase, explain the design decisions in plain language, list known gaps, and stop.

**Website rules (mandatory)**
- No purple gradients, pill-shaped buttons, emoji icons or em dashes.
- No fake reviews, metrics or customer counters.
- No vague hero text, AI-slop copy or AI-slop photos.
- No over-the-top scroll animation and no cursor animation.
- Use the exact tokens and copy in 04_UI_UX_BRIEF.

**Do not launch until** a custom domain with HTTPS is connected, a favicon is added, any "Made with AI" tag is removed, and privacy policy and terms and conditions pages are live without placeholders. If a step needs me (buying a domain, AWS account, contact email, legal review), tell me exactly what to do.

Before phase 0, tell me any contradictions or gaps you found in the documents.

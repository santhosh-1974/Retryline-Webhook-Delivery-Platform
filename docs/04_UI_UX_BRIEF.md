# 04. UI/UX Design Brief

## 1. Direction
A plain, precise tool for developers, like a shipment tracking record. The one memorable element is the **attempt timeline**: a vertical list of delivery attempts with time, result and wait before the next try. Everything else stays quiet.

## 2. Banned
- Purple or any decorative gradients
- Pill-shaped buttons, badges or inputs
- Emoji, including as icons
- Em dashes anywhere in the interface or copy
- Fake reviews, testimonials, logos, metrics or customer counters
- Vague hero text ("Supercharge your workflow")
- Scroll-triggered or over-the-top animation, parallax, cursor effects
- AI-generated or stock decorative photos, filler copy
- "Made with AI" or builder badges

## 3. Tokens
| Token | Value |
|---|---|
| ink (text) | #1A1D1F |
| muted | #5B6368 |
| surface | #FFFFFF |
| panel | #F3F5F5 |
| line | #D5DADC |
| accent | #0B6E5F |
| danger | #B3261E |
| warning | #7A5200 |

One light theme. Fonts: self-hosted IBM Plex Sans for interface and headings; self-hosted IBM Plex Mono only for IDs, code and payloads. Sizes: 14, 16, 20, 28, 40 px. Spacing: multiples of 4. Radius: 4 px maximum. No shadows except dialogs. Icons only if needed, from one outline set, always with a text label.

## 4. Layout
Public pages: left aligned, maximum width 1040 px. App: left sidebar (Overview, Endpoints, Events, Deliveries, API keys, Settings), content on the right. Below 768 px the sidebar becomes a menu button and tables become stacked rows.

## 5. Screens
**Landing**
- Headline: "Webhooks that retry when your customer's server is down"
- Text: "Send one API request. {APP_NAME} (Retryline) signs it, delivers it, retries failures and records every attempt."
- Buttons: "Create account", "Read the docs"
- Beside it: an attempt timeline labelled "Example", showing 503, 503, then 200.
- Below: a curl request, then three short sections: retries, signatures, delivery log. One section on limits: at least once delivery, 30 day retention, a student project with no uptime guarantee.
- Footer: Docs, Privacy, Terms, contact email.

**Docs:** quickstart, request format, signature verification with working Node.js code, retry schedule, ordering, duplicates.

**Auth:** one narrow column, visible labels, show password control, link to Terms and Privacy on signup.

**Overview:** counts from the database: accepted (events in 24 h), succeeded (deliveries completed in 24 h), retrying (current unfinished deliveries with attempt_count > 0, labelled "now"), and dead (deliveries completed as dead in 24 h). Zero is shown as 0. No decorative charts.

**Endpoints:** table of URL, state, event types, last result (from latest finished attempt). Detail has settings, pause, rotate secret, delete.

**Events and Deliveries:** tables with filters. Event detail shows payload and its deliveries. Delivery detail shows the attempt timeline, request headers, response excerpt, Replay and Skip.

**API keys:** name, prefix, created, last used, revoke (revoked keys remain visible, marked as revoked).

**Settings and Account:** rename application, delete application or account, log out.

**Privacy, Terms, 404:** plain readable text; 404 links home.

## 6. Interaction rules
- Button labels say the action, and the confirmation matches: "Replay" then "Replay queued".
- Status is always shown as text, never color alone.
- Errors sit next to the field and say how to fix it.
- Destructive actions need confirmation.
- Transitions under 150 ms, only in response to a user action. Respect reduced motion.
- Full keyboard use, visible focus, contrast of at least 4.5:1.
- Times show local time, with UTC on hover or tap.

## 7. Favicon
An original simple mark: a square with an arrow returning into it (a retry), accent color. SVG plus 180 px PNG.

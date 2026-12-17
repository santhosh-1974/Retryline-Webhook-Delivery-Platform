# 03. App Flow

## 1. Routes
| Route | Screen | Access |
|---|---|---|
| / | Landing | Public |
| /docs | Quickstart and signature verification | Public |
| /privacy, /terms | Legal pages | Public |
| /signup, /login | Account | Logged out |
| /app | Applications | Logged in |
| /app/:id | Overview | Owner |
| /app/:id/endpoints, /endpoints/:eid | Endpoints | Owner |
| /app/:id/events, /events/:vid | Events | Owner |
| /app/:id/deliveries, /deliveries/:did | Deliveries | Owner |
| /app/:id/keys | API keys | Owner |
| /app/:id/settings | Application settings | Owner |
| /account | Delete account, log out | Logged in |
| * | 404 | Public |

Endpoint, event and delivery detail routes are nested under `/app/:id`.

## 2. First run
1. Landing: "Create account" goes to /signup.
2. After signup, /app shows an empty state: "Create your first application".
3. After creating it, Overview shows three steps: add an endpoint, create an API key, send a test event with a copyable curl command.
4. After the first event, the steps are replaced by real counts.

## 3. Main paths
**Add endpoint:** Endpoints, "Add endpoint", enter URL and event types (empty means all), save, secret shown once with a copy button (not revealed later; rotating generates a new one-time secret).

**Create key:** API keys, "Create key", name it, key shown once, "I have copied it" closes the dialog. Revoked keys remain listed and marked as revoked.

**Debug a failure:** Overview "dead" count, filtered Deliveries, delivery detail, read attempts, fix the receiver, "Replay" (blocked if endpoint is disabled until resumed). The status changes to `pending` and the page refreshes every 5 s until final.

**Unblock an ordered key:** delivery detail shows "Blocking later events for key order-101". Choose Replay or Skip. Skip asks for confirmation.

## 4. Delivery states
```
pending -> queued -> delivering -> succeeded
   ^                     |
   +----- retry ---------+-> dead -> (replay) pending
                                  -> (skip) skipped
```

## 5. Decisions and error states
| Situation | What the user sees |
|---|---|
| Wrong password or unknown email | "Email or password is incorrect." |
| Email already used | "An account with this email already exists. Log in instead." |
| Too many attempts | "Too many attempts. Try again in 1 minute." |
| Session expired | Redirect to login, then back to the same page |
| Unsafe URL | "Use a public HTTPS address. Private and local addresses are blocked." |
| Breaker open | Endpoint shows "Paused after repeated failures. Next test at {time}." |
| Endpoint returned 410 | "Disabled because the receiver returned 410 Gone." (Replay blocked until resumed) |
| Key dialog closed early | Warn that the key cannot be shown again |
| Delete endpoint or application | Confirm by typing the name |
| Loading | Plain placeholder rows, no spinner over the whole page |
| Empty list | One sentence and one action |
| Request failed | What failed and a "Try again" button |
| Not found or not yours | 404 page |

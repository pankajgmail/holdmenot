# Architecture

Last updated Dec 21, 2026. Diagram: [architecture.svg](architecture.svg) / [architecture.png](architecture.png).

```
 HoldMeNot app: iOS · Android · web (one Expo codebase, apps/mobile)
   │ HTTPS + Cognito ID token     ▲ WebSocket /v1/live     ▲ Expo push → APNs / FCM ("calls" channel)
   ▼                              │                        │
 CloudFront ── S3 (web app, privacy.html, terms.html)
   │  /v1/*  /retell/*  /health    (WAF: AWS managed rules, 3000 req / 5 min per IP)
   ▼
 ALB (CloudFront only) ── ECS Fargate, 1 ARM64 task (0.5 vCPU, 1 GB): Fastify API + pg-boss dialer
   │              │                │               │                 │
 RDS Postgres 17  KMS data key     S3 recordings   SSM secrets       Cognito (Google + Apple)
   │
   ├── Retell AI ── SIP ── Twilio Elastic SIP trunk ── PSTN   (outbound + forwarded inbound calls)
   ├── Twilio Verify (phone codes) · Twilio Messaging (SMS / WhatsApp asks and replies)
   ├── RevenueCat ── App Store / Google Play In-App Purchase (phone apps; webhook + REST re-read)
   ├── Stripe (web only: Checkout, Customer Portal, webhooks)
   └── Google (Places search, Calendar free/busy + events)
```

AWS account `334076860223` (CLI profile `holdmenot`), region `us-east-2`. CDK stacks keep their original IDs so CDK doesn't replace live resources: `Ringo-<stage>` for the API (`infra/lib/holdmenot-stack.ts`, class `HoldMeNotStack`) and `RingVo-site` for the marketing site.

The marketing site (`apps/site`, static, `build.mjs`) is served from its own S3 + CloudFront at **holdmenot.com**; www.holdmenot.com, ringvo.me and www.ringvo.me redirect there. It hosts `privacy.html`, `terms.html` and `delete-account.html` (the Google Play account deletion page). The web app and API stay on `dhab8f4nxogwy.cloudfront.net`.

The product is HoldMeNot. A few identifiers still say Ringo because renaming them would replace live resources, sign users out or break the store app: stack names `Ringo-<stage>` / `RingVo-site`, the database name and user, the Cognito pool and sign-in domain, the `/ringo/dev/*` SSM path, the `ringoNumber` API field and `ringo_number` column, the app's stored-token keys, the legacy `ringo://` scheme and the EAS project slug. None are user-visible. The app registers both `holdmenot://` (used by new builds) and `ringo://` (builds already in the stores).

## Components

| Part | Where | Notes |
|---|---|---|
| App | `apps/mobile` | Expo SDK 58, expo-router (typed routes), TanStack Query. Screens: Out Call `(tabs)/index`, In Call `(tabs)/in`, call detail `call/[id]`, settings, forwarding, feedback, admin, sign-in. |
| API | `apps/api` | Fastify, Drizzle ORM, zod schemas from `packages/shared`. Migrations run on start. |
| Queue | `apps/api/src/jobs` | pg-boss in the same Postgres. `place-call` jobs carry priority, `startAfter` (scheduled calls) and a singleton key. |
| Agents | `retell/prompts.ts`, `apps/api/scripts/setup-retell.ts` | Three Retell agents on `gpt-5.4-mini`: `holdmenot-outbound`, `holdmenot-booking`, `holdmenot-inbound` (see [Agent prompts](#agent-prompts)). `npm run retell:setup` creates or updates them; `-- --update <number>` also re-points the HoldMeNot number. |
| Infra | `infra` | VPC, RDS, ECS, ALB, CloudFront, WAF, Cognito, KMS, S3, CloudWatch alarms; secrets in SSM Parameter Store. |
| Site | `apps/site` | Static marketing and legal pages for holdmenot.com (`infra/lib/site-stack.ts`). |

### API modules

| Module | Job |
|---|---|
| `services/retell.ts` | Retell client, webhook signature check |
| `services/live.ts` | In-memory WebSocket hub and ask waiters; Expo push (`channelId: "calls"`) |
| `services/messaging.ts` | Twilio SMS/WhatsApp send, reply parsing, STOP/HELP/START keywords, message cleanup |
| `services/billing.ts` | Free-call allowance; Stripe Checkout, Portal and webhooks (web); RevenueCat sync (`storeFields`, `syncStore`, `handleStoreEvent`) for App Store / Play |
| `services/calendar.ts` | Google OAuth connect, free/busy, add event, disconnect |
| `services/voices.ts` | Maps the user's male / female voice choice to a Retell voice the account can use (list cached a day; `RETELL_VOICE_MALE` / `_FEMALE` pin one) |
| `services/numbers.ts` | Buys and releases per-user HoldMeNot numbers on the SIP trunk and imports them into Retell (cap `MAX_HOLDMENOT_NUMBERS`) |
| `lib/auth.ts` | Cognito JWT check; Google or Apple identity with a verified email |
| `lib/crypto.ts` | KMS envelope encryption (AES-256-GCM, AAD bound to user + field) |
| `lib/moderation.ts` | Local, deterministic filter for everything a user types (goals, limits, names, replies, feedback, search): profanity, hate, threats, harassment, fraud, sexual content |
| `lib/blocking.ts` | A moderation hit blocks the account on the spot: live calls are hung up and queued ones cancelled. A blocked user can only read their data, sign out and delete the account |
| `lib/safety.ts` | `checkDialable`: US/CA only, no N11, 900/976 or 555-01xx |
| `lib/delete-account.ts` | Hard account deletion (see Security) |
| `lib/audit.ts`, `lib/tz.ts` | Audit log; time zones |

## HTTP surface

| Route | Purpose |
|---|---|
| `GET /health` | Load balancer check |
| `GET/PUT/DELETE /v1/me`, `PUT /v1/me/preferences` | Profile, preferences (ask mode, how to reach me mid-call, assistant voice, calendar), account deletion |
| `POST /v1/me/phone/verify`, `/v1/me/phone/check` | Twilio Verify SMS code |
| `POST /v1/me/number`, `PUT /v1/me/forwarding` | Personal HoldMeNot number; call-forwarding state |
| `POST /v1/push-tokens` | Expo push token registration |
| `GET/POST /v1/calls`, `GET /v1/calls/:id`, `POST …/cancel`, `…/repeat`, `…/asks/:askId` | Out calls and answers to mid-call questions. `repeat` on a finished call with a summary, reference or follow-up date places a follow-up call that carries them |
| `GET /v1/in-calls`, `POST /v1/in-calls/:id/callback` | Screened inbound calls; "HoldMeNot calls back" |
| `GET /v1/savings`, `GET /v1/places` | Money saved; business search (Google Places + built-in brands) |
| `POST /v1/calendar/connect`, `GET /v1/calendar/callback`, `DELETE /v1/calendar` | Google Calendar link |
| `GET /v1/billing`, `POST /v1/billing/checkout`, `POST /v1/billing/portal` | Plan; Stripe checkout and portal (web) |
| `POST /v1/billing/store/sync` | Re-reads the user's RevenueCat customer right after a store purchase or restore (30/h) |
| `POST /v1/feedback`, `GET /v1/admin/stats` | Star rating + comment; admin dashboard (`ADMIN_EMAILS`) |
| `GET /v1/admin/users`, `POST /v1/admin/users/:id/block` | Admin user list (search, active / blocked) and block / unblock; admins can't be blocked |
| `GET /v1/live` (WebSocket) | Call stage, transcript lines, asks |
| `POST /v1/webhooks/twilio/message` | SMS/WhatsApp replies (Twilio signature checked) |
| `POST /v1/webhooks/stripe` | Subscription events (Stripe signature checked) |
| `POST /v1/webhooks/revenuecat` | App Store / Play subscription events (Authorization header, constant-time compare); 503 when in-app purchase is off |
| `POST /retell/webhook`, `/retell/inbound`, `/retell/tools/*` | Retell call events, inbound routing, mid-call tools (Retell signature checked) |

Tables: `users` (including blocking columns, migration 0007; `voice`, 0008; `store_*` subscription columns, 0009), `out_calls`, `asks`, `in_calls`, `feedback`, `push_tokens`, `audit_log`, plus the `pgboss` schema.

## Outbound call

1. **Request.** `POST /v1/calls` validates the brief (`OutCallInputSchema`), runs `checkDialable`, requires a verified phone and checks billing (`assertCanCall`: 5 free calls, then $9.99/month). It stores the call in `out_calls` and enqueues a pg-boss job.
2. **Dial.** The dialer checks the per-user limit (2 at once) and the monthly budget. It picks the outbound or booking agent and the user's voice, then calls `retell.call.createPhoneCall` with dynamic variables (name, phone, address, goal, limits, today, calendar access, hold for me, booking details) and `metadata.outCallId`.
3. **Tools during the call:**
   - `report_status`: stage (menu, hold, talk) and a note, pushed live to the app.
   - `ask_user`: a decision (approve an offer), a texted code, or information HoldMeNot never stores (account number, PIN).
     - The API writes an `asks` row, publishes it on the WebSocket and sends a push. With "Text me" on, it also sends an SMS or WhatsApp message.
     - While it waits, the agent tells the rep it's checking (`speak_during_execution`), so the line doesn't go silent.
     - Each tool request returns within 50 s, because the Retell tool timeout is 58 s and CloudFront cuts requests off at 60 s. With no answer yet, the agent gets `still_waiting` plus an `ask_id`. It keeps the rep engaged and calls `wait_for_answer`.
     - Wait limits: decisions 50 s (2 min by text); codes and info 2 min (`INFO_WAIT_MS`).
     - On timeout the agent agrees to nothing, asks for a reference number and ends the call.
   - **Hold for me:** if the call has it on, the first `report_status` "talk" after a hold tells the agent to connect the user instead of starting on the goal, and pushes "a person is on the line".
   - `conference_user`: if the user picked "Conference me in", Retell warm-transfers to the user's phone (90 s ring) with a private briefing.
   - `check_calendar`: free/busy for a proposed time, when Google Calendar is connected.
   - `press_digit`, `end_call`.
4. **Webhooks after the call:**
   - `call_ended`: duration, hold, cost and transcript. Busy or no-answer calls are redialed up to 3 times, 10 min apart.
   - `call_analyzed`: outcome, summary, reference number, money saved and follow-up date. With "Save to calendar" on, a confirmed appointment is added to Google Calendar. A follow-up date sends a push ("Follow up with …?"); tapping it lets the user have HoldMeNot place the follow-up call.

## Agent prompts

`retell/prompts.ts`. The outbound and booking prompts share one structure, so the agent always knows who it is and what to say next:

1. **Who you are:** the AI phone assistant for the user, from Hold Me Not, calling the business for them. It leads the call; it never claims to be the user or a human.
2. **The one job:** goal, limits, and what success means (goal done plus a reference number).
3. **What it knows:** name, mobile number, address, today's date. Anything else (account number, PIN) it asks for.
4. **Call flow:** menus (`press_digit`) → hold (silent, `report_status`) → scripted opening when a person answers (AI disclosure, recording notice and the request in one sentence) → work the goal → closing (recap, reference number, follow-up date, `end_call`).
5. **How it talks:** short turns, reply immediately, never silent while a person is on the line, steer back to the goal, don't give up on the first no.
6. **Asking the user, scheduling, hard rules** (no payments or plan changes outside the goal, no extra personal details).

The inbound prompt is shorter: greet as the user's assistant, take a message, screen sales calls, turn away robocalls.

## Inbound call

1. The user gets a personal HoldMeNot number (`POST /v1/me/number`). On the Forwarding screen they turn on conditional call forwarding with their carrier's codes. Calls they don't answer within about 5 rings go to HoldMeNot.
2. `/retell/inbound` maps the dialed number to its user and returns dynamic variables.
3. The inbound agent greets the caller as the user's assistant:
   - It takes a message and a callback number.
   - Sales callers are asked what's in it for the user, the value, the price and any deadline.
   - Robocalls and scams are told the user isn't interested.
4. `call_analyzed` writes `in_calls`:
   - Type: `important`, `message`, `sales` or `spam`.
   - The summary, and the offer fields for sales calls.

   The user gets a push for everything but spam. "HoldMeNot calls back" turns a message into an out call.

## Text replies (SMS / WhatsApp)

- **Senders:** questions go out from `TWILIO_SMS_FROM` (default: the HoldMeNot number) or `TWILIO_WHATSAPP_FROM`, which is the Twilio sandbox until a WhatsApp Business sender is approved.
- **Replies:** they arrive at `/v1/webhooks/twilio/message`, are matched by phone number to the open ask, and are parsed:
  - 1/yes accepts.
  - 2/no declines and counters.
  - 3 or JOIN conferences the user in.
  - 4 hangs up.
  - Anything else is passed on as the answer.
- **Cleanup:** delivered texts are deleted from Twilio afterwards.
- **Carrier keywords (CTIA):**
  - STOP and its variants (including END and CANCEL) switch the user back to app-only questions and are audit-logged.
  - HELP returns support info.
  - START is acknowledged.
- **US SMS** needs A2P 10DLC registration.

## Billing

5 free calls, then **HoldMeNot monthly**, $9.99/month for unlimited calls. Billing is on when Stripe (`STRIPE_SECRET_KEY`) or RevenueCat (`REVENUECAT_SECRET_KEY` + `REVENUECAT_WEBHOOK_AUTH`) is set; `-` in SSM means off, and with both off calls are unlimited. A subscription from either source unlocks calls everywhere (`isSubscribed` = Stripe paying, or `store_expires_at` in the future).

**Phone apps: In-App Purchase through RevenueCat, never Stripe** (Apple guideline 3.1.1; Apple rejected 1.2.0 (9) for Stripe).

| Piece | Value |
|---|---|
| SDK | `react-native-purchases` 11.1.1 (12.x needs PurchasesHybridCommon 21.x, not on CocoaPods yet) in `apps/mobile/src/store.ts` |
| Keys | Public `appl_…` / `goog_…` in `eas.json` (`EXPO_PUBLIC_REVENUECAT_IOS_KEY` / `_ANDROID_KEY`); secret `sk_…` (V1) in SSM |
| Customer ID | The HoldMeNot user UUID (`Purchases.configure({ appUserID })`, `logIn` on account switch) |
| Products | App Store `holdmenot_monthly` (group HoldMeNot); Google Play `holdmenot_monthly` with base plan `monthly` (`holdmenot_monthly:monthly` in RevenueCat) |
| Entitlement | `holdmenot_pro` (`REVENUECAT_ENTITLEMENT`) |
| Offering | `default` (current), Monthly package `$rc_monthly` with both store products |
| Store → RevenueCat | Apple App Store Server Notifications V2 and Google real-time developer notifications (Pub/Sub) |
| RevenueCat → API | Webhook `POST /v1/webhooks/revenuecat`. The server ignores the event body except for user IDs, re-reads each customer with `GET /v1/subscribers/{id}` and saves `store_source`, `store_product`, `store_expires_at` (later of expiry and grace period), `store_will_renew`, `store_billing_issue`, `store_management_url`. TEST events are skipped. |

- **Settings → Plan** on a phone shows the store price, Subscribe, Restore purchases (required by Apple), the auto-renew disclosure with Terms of Use and Privacy links, and Manage (the store's subscription page). After a purchase or restore the app calls `POST /v1/billing/store/sync`.
- A web (Stripe) subscriber sees their plan in the phone app as plain text, with no link to the web checkout.
- **Web:** Settings → Plan opens Stripe Checkout; "Manage subscription" opens the Customer Portal; `checkout.session.completed` and `customer.subscription.*` update the user.
- **Account deletion** cancels Stripe and deletes the RevenueCat customer. Store subscriptions can only be cancelled by the user in the App Store or Google Play, so the app warns them before deleting.

## Mobile app (iOS / Android)

| Area | Detail |
|---|---|
| Builds | EAS profiles: `development` (dev client), `preview` (internal; APK on Android), `production` (App Store / Play; AAB). Build numbers auto-increment from remote app versions. `eas submit` uploads to App Store Connect and to the Play internal track as a draft. |
| Identity | iOS `com.holdmenot.app` (App Store Connect app 6844647388; the old Ringo/RingVo app is retired). Android `com.holdmenot.app` (a new Play Console app; the old `app.ringo.mobile` app is retired). Firebase project `ringo-22cef`. Scheme `ringo`, version 1.2.0. |
| Icons | Opaque 1024 px store icon; Android adaptive icon (foreground, background, monochrome); white notification icon; splash on `#0b0f1a` via `expo-splash-screen`. |
| Push | Expo push → APNs / FCM. High-priority Android channel `calls`. Tapping a notification opens the call or In Call, including from a cold start. |
| Permissions | Contacts (to pick a business) and notifications. Android blocks microphone, camera, location, phone state and similar. iOS privacy manifest: no tracking. |
| Sign-in | Cognito hosted UI with PKCE in a private browser session. Google everywhere; Apple on iOS when `EXPO_PUBLIC_APPLE_SIGN_IN=true` (guideline 4.8). Tokens are stored in the Keychain/Keystore, this device only. |
| Store rules | In-app account deletion, plus https://holdmenot.com/delete-account.html for Google Play. Settings has Privacy, Terms, Help & support, Restore purchases and the auto-renew disclosure. Star-rating feedback opens the system review prompt for 4–5 stars. |

## Moderation and blocking

Every free-text field a user sends (call goals and limits, names, profile, text replies, feedback, search) goes through `lib/moderation.ts` before HoldMeNot acts on it. It runs locally: no third-party API sees the text. A hit blocks the account immediately (`lib/blocking.ts`), hangs up live calls, cancels queued and scheduled ones, and records the reason and excerpt for admins. Admins review and unblock false positives in the admin screen. Mildly rude words are allowed, since people calling about a bad bill are often annoyed.

## Operations

- **Logs and alarms:** CloudWatch Logs (1 month), Container Insights, and alarms on API 5xx (10 in 5 min) and no healthy task.
- **Deploys:** CDK for infrastructure; `npm run retell:setup -- --update <number>` for agent prompts and tools (no API restart needed, agent IDs stay the same).
- **Fargate maintenance:** AWS retires tasks on old platform revisions with notice. The service uses rolling deployments at 100% minimum / 200% maximum healthy, so a replacement starts before the old task stops; `aws ecs update-service --force-new-deployment` does the same on your schedule.

## Security

- **Encryption:** KMS at rest (database, recordings, secrets) and TLS in transit. Account numbers and PINs are never stored; the agent asks for them mid-call.
- **Sign-in:** the API accepts only Google or Apple identities with a verified email. `AUTH_DEV_BYPASS` is rejected in production.
- **Webhooks:** Retell, Twilio and Stripe webhooks are signature-checked; the RevenueCat webhook checks a shared Authorization value (constant-time) and never trusts the event body, re-reading the customer from RevenueCat instead.
- **Rate limits:** set per route (calls 20/h, phone codes 5/h, number 3/h, search 120/min, feedback 10/h, admin 60/min).
- **Moderation:** abusive or threatening requests block the account (see above).
- **Responses:** CORS is limited to HoldMeNot's own origins, and responses are `no-store`.
- **Calls:** HoldMeNot says it's an AI and that the call may be recorded. Emergency and premium numbers are blocked.
- **Account deletion is a hard delete.** It:
  - deletes every row for the user;
  - deletes Retell recordings and transcripts;
  - releases the HoldMeNot number;
  - disconnects Google Calendar;
  - cancels Stripe and deletes the RevenueCat customer;
  - removes the Cognito user.

## Known limits / next steps

- **Single API task.** `services/live.ts` keeps WebSocket clients and ask waiters in memory, so `desiredCount` stays 1. To scale out, fan events through Postgres `LISTEN/NOTIFY` and resolve asks from the DB, where they already live.
- **Messaging:** A2P 10DLC for US SMS; an approved WhatsApp Business sender.
- **Caller reputation:** Twilio Trust Hub / SHAKEN-STIR and CNAM.
- **Production stage:** a custom domain (`-c domainName=`) and a `prod` stage with Multi-AZ RDS, deletion protection and longer backups.
- **Store status (Dec 10, 2026):** iOS 1.2.0 (build 4, In-App Purchase) is in App Review with `holdmenot_monthly`. Android 1.2.0 (versionCode 2) is on Play internal testing; a personal Play account needs a 14-day closed test with 12 testers before production. See [store-launch.md](store-launch.md).
- **Operator:** an individual in California doing business as HoldMeNot, until AIforHuman LLC (California) is formed; then the Terms assign to the LLC and the Apple/Google accounts move to it.

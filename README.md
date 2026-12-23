# HoldMeNot

HoldMeNot is an AI phone assistant for iOS, Android and the web (holdmenot.com). A few identifiers still say Ringo because renaming them would replace live resources, sign users out or break the store app: stack names `Ringo-<stage>` / `RingVo-site`, the database name and user, the Cognito pool and sign-in domain, the `/ringo/<stage>/` SSM path, the `ringoNumber` API field and `ringo_number` column, the app's stored-token keys, the legacy `ringo://` scheme and the EAS project slug. None are user-visible.

- **Out Call:** HoldMeNot calls businesses for you: billing disputes, cancellations, bookings. When it needs a decision, a code or an account detail mid-call, it asks you by push, SMS or WhatsApp, or conferences you in. "Hold for me" waits on hold and connects you when a person answers. Confirmed appointments go on your Google Calendar, and follow-ups are one tap.
- **In Call:** your own HoldMeNot number answers calls you miss. It takes messages, asks sales callers about the value, price and deadline, and blocks spam.
- **Plan:** 5 free calls, then $9.99/month: In-App Purchase via RevenueCat on iOS/Android, Stripe on the web.
- **Safety:** says it's an AI on every call; abusive requests are blocked by a local moderation filter. Admin dashboard for stats and blocking; in-app feedback.

| Path | What |
|---|---|
| `apps/mobile` | Expo app — iOS, Android and web from one codebase (Expo Router, TanStack Query) |
| `apps/api` | Fastify + Drizzle API, Retell webhooks and tools, pg-boss dialer queue |
| `apps/site` | holdmenot.com marketing and legal pages |
| `packages/shared` | zod schemas, domain constants and live-event types shared by app and API |
| `retell/prompts.ts` | Agent prompts (outbound, booking, inbound) |
| `infra` | AWS CDK (account 334076860223, us-east-2): VPC, ECS Fargate, RDS Postgres, CloudFront + WAF, Cognito (Google + Apple), KMS, S3; secrets in SSM Parameter Store |
| `docs/` | [Architecture](docs/architecture.md), [setup](docs/setup.md), [App Store + Google Play launch](docs/store-launch.md), and the original prototype + requirements |

## Quick start (local)

```sh
npm install
docker run -d --name holdmenot-pg -e POSTGRES_USER=ringo -e POSTGRES_PASSWORD=ringo -p 5432:5432 postgres:17
cp apps/api/.env.example apps/api/.env      # set DEV_ENCRYPTION_KEY=$(openssl rand -base64 32)
npm run db:migrate
npm run dev:api                              # http://localhost:8080
npm run dev:app                              # press w for web, or scan with Expo Go
```

With `AUTH_DEV_BYPASS=true` and no Cognito config the app signs in as a dev user. Real calls need Retell + Twilio — see [docs/setup.md](docs/setup.md).

## Checks

```sh
npm run typecheck
npm test
```

## Mobile builds

```sh
cd apps/mobile
npx eas-cli build -p all --profile production   # iOS .ipa + Android .aab
npx eas-cli submit -p all --latest              # TestFlight + Play internal track
```

See [docs/store-launch.md](docs/store-launch.md) for the store setup, and [docs/architecture.md](docs/architecture.md) for how a call flows end to end.

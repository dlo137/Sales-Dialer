# Twilio Voice setup

In-app calling through Twilio, with the app staying local-first. Leads, call
attempts and settings never leave the device; Supabase exists only to hold the
Twilio credentials the app is not allowed to carry.

```
lead selected
  ↓  existing attempt rules  (unchanged)
  ↓  POST /functions/v1/twilio-token   → short-lived access token
  ↓  voice.connect(token, { params: { To } })
  ↓  Twilio POSTs /functions/v1/twilio-voice → <Dial callerId>…</Dial>
in-app VoIP call
  ↓  status events → call_attempts.providerStatus / providerCallId
  ↓  user records outcome  (unchanged)
```

> **Status as of the last setup run:** project `yyjnxjbfvkynkkbjjhdc` is linked,
> all 9 secrets are set, both functions are deployed and ACTIVE, and both have
> been smoke-tested live (token mints correctly; TwiML returns a valid `<Dial>`).
> **Remaining:** the TwiML App Voice Request URL in the Twilio Console (step 4),
> and the EAS environment variables in step 6.

Two builds, one codebase:

| | Expo Go | Development / TestFlight build |
|---|---|---|
| Dialing | `tel:` hand-off to the phone app | Twilio, in-app |
| `provider` column | `device` | `twilio` |
| Everything else | identical | identical |

Selection is automatic — `src/lib/calling/index.ts` checks whether the Twilio
native module is linked in. There is no flag to set or forget.

---

## 1. Twilio Console

You need an **API Key** (not the account auth token) and a **TwiML App**.

1. **API Key** — Console → Account → API keys & tokens → Create API key.
   Type *Standard*. Copy the SID (`SK…`) and the Secret; the secret is shown
   once and never again.
2. **TwiML App** — Console → Voice → TwiML → TwiML Apps → Create.
   Leave the Voice Request URL blank for now; you set it in step 4.
   Copy the SID (`AP…`).
3. **Caller ID** — a Twilio phone number you own, in E.164 (`+18555551234`).
   This is what the person you call sees.

## 2. Supabase Edge Function secrets

The five Twilio values live in the project's root `.env` (template in
`.env.example`) and are uploaded from there. What keeps them off the device is
the missing `EXPO_PUBLIC_` prefix — that prefix is the only thing Expo inlines
into the bundle, so none of these ever reach the app.

```bash
npx supabase login
npx supabase link --project-ref yyjnxjbfvkynkkbjjhdc

# fill in the TWILIO_* block in .env, then:
npx supabase secrets set --env-file .env
```

That uploads every variable in `.env`, so the two `EXPO_PUBLIC_SUPABASE_*`
values go up as function secrets too. Harmless — they are public by design and
nothing server-side reads them.

| Secret | Example | Used by |
|---|---|---|
| `TWILIO_ACCOUNT_SID` | `AC…` | `twilio-token` |
| `TWILIO_API_KEY_SID` | `SK…` | `twilio-token` |
| `TWILIO_API_KEY_SECRET` | *(the one shown once)* | `twilio-token` |
| `TWILIO_TWIML_APP_SID` | `AP…` | `twilio-token` |
| `TWILIO_CALLER_ID` | `+18555551234` | `twilio-voice` |

Verify with `npx supabase secrets list` — it prints names and digests, never
values.

## 3. Deploy the functions

```bash
npx supabase functions deploy twilio-token
npx supabase functions deploy twilio-voice
```

`supabase/config.toml` sets `verify_jwt = false` on both, which is deliberate
and is **not** the same as leaving them open:

- `twilio-token` authorizes in code with
  `withSupabase({ auth: "publishable" })`. The platform's `verify_jwt` gate
  only understands JWTs, and the app authenticates with a publishable key
  (`sb_publishable_…`), which is not one — so the gate is off and the SDK does
  the real check.
- `twilio-voice` is Twilio's webhook. Twilio sends no Supabase credential at
  all, so it must stay open at the gate. It holds no secrets, reads no
  database, and only returns `<Dial>` for a number it has validated as E.164.

## 4. Point the TwiML App at the webhook

Twilio Console → Voice → TwiML → TwiML Apps → your app → **Voice Configuration**:

- **Request URL**: `https://yyjnxjbfvkynkkbjjhdc.supabase.co/functions/v1/twilio-voice`
- **HTTP method**: `POST`

Save. This is the one Console setting that has to change.

## 5. Client environment

Same `.env` file, the public half of it (already gitignored):

```env
EXPO_PUBLIC_SUPABASE_URL=https://yyjnxjbfvkynkkbjjhdc.supabase.co
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_…
```

Both are public by design — the publishable key is meant to ship in clients.
Restart the bundler after changing them; Expo inlines `EXPO_PUBLIC_*` at build
time, so a running Metro will not pick them up.

## 6. Build for a device

Expo Go cannot load the Twilio native module, so real calls need a build.

```bash
npm install -g eas-cli
eas login
eas init                 # first time only, links the EAS project
```

`eas.json` is already committed with `development`, `preview` and `production`
profiles, so `eas build:configure` is not needed.

### The client variables have to be set on EAS too

`.env` is gitignored, and EAS Build does not upload gitignored files — so a
cloud build has no `EXPO_PUBLIC_SUPABASE_*` at all and every call is refused
with "In-app calling is not configured". Local `expo start` reads `.env`;
cloud builds do not. Set them once per environment you build:

```bash
eas env:set --name EXPO_PUBLIC_SUPABASE_URL   --value https://yyjnxjbfvkynkkbjjhdc.supabase.co   --environment development --visibility plaintext

eas env:set --name EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY   --value sb_publishable_...   --environment development --visibility plaintext
```

Repeat with `--environment production` before the TestFlight build. Check with
`eas env:list`.

The `TWILIO_*` values do **not** go here. They only ever go to Supabase, and
the app never needs them.

**Development build** — the one to iterate on. Same app, plus the native module
and a dev menu that still connects to your local bundler:

```bash
eas build --platform ios --profile development
```

**TestFlight build**:

```bash
eas build --platform ios --profile production
eas submit --platform ios --latest
```

`app.json` pins the bundle identifier as `com.autodialer.mobile`. **Change it
before your first build if you want something else** — it has to be globally
unique in App Store Connect, and it is permanent once the app is submitted.
iOS calling requires a real device; the simulator has no microphone path for
Twilio.

The native config the SDK needs is already in `app.json`:
`NSMicrophoneUsageDescription`, and `UIBackgroundModes: ["audio"]` so a call
survives the user switching apps. Android permissions come from the SDK's own
manifest at merge time. No `ios/` or `android/` folders are checked in — the
build generates them.

## 7. Test it

1. Install the development or TestFlight build on a real device.
2. Open a lead whose number you control.
3. Tap **Call**.
4. The call stays inside the app — no switch to the phone app.
5. The destination phone rings.
6. Caller ID shows `TWILIO_CALLER_ID`.
7. End the call, record an outcome.
8. Check the attempt in SQLite:

```sql
SELECT provider, provider_call_id, provider_status, answered_at, outcome
FROM call_attempts ORDER BY id DESC LIMIT 1;
```

Expect `provider = 'twilio'`, a `CA…` `provider_call_id`, and a
`provider_status` from the SDK's own vocabulary — `connecting`, `ringing`,
`connected`, `reconnecting`, `disconnected`, `connectFailure`.

Running the same steps in Expo Go should give `provider = 'device'`, an empty
`provider_call_id`, and a hand-off to the phone app. Both are correct.

## Troubleshooting

| Symptom | Cause |
|---|---|
| "In-app calling needs a development build" | Running in Expo Go. Expected — use a dev build. |
| "In-app calling is not configured" | `EXPO_PUBLIC_SUPABASE_*` missing, or bundler not restarted. |
| Same, but only in an EAS build | Variables not set with `eas env:set` — `.env` is not uploaded to EAS. |
| Token request fails with 401 | Publishable key does not match the project, or functions not deployed. |
| Call connects then drops immediately | TwiML App Request URL wrong or not `POST`. Check the `twilio-voice` logs. |
| "This dialer is not configured" spoken | `TWILIO_CALLER_ID` missing or not E.164. |
| "No valid destination number" spoken | The lead's number is not E.164. |

Function logs: `npx supabase functions logs twilio-voice`. Neither function
logs key material, tokens, or lead phone numbers.

## Known gaps

Deliberately out of scope, in rough priority order:

- **No user authentication.** Every device gets the identity `dialer-dev-user`,
  and anyone holding the publishable key can mint a token. Before this is
  public, add Supabase auth and switch `twilio-token` to
  `auth: ["user", "publishable"]` — `resolveIdentity()` already prefers the
  real subject and needs no other change.
- **No Twilio signature validation** on `twilio-voice`. Worth adding
  (`X-Twilio-Signature`) if the URL ever leaks; the endpoint is low-value
  today because it returns XML and cannot itself place a call.
- Inbound calls, push notifications, CallKit beyond the default, recording,
  transcription and voicemail detection are all unimplemented. Outbound only.

# Pakka

*Pakka (पक्का): firm, settled, for certain.*

Your agent bargains with labs' own agents, over real A2A, in front of you. Every message is
sealed. Tricks are caught in code. If a lab breaks its promise, its own two signatures prove
it, and anyone can check that proof in a browser.

Design and trust model: `../Arch_v5.md`. The version before this one: `../care-town-v4/`.

## Run it on this machine

Needs Node 22 or newer. No npm packages.

1. Copy `.env.example` to `.env` and paste one AI key into it (OpenRouter, Groq, Google, xAI, OpenAI...).
2. Then:

```shell
node tools/build_town.mjs --target local
node tools/serve_town.mjs
```

3. Open http://127.0.0.1:8090/ and press **Send my agent**.

That one key runs your agent, the help desk and all four labs' agents. It stays in the local
server. Without a key nobody can bargain: there is no scripted stand-in. The labs are separate
sites, on http://localhost:8091/ to http://localhost:8094/. Ctrl+C stops all of them and clears
their bookings and proofs.

One run is roughly 25 to 50 model calls (4 labs, up to 6 turns each, both sides). On a free tier
the app waits when the provider says so, which can take several minutes, and daily limits still
apply. To use fewer calls, lower `max_turns` in `town/town.config.json` or tick fewer labs.

## What the AI decides, and what it cannot

| The AI models decide | Code enforces |
|---|---|
| Every word both agents say | Your price limit, and that no private detail leaves |
| Which slot, price and counter-price | Only real free slots, and the lab's lowest price |
| When to push, settle or walk out | Seals, and that a quoted trick was really said |
| Which offer to advise, and why | The bill is compared with the promise |
| What a lab puts on its bill | |

When a model decides something it may not, it is told why and decides again. Each lab's character
is plain text in `providers/private/<id>.json` (`instructions`): change it, rebuild, and the lab
behaves differently. Two demo labs are told to misbehave. What they do differs from run to run,
and a model may refuse to misbehave at all.

## What is here

| Path | What |
|---|---|
| `lib/seal.js` | Signs and chains A2A messages (ES256, JCS, `did:web` for sites, one-time `did:jwk` for visitors). |
| `lib/a2a.js` | A2A 1.0 client, signed Agent Cards, AI Catalog trust manifests, ARD search. |
| `lib/talk.js`, `lib/guard.js` | The visitor's agent: runs its LLM's decisions, and guards every word in and out. |
| `lib/brain.js`, `lib/buyer-mind.js`, `lib/seller-mind.js` | The LLM call, and the prompts of the visitor's agent and of a lab's agent. |
| `lib/proof.js` | What a broken promise is, and how to check a proof. |
| `lib/provider-agent.js` | A lab's A2A server: holds its LLM to real slots and a private price floor; sealed bill, counter, receipt. |
| `lib/registry.js` | The ARD register and the public shelf of proofs. |
| `gate/` | Pakka's own site (the submitted URL). |
| `provider-template/lab/` | **For the community:** one catalog file becomes a complete lab site with its own agent. |
| `providers/*.json`, `providers/private/*.json` | Each demo lab's public catalog, and its private bargaining rules. |
| `tools/` | Build, keys, publishing, local server. |
| `vendor/` | The challenge repo's agent skill and conformance check (Apache 2.0), unchanged. |
| `sites/`, `deploy/`, `.keys/` | Generated. `.keys/` holds private keys: never commit or share it. |

## Check it

```shell
node --test "tests/*.test.mjs"
node vendor/conformance/check_site.mjs http://127.0.0.1:8090/ --local-site
```

## Deploy (abvamsi.online, on Cloudflare)

Each site is one Worker: its public files plus a Durable Object for its talks and bookings.
This has been run only with stand-ins for Cloudflare's parts, so deploy early and test.

```shell
node tools/build_town.mjs --target prod
npx wrangler login
npx wrangler deploy -c deploy/gate/wrangler.toml
npx wrangler deploy -c deploy/sunrise/wrangler.toml
npx wrangler deploy -c deploy/citycare/wrangler.toml
npx wrangler deploy -c deploy/meethi/wrangler.toml
npx wrangler deploy -c deploy/jaldi/wrangler.toml
```

Then give each lab its private key. In PowerShell:

```powershell
foreach ($id in "sunrise","citycare","meethi","jaldi") { Get-Content ".keys/prod/$id.json" | npx wrangler secret put SEAL_KEY -c "deploy/$id/wrangler.toml" }
```

- The domain's DNS must be on Cloudflare for `custom_domain` to work.
- Back up `.keys/prod`. A lost key means that site can no longer be checked against its old promises.
- Give each lab an AI key too, as `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL`, with
  `npx wrangler secret put <NAME> -c deploy/<id>/wrangler.toml`. Set a spending cap on that key:
  anyone can talk to a public lab.
- The model for visitors without their own key is `workers/care-ai`. Set `UPSTREAM_MODEL` in its
  `wrangler.toml`, deploy it, then `npx wrangler secret put UPSTREAM_KEY`. One run needs about 15 to 30 calls
  there, so raise `PER_MINUTE` from 20 to about 60.
- Last, run the conformance check on the public address, without `--local-site`.
- After every prod build, run the local build again before `serve_town.mjs`.

## Care Order format (v1)

```json
{
  "care_order": 1,
  "id": "CO-7Q4M",
  "issued_by": "https://lotus-clinic.abvamsi.online/lotus_clinic",
  "issued_on": "2026-12-15",
  "tests": ["LIPID_FASTING", "HBA1C", "TSH"],
  "medicines": [{ "code": "MET500", "qty": 30 }],
  "follow_up": { "after": "all_reports_ready", "within_days": 10 }
}
```

Codes only. Any other field (a name, a dose, a note) is **refused**, not dropped. A link carries
it as `#co=<base64url JSON>`.

## Limits, stated plainly

- A proof covers only what a lab signed: price, slot, report time and tests. Not quality of work.
- A signature says who an agent is, never that it is honest. A cheat can start again on a new domain, with no record.
- The labs are demos. Two are written to misbehave. Patient details are checked and dropped.
- Filed proofs last 10 minutes (`demo_proof_minutes`), so each visitor can see the whole story.
- The AI provider sees the talks, your limit and your wishes. The labs do not get the limit.
- `pakka-seal/v1` is our own A2A extension, not a standard. ARD and AI Catalog are young, and may change.

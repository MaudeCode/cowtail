# cowtail-cli

Cowtail CLI for Cowtail backend actions.

## Send a message

Configure the CLI with the registered service's token as `pushBearerToken`, then run
`cowtail send "Your hold is ready for pickup"`. The equivalent request is
`POST /api/messages` with that bearer token and JSON `{"message":"Your hold is ready for pickup"}`.
The response includes the accepted message ID even if the recipient has no device online.
Supply `--idempotency-key` when retrying a send, or omit it to create a separate message.
Optional `--title`, `--link "View hold=https://library.example/hold"` and
`--priority normal|urgent|critical|silent` control the presentation.

For an outage, use `cowtail send "Cluster lost quorum" --priority critical --idempotency-key outage-42`.
The equivalent item uses `cowtail notify --urgency critical` with the usual item fields.
The message and direct push endpoints accept `"priority":"critical"`. The items endpoint accepts
`"urgency":"critical"`. A matching sender and kind rule takes precedence over a sender rule,
then the sender's requested level. Muting still applies. Critical sound requires permission on
the receiving device. Other devices get a time-sensitive alert.

A tap on an item's notification opens its message in Cowtail. To send the tap to a page of
yours instead, declare an `open` action on `POST /api/items`, which `cowtail notify` has no
option for: `"actions":[{"type":"open","url":"https://app.example/runs/42"}]`. The phone opens
the first such URL in the app that claims it, or in Safari, and marks the message read. The
message shows it as Open link. Plain `links` never change the tap, and neither does an item
that waits for an answer, a group of items, or a URL over 500 bytes.

For a direct send to a specific account, `cowtail push send --user-id … --title … --body …`
uses the service credential. Its JSON result includes the durable `messageId` and the APNs
delivery counts. With no eligible device, the recipient can still retrieve the message at
`GET /api/me/messages/<messageId>` using their app session. Supply `--source` to name a
registered sender and `--idempotency-key` to reuse the same message and delivery result on
retry. If the original delivery outcome is unknown, a keyed retry returns HTTP 409 with
the accepted ID. `cowtail push test` remains a device diagnostic.

## Goals
- Ship as an npm package that runs on Node
- Keep the codebase in TypeScript
- Give alertmanager-related automation a thin, standard interface into Cowtail

## Current status
Phase 1 is implemented:
- `cowtail version`
- `cowtail update`
- `cowtail alert create`
- `cowtail alert list`
- `cowtail alert show`
- `cowtail alert delete`
- `cowtail config validate`
- `cowtail config doctor`
- `cowtail config show`
- `cowtail fix create`
- `cowtail fix list`
- `cowtail fix show`
- `cowtail fix delete`
- `cowtail roundup test`
- `cowtail health show`
- `cowtail notify`
- `cowtail items list`
- `cowtail items show`
- `cowtail items stats`
- `cowtail maintenance start` — `--for 1h [--title ...] [--match namespace=x] [--source hermes]`; with neither `--match` nor `--source` it silences all alerts
- `cowtail maintenance end`
- `cowtail maintenance list`
- `cowtail push send`
- `cowtail push test`
- `cowtail sources add`
- `cowtail sources list`
- `cowtail sources rotate`
- `cowtail sources icon`
- `cowtail sources disable`
- `cowtail users devices`
- `cowtail users list`
- `cowtail help`

## Layout
- `src/cli.ts` - entrypoint
- `src/commands/` - command handlers
- `src/lib/` - config and HTTP helpers

## Development
```bash
pnpm install        # from the repository root; it covers the CLI
cd cli
pnpm run check
pnpm test
pnpm run dev help
```

## Build
```bash
cd cli
pnpm run build
node dist/cowtail.js help
```

The build bundles `src/cli.ts` for Node into `dist/cowtail.js` and inlines any `COWTAIL_*` variables set at build time, such as `COWTAIL_VERSION`.

## Install
```bash
npm install -g @maudecode/cowtail-cli
```

The npm package exposes the `cowtail` command. `cowtail update` installs a newer release of the package the same way. Releases publish the package through the root release workflow, with the npm version taken from the release version by removing the leading `v`.

## Config
The CLI reads runtime settings from a JSON config file.

Default lookup path:
- `~/.config/cowtail/config.json`

Optional path override:
- `COWTAIL_CONFIG_PATH`

Example config:
```json
{
  "baseUrl": "https://your-cowtail.example/actions",
  "pushBearerToken": "replace-me",
  "timeoutMs": 10000
}
```

`baseUrl` is required. `pushBearerToken` is only required for authenticated commands such as `users list`, `users devices`, `push send`, `push test`, `roundup test`, and the `sources` and `maintenance` commands.

`cowtail config show` reports the resolved config path, whether the file was found, whether a base URL is configured, and whether a push token is configured without printing secret values.

Release builds embed the release version, such as `v1.2.3`, as the canonical CLI version. Local builds default to `dev` unless `COWTAIL_VERSION` is set.

## Planned command shape
- `cowtail version`
- `cowtail update`
- `cowtail alert create`
- `cowtail alert list`
- `cowtail alert show`
- `cowtail alert delete`
- `cowtail config validate`
- `cowtail config doctor`
- `cowtail config show`
- `cowtail fix create`
- `cowtail fix list`
- `cowtail fix show`
- `cowtail fix delete`
- `cowtail roundup test`
- `cowtail health show`
- `cowtail push send`
- `cowtail push test`
- `cowtail users devices`
- `cowtail users list`

## Examples
```bash
cowtail version

cowtail update --check

cowtail config show

cowtail config validate

cowtail config doctor

cowtail roundup test \
  --user-id '001612.bb9a2ce6d90341d880c8e6065c232aae.2317' \
  --from 2026-04-14 \
  --to 2026-04-14

cowtail health show

cowtail users list

cowtail users devices --user-id 001612.bb9a2ce6d90341d880c8e6065c232aae.2317

cowtail alert list --severity critical

cowtail fix list --scope reactive

cowtail alert create \
  --alertname KubePodCrashLooping \
  --severity warning \
  --namespace default \
  --status firing \
  --outcome fixed \
  --summary 'Deployment was crashlooping due to missing secret' \
  --action 'Patched secret reference and restarted deployment'

cowtail fix create \
  --alert-id abc123 \
  --description 'Patched RBAC and reconciled deployment' \
  --root-cause 'Missing ClusterRole rule' \
  --scope reactive

cowtail push test \
  --user-id '001612.bb9a2ce6d90341d880c8e6065c232aae.2317'
```

# Production smoke checks

Run these after a rollout has finished, before accepting it as healthy. Existing
container health checks only establish that each individual process is ready;
they do not detect two healthy deployments serving the same public domains.

## Docker host and public HTTP

From a checkout on the deployment Docker host (Python 3 and Docker required):

```sh
python3 scripts/check_production.py COOLIFY_APPLICATION_UUID --origin https://partyroom.lol
```

This read-only check fails unless there is exactly one healthy instance of each
production service, all in the same Compose project, and both deployment jobs
have exited successfully in that project. It discovers containers by the stable
application UUID in their names, across **all** Compose projects. Filtering by
only the latest Compose project would miss the orphan that caused the incident.
Stopped old deployments are allowed. Login rendering and the public session
endpoint are also checked. No Docker environment values or credentials are logged.

Keep the custom Coolify build/start commands on a stable project name when using
a GPU overlay; include `--project-name COOLIFY_APPLICATION_UUID` before
`-f docker-compose.yaml -f docker-compose.nvidia.yaml` (or `-f docker-compose.amd.yaml`). Changing the project name
alone does not clean up existing projects. Inspect and stop confirmed old stacks
without deleting their data volumes.

## Live vocals

For a deployment with the bundled LiveKit server, append `--livekit` to the
container check above. The check includes the single healthy LiveKit instance
in the active project. The [Compose settings](../README.md#production-and-coolify)
separate signaling from media. A healthy signaling endpoint alone cannot prove
that a guest can hear a singer.

### Choose the media route

A public [Cloudflare Tunnel hostname](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/)
can carry [WebSocket signaling](https://developers.cloudflare.com/network/websockets/)
through Traefik to port 7880. Verify the matching hostname and proxy route before
adding a new one. The browser also needs a working path to the media address
that LiveKit advertises. Pick one of the following routes.

- **Direct forwarding.** If the router has inbound public IPv4 connectivity,
  forward UDP 7882 and TCP 7881 to the same ports on the Docker host. Set
  `LIVEKIT_NODE_IP` to the public address and `LIVEKIT_MEDIA_BIND_IP` to the
  host's reserved LAN address. Test from the LAN as well as outside it. This
  route exposes the home public IP to participants and may require NAT loopback.
- **VPS forwarding.** If the ISP uses carrier-grade NAT or the home IP should
  stay private, choose a nearby VPS with a public IPv4 address and a suitable
  transfer allowance. Connect the Docker host out to the VPS using
  [WireGuard](https://www.wireguard.com/quickstart/#nat-and-firewall-traversal-persistence).
  Set `LIVEKIT_NODE_IP` to the VPS public address and `LIVEKIT_MEDIA_BIND_IP`
  to the Docker host's WireGuard address. Bring up that interface before Compose.
  Use a stateful [TCP/UDP proxy](https://nginx.org/en/docs/stream/ngx_stream_proxy_module.html)
  on the VPS for UDP 7882 and TCP 7881, targeting those same ports over WireGuard.
  Restrict forwarding to these services. Verify replies return through the VPS.
  This adds a network hop in each direction. Measure latency with actual singers.

If access from restrictive networks is required, also plan a reachable
[TURN/TLS fallback](https://docs.livekit.io/transport/self-hosting/deployment/).
The bundled configuration provides direct UDP and TCP media only.

### Verify the media path before enabling vocals

Run these checks with a private test room on a staging deployment using the
intended public routes. Repeat after rollout. The loopback tests in CI exercise
the browser and LiveKit, but cannot verify a public proxy or connector.

Confirm the signaling hostname accepts secure WebSockets to LiveKit on 7880.
For a forwarding VPS, verify the advertised address is the VPS public IP and
that each media route targets an address reachable from the connector. Keep
the development server and its test credentials off the public network.

1. Join a room from two devices, one on cellular and one on Wi-Fi. Use headphones.
   Verify both join muted and can enable sound without granting mic access.
2. Unmute one device. Verify the other hears audio and sees the singer. Check
   the browser's WebRTC statistics for a selected candidate pair and increasing
   inbound audio bytes. Record the candidate address, transport and round-trip
   time. Repeat from the other device. Confirm UDP 7882 normally and TCP 7881
   with UDP unavailable on a test client. Have both singers unmute together
   and verify that a third, muted listener hears both.
3. Enable delay or reverb, mute, then change visitor microphone permission.
   Verify the listener hears the effect, mute releases capture and both devices
   rejoin muted with the new permissions. Confirm visitors can still hear the host.
4. Check LiveKit startup logs for a UDP receive-buffer warning and verify
   packet loss under realistic concurrency before changing host-wide settings.

### Large HTTP uploads

Cloudflare's [upload limit](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/)
applies per proxied HTTP request. WebRTC vocals and media downloads are separate.
Worker artifact uploads already use the internal Convex origin.

For a public upload endpoint that needs larger requests, use resumable chunks
or a dedicated **DNS-only** hostname pointing directly at the VPS. Terminate
HTTPS there and proxy the designated upload route over WireGuard. Preserve the
application's authentication and size limits. Use a valid origin certificate,
restrict what the VPS can reach and confirm the application accepts the new
hostname. Test with an authenticated upload larger than the proxy limit, then
verify the stored size and checksum. Switching only the origin behind a
Cloudflare-proxied record leaves Cloudflare's request limit in effect.

## Authenticated room creation

In the Codex computer-use REPL, with a signed-in Partyroom tab:

```js
const { checkRoomCreation } = await import("/absolute/path/to/partyroom/scripts/check-room-creation.mjs");
await checkRoomCreation(tab);
```

The check clicks the real Create room button, waits for the room to open, reloads
it, then confirms it appears in Your rooms and rejects browser errors emitted during
the check. A successful login page or HTTP 200
alone is insufficient: the incident failed at the authenticated Convex mutation.
One empty room is created; the app's normal empty-room expiry cleans it up.
New empty-room timers expire after 24 hours. Timers scheduled before this change
retain their original ten-minute deadline until the room is occupied again.
The account must have room-creation access (including Premium when that ships).
Credentials are supplied through normal sign-in, never committed or printed.

These are explicit smoke checks, not an unattended monitor. For unattended runs,
provide a dedicated test account and a browser runner, and invoke the Docker-host
check from the release runner too. Do not rely on Coolify's post-deployment hook
as a failure gate: in Coolify 4.4.6 it marks the deployment complete first and logs
post-command failures without failing the deployment.

## Media processing

For a release touching workers or media orchestration, add the agreed test song
in the browser and verify source resolution, download, separation, final video,
advancing playback, and synchronized lyrics. Video readiness alone does not prove
that the asynchronous lyric enrichment finished successfully. Keep this heavier
check separate from the fast room-creation smoke.

## Regression tests

```sh
python3 -m unittest discover -s scripts -p test_check_production.py -v
```

Includes duplicate backends in different projects, unhealthy/restarting services,
missing services, failed/unfinished deployment jobs, and stopped old deployments.

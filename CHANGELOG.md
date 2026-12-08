# Changelog

## 4.7.0 - 2026-12-08
### Changed
- **Escalating reconnect backoff** — after a session ends the plugin now waits 5 s, then 30 s, then 2 min, then at most 5 min between attempts (was a fixed 5 s, or 30 s after ECONNRESET). This applies to every way a session can end: `ETIMEDOUT`, `EHOSTUNREACH`, `ECONNRESET`, "Connection ended" by the unit and the dead-socket detector. The backoff only drops back to 5 s after a session that stayed authenticated for at least 60 s, so a unit that accepts and then drops the session right away is no longer hammered every few seconds. `ECONNRESET` still never retries within 30 s.
- Each reconnect line now logs the wait, the attempt number, how long the previous session was up and the last socket error, e.g. `Trying to reconnect in 30s (attempt 2, previous session up 4s, last error ETIMEDOUT)...`.
### Fixed
- **No more "Unhandled error thrown inside write handler"** — every HomeKit get/set handler is now wrapped: a failure (no connection yet, `read ECONNRESET`, a rejected command) is logged as `<handler> failed: <reason>` and returned to HomeKit as `SERVICE_COMMUNICATION_FAILURE` ("No Response"), instead of Homebridge reporting an unhandled plugin error.
- **Commands no longer hang when the unit ends the session cleanly** — a command still waiting for the AC's confirmation (e.g. `Active=1`) is now rejected when the session ends without a socket error ("Connection ended", a `close` without `end`, the dead-socket detector or a reconnect), not only on a socket error. HomeKit gets "No Response" right away instead of a write that never completes. Each command is called back exactly once, and it is not resent after the reconnect, so a stale command can never reach the unit later. Covered by `npm test` (`test/pending-commands.test.js`, a fake socket, no Homebridge needed).
- Only one reconnect timer can be pending at a time, and events from a socket that has already been replaced are ignored, so a late `close` can no longer start a second, parallel reconnect loop.

## 4.6.0 - 2026-12-01
### Added
- **Room temperature from Plugwise** — new optional `plugwise_zone` setting. The plugin polls a JSON endpoint (default: the local energy dashboard at `http://127.0.0.1:8080/api/now`) once a minute and shows `pw.zone.<zone>.temperature` as the current temperature instead of the AC's own sensor, which reads several degrees too high near the ceiling. The heating/cooling/idle state uses the same value. Falls back to the AC sensor when the endpoint is unreachable or the value is older than `room_temperature_max_age` (default 20 min, because the energy logger only re-stores unchanged values every 15 min). Optional `room_temperature_url` overrides the endpoint.
### Changed
- Current temperature now has a resolution of 0.1 °C (was 1 °C).

## 4.5.0 - 2026-06-05
### Fixed
- **Switches no longer reappear after power-off** — after the clean-slate reset on power-off the AC echoes back its last active state (e.g. `COMODE=SoftCool`), which previously re-lit the Comfort / VirusDoc / swing switches when navigating to the tile. A `_switchesReset` guard now filters those echoes until the next power-on.
- **Remote / Samsung-app power-off now resets switches** — `_resetSwitchesUI()` is now also triggered from the state-update path (not only the HomeKit setter), so switches are cleared even when the AC is turned off outside of HomeKit.
### Changed
- **Application-layer heartbeat replaces dead-socket detector as primary keep-alive** — after authentication a `DeviceState` request is sent every 30 s (configurable via `keep_alive.heartbeat_interval`, default 30 000 ms). This replicates what `net-keepalive` TCP probes did: keeps router NAT tables alive and prevents the AC's WiFi module from sleeping, so the connection is maintained indefinitely and the AC can be turned on from the Home app at any time — even after the cooling has been off for an extended period.
- **`dead_socket_timeout` default reduced to 3 min** (was 60 min). With heartbeats flowing every 30 s a live connection always has recent data; 3 min gives three missed beats before a forced reconnect.
- **TLS connect timeout raised to 90 s** (was 30 s). The macOS TCP ETIMEDOUT fires at ~75 s for fully-unreachable hosts, so the OS handles those cases first; the 90 s timer only catches the TLS-hang scenario (TCP connected, handshake stalled).
- **ECONNRESET reconnect backoff: 30 s** (was 5 s). When the AC resets an incoming connection — typically because it still tracks a phantom session from a previous rapid-reconnect loop — backing off gives it time to clear internal state before the next attempt.
- **FastCool simplified to a single native TurboMode period** — the AC auto-reverts after ~30 min; the plugin detects the `COMODE=Off` event and cleanly ends the routine (restores previous temp + Auto fan). The previous 4-period / 2-hour loop is removed. A 35-min safety timer fires if the revert event is missed.

## 4.4.0 - 2026-06-01
### Changed
- Removed `net-keepalive` (and its transitive `ffi-napi` / `ref-napi` native dependencies). Low-level TCP keepalive tuning (`TCP_KEEPINTVL` / `TCP_KEEPCNT`) is replaced by an application-layer dead-socket detector: the plugin tracks the timestamp of the most recent line received from the AC, and if no data has come in for `dead_socket_timeout` ms (default 60 min) it destroys the socket so the existing reconnect flow takes over. The detector is fully passive — no commands are sent to the AC for the purpose of probing, so it cannot trigger AC beeps. Default chosen as a safety net only; Node's `socket.setKeepAlive(true, initial_delay)` plus the OS-level TCP keepalive (~10 min on macOS) handles the common dead-socket cases first.
- Plugin is now pure-JavaScript: no native modules to compile, install is faster and works out of the box on every supported Node.js version.
### Added
- `keep_alive.dead_socket_timeout` config option (milliseconds, default 3600000 = 60 min). Set to 0 to disable the application-layer detector entirely and rely solely on TCP keepalive.
### Deprecated
- `keep_alive.interval` and `keep_alive.probes` config options no longer have any effect (a one-time notice is logged at startup if either is set). They can be safely removed from `config.json`.

## 4.3.0 - 2026-05-29
### Added
- FastCool switch (`AC_FUN_COMODE=TurboMode`) — runs the AC's native turbo mode. Since the unit auto-cancels TurboMode after ~30 min, the routine re-issues it for 4 periods (~2 hours of sustained turbo), then returns to normal cooling at the remembered target temp with Auto fan. Re-issue is event-driven on the AC's auto-revert push, with a 32-min safety timer as fallback. Switching FastCool on powers the AC on first if it was off. A manual temp/fan change cancels the routine.
- Clean-slate auto-reset on power off — when the AC is switched off via Home or a HomeKit automation, lingering modes are reset to mimic the dumb remote's behaviour: Comfort/FastCool (`COMODE`), VirusDoc (`SPI`) and swing (`Direction`) are set off. Only modes actually active are sent (each command beeps once on the unit). Scoped to app/HomeKit power-offs; the IR remote already resets itself.
### Notes
- FastCool and Comfort share `AC_FUN_COMODE` and are therefore mutually exclusive; turning Comfort on cancels a running FastCool routine.
- The AC rejects batched multi-attribute commands with `ErrorCode 210`, so reset commands are sent sequentially — there is no zero-beep path.

## 4.1.0 - 2026-05-27
### Added
- Horizontal swing switch (`AC_FUN_DIRECTION=SwingLR`) and Vertical swing switch (`AC_FUN_DIRECTION=SwingUD`), replacing the single `SwingMode` characteristic. Both can be combined; the setter writes `Direction.All` when both are on (emitted only on AC models that support it — on models without `All`, the switches behave mutually exclusive).
- `ConfiguredName` characteristic on every extra Switch service (Comfort, VirusDoc, Horizontaal, Verticaal) — workaround for the HomeKit bug where additional services on one accessory all inherit the accessory name in the Home app.
### Changed
- Reordered service tiles so Horizontaal/Verticaal sit on row 1 and Comfort/VirusDoc on row 2 in the Home-app grid.
- `.npmignore` excludes `.claude/`, `NOTES.md`, `*.tgz` from the published package.

## 4.0.0 - 2026-05-16
### Added
- VirusDoc (UV sterilisation) switch per AC unit — via `AC_ADD_SPI` attribute
- Comfort (SoftCool) switch per AC unit — via `AC_FUN_COMODE` attribute
### Changed
- Migrated to Homebridge v2 API: replaced deprecated `characteristic.on('get'/'set', callback)` with `onGet`/`onSet` and Promise-based setters
- Compatible with Homebridge v1.8+ and v2.x
- Updated minimum Node.js requirement to v18.15.0

## 3.1.0
### Added
- keep_alive configuration option

## 3.0.0 - 18.11.2018
### Added
- Support for controlling oscillation
### Improved
- Improve response time by introducing local cache for AC state
- Improve error handling
- Improve reconnecting after power loss, networking issues etc.
- Improve project structure

## 1.0.3 - 25.10.2018
### Fixed
- Fix for not reconnecting after socket closes

## 1.0.2 - 14.10.2018
### Fixed
- Fix for connection error caused by too weak DH key

## 1.0.1 - 09.10.2018
### Fixed
- Fix wrong command name in documentation
- Fix crash during reconnection

## 1.0.0 - 08.10.2018
Initial release

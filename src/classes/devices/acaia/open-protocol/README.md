# Acaia Open Protocol (TypeScript)

A TypeScript implementation of Acaia's published [Open Protocol v1.0](https://github.com/acaia/AcaiaSDK/blob/0078229745e62d36adbc32174f65abb1811af2a3/protocol/acaia-open-protocol.md) (spec pinned at commit `0078229`). It covers the bytes only: no Bluetooth, no Angular, no app state. The app's Bluetooth layer moves the bytes, and this module says what they mean and what to send.

**Status: not wired into the app.** The current driver (`../acaia.ts`, `../decoder.ts`) is unchanged. This branch sits on top of PR #1231, so the four Pyxis2 fixes are still in the driver, and the module carries tests that fail if any of them comes back. It is meant as a drop-in for Beanconqueror 9.0's rewrite.

## What's in it

| File | Spec | What it does |
| --- | --- | --- |
| `frame.ts` | §3 | Message types, checksum, encoding a frame |
| `frame-reader.ts` | §3.2 | Turns notification chunks into frames. Only `08` and `0C` carry a length byte, `0D` is fixed at 2 bytes, and every other type is skipped by its header (this is what makes the Pyxis2 `0x33` frames harmless). Validates checksums. |
| `messages.ts` | §6 | Event items (weight, timer, battery; key and ack items skipped), status messages, Pyxis2 timer messages. Weights keep the raw integer, and `formatWeight` gives an exact decimal string. |
| `models.ts` | §2, §7 | Name → model (longest prefix, ASCII-only case folding), the per-model rules, and the three service/characteristic sets including the ST `FE40` one |
| `commands.ts` | §5 | The only commands an app may send, byte for byte. `TimerCounter` gives the per-connection timer counter. |
| `connection.ts` | §2.3, §4, §5.5 | Timings and helpers: MTU before notifications, identify → 150 ms → notification request, re-identify every 1 s until data arrives, lost after 5 s without a valid frame, 250 ms between timer commands, write without response |
| `scale-decoder.ts` | §6.5–6.8 | One decoder per connection. Applies the model rules: status unit offset, Cinco/Pyxis decimals from the status unit, Pyxis2 timer messages. |

## Using it

```ts
import {
  rulesForName, ScaleDecoder, identifyCommand, notificationRequestCommand,
  tareCommand, timerCommand, TimerAction, TimerCounter, isConnectionLost,
  NOTIFICATION_REQUEST_DELAY_MS, weightValue,
} from './open-protocol';

const rules = rulesForName(device.name); // null → not an Acaia scale
let decoder = new ScaleDecoder(rules);
const timerCounter = new TimerCounter(); // new one per connection

// after connect + MTU request + startNotification (write everything without response):
write(identifyCommand());
setTimeout(() => write(notificationRequestCommand()), NOTIFICATION_REQUEST_DELAY_MS);

onNotification((bytes: Uint8Array) => {
  const result = decoder.feed(bytes);
  decoder = result.decoder;
  if (result.validFrames > 0) lastFrameAt = Date.now();
  for (const reading of result.readings) {
    if (reading.kind === 'weight') setWeight(weightValue(reading));
  }
});

// every second: if (isConnectionLost(lastFrameAt, Date.now())) disconnect and reconnect.
// Pyxis2/Onyx start: if stopped, send RESET, wait 250 ms, then START.
write(timerCommand(TimerAction.START, timerCounter.take()));
```

## Tests

```
ng test --browsers=ChromeHeadless --watch=false --include 'src/classes/devices/acaia/**/*.spec.ts'
```

- `__tests__/vectors.spec.ts` runs every case of Acaia's official test vectors: checksums, every command frame, frame reception including split, garbage and bad-checksum input, event items, status messages, and model names.
- `__tests__/pyxis2-regressions.spec.ts` covers the bugs found on a real Pyxis2 in PR #1231:
  - the ST service UUIDs;
  - write without response;
  - `0x33` frames (including one split across notifications);
  - a full captured pour (`pyxis2-pour.json`, 1386 notifications), checked weight by weight against Acaia's reference Python implementation and ending at 45.92 g (scale display 45.89 g);
  - the 5 s silent-scale rule.

  Re-adding the `0x33` length-byte bug makes three of them fail.

## Licences

The spec is CC BY 4.0. The vector files in `__tests__/vectors/` are copied unchanged from [acaia/AcaiaSDK](https://github.com/acaia/AcaiaSDK/tree/0078229745e62d36adbc32174f65abb1811af2a3/protocol/vectors) under the Apache License 2.0. The code here was written from the spec, using Acaia's Python reference for behaviour.

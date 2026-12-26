/**
 * Regression tests for the bugs found with a Pyxis2 (ACAIAS-P, ST module) on
 * PR #1231, so that this module does not bring any of them back:
 * - 0c9dc63: Pyxis2 offers the FE40 service, FE42 notify / FE41 write.
 * - 82fc480: FE41 only accepts Write Without Response.
 * - f641725: cmd 0x33 frames have no length byte; reading one dropped most weights.
 * - 667704c: the scale can go silent while the link stays up; detect it and reconnect.
 */
import {
  CONNECTION_TIMEOUT_MS,
  formatWeight,
  isConnectionLost,
  rulesForName,
  SCALE_SERVICES,
  ScaleDecoder,
  ScaleModel,
  ScaleReading,
  shouldRetryIdentify,
  WeightReading,
  weightValue,
  WRITE_WITHOUT_RESPONSE,
} from '../index';
import { hex } from './hex';
import pour from './pyxis2-pour.json';

// Pairs captured from the Pyxis2 while water was poured (also in decoder.spec.ts).
// Byte 3 of each cmd 0x33 frame is the weight's low byte, not a length.
const POUR_NOTIFICATIONS = [
  'ef dd 33 ef 03 00 00 02 0c 01 05 00 f2 14',
  'ef dd 0c 08 05 ef 03 00 00 02 0c f9 14',
  'ef dd 33 f4 03 00 00 02 0d 01 05 00 f7 15',
  'ef dd 0c 08 05 f4 03 00 00 02 0d fe 15',
  'ef dd 33 fa 03 00 00 02 0c 01 06 00 fd 15',
  'ef dd 0c 08 05 fa 03 00 00 02 0c 04 14',
  'ef dd 33 01 04 00 00 02 0c 01 06 00 04 16',
  'ef dd 0c 0c 05 01 04 00 00 02 0c 07 00 06 01 1c 16',
];

const PYXIS2_NAME = 'ACAIAS-P1A2B';

function pyxis2Decoder(): ScaleDecoder {
  const rules = rulesForName(PYXIS2_NAME);
  if (rules === null) {
    throw new Error('Pyxis2 name not recognized');
  }
  return new ScaleDecoder(rules);
}

function decodeAll(notifications: string[]): {
  readings: ScaleReading[];
  validFrames: number;
  errors: number;
} {
  let decoder = pyxis2Decoder();
  const readings: ScaleReading[] = [];
  let validFrames = 0;
  let errors = 0;
  for (const notification of notifications) {
    const result = decoder.feed(hex(notification));
    decoder = result.decoder;
    readings.push(...result.readings);
    validFrames += result.validFrames;
    errors += result.errors.length;
  }
  return { readings, validFrames, errors };
}

function weights(readings: ScaleReading[]): WeightReading[] {
  return readings.filter(
    (reading): reading is WeightReading => reading.kind === 'weight',
  );
}

describe('Acaia Open Protocol: Pyxis2 regressions (PR #1231)', () => {
  describe('model and service (0c9dc63, 82fc480)', () => {
    it('identifies ACAIAS-P as Pyxis2, not Umbra, so timer commands are allowed', () => {
      const rules = rulesForName(PYXIS2_NAME);

      expect(rules?.model).toBe(ScaleModel.PYXIS_2);
      expect(rules?.hasTimer).toBe(true);
      expect(rules?.needsHeartbeat).toBe(false);
      expect(rules?.statusUnitOffset).toBe(4);
      expect(rules?.decimalsFromStatus).toBe(false);
      expect(rules?.resetBeforeStart).toBe(true);
    });

    it('lists the ST FE40 service with FE42 notify and FE41 write', () => {
      const st = SCALE_SERVICES.find((service) =>
        service.service.startsWith('0000FE40'),
      );

      expect(st?.notify).toBe('0000FE42-8E22-4541-9D4C-21EDAE82ED19');
      expect(st?.write).toBe('0000FE41-8E22-4541-9D4C-21EDAE82ED19');
    });

    it('writes without response', () => {
      expect(WRITE_WITHOUT_RESPONSE).toBe(true);
    });
  });

  describe('cmd 0x33 frames (f641725)', () => {
    it('keeps every weight that follows a cmd 0x33 frame', () => {
      const { readings } = decodeAll(POUR_NOTIFICATIONS);

      expect(weights(readings).map(weightValue)).toEqual([
        10.07, 10.12, 10.18, 10.25,
      ]);
    });

    it('keeps a weight when the cmd 0x33 frame is split across notifications', () => {
      const [first, second] = POUR_NOTIFICATIONS;

      const { readings } = decodeAll([
        first.slice(0, 17),
        first.slice(18),
        second,
      ]);

      expect(weights(readings).map(weightValue)).toEqual([10.07]);
    });

    it('decodes the whole captured pour like the reference implementation', () => {
      const { readings, validFrames, errors } = decodeAll(pour.chunks);
      const decoded = weights(readings).map(formatWeight);

      expect(decoded).toEqual(pour.expected.weights);
      expect(validFrames).toBe(pour.expected.validFrames);
      expect(errors).toBe(pour.expected.errors);
      // Ali weighed 45.89 g on the scale display at the end of this pour.
      expect(decoded[decoded.length - 1]).toBe('45.92');
    });

    it('delivers a weight about every 0.1 s during the pour', () => {
      // The old decoder delivered 41 weights in this pour, with gaps up to 2 s.
      const { readings } = decodeAll(pour.chunks);

      expect(weights(readings).length).toBeGreaterThan(550);
    });

    it('reads Pyxis2 status unit at offset 4 and timer messages', () => {
      const { readings } = decodeAll(pour.chunks);
      const status = readings.find((reading) => reading.kind === 'status');
      const timerStates = readings
        .filter((reading) => reading.kind === 'timer-state')
        .map((reading) =>
          reading.kind === 'timer-state' ? reading.state : null,
        );

      expect(status).toEqual({
        kind: 'status',
        status: { batteryPercent: 0x4f, unit: 'g' },
      });
      expect(timerStates).toEqual(['running', 'stopped']);
    });
  });

  describe('silent scale (667704c)', () => {
    const lastFrameAt = 100_000;

    it('is not lost while frames keep arriving', () => {
      expect(
        isConnectionLost(lastFrameAt, lastFrameAt + CONNECTION_TIMEOUT_MS),
      ).toBe(false);
    });

    it('is lost once no frame has arrived for 5 s, even if writes still succeed', () => {
      expect(
        isConnectionLost(lastFrameAt, lastFrameAt + CONNECTION_TIMEOUT_MS + 1),
      ).toBe(true);
      expect(CONNECTION_TIMEOUT_MS).toBe(5000);
    });

    it('re-identifies instead of reconnecting before the first frame', () => {
      expect(isConnectionLost(null, lastFrameAt + 60_000)).toBe(false);
      expect(shouldRetryIdentify(lastFrameAt, null, lastFrameAt + 1000)).toBe(
        true,
      );
      expect(shouldRetryIdentify(lastFrameAt, null, lastFrameAt + 999)).toBe(
        false,
      );
      expect(
        shouldRetryIdentify(lastFrameAt, lastFrameAt + 10, lastFrameAt + 5000),
      ).toBe(false);
    });
  });
});

/**
 * Turns notification bytes from one connected scale into readings, applying the model
 * rules: weight decimals from the status unit on Cinco and Pyxis (section 6.7), the unit
 * offset of status messages (section 6.5), and Pyxis2 timer messages (section 6.8).
 *
 * The decoder is a value: `feed` returns the decoder for the next notification. Create a
 * new one for every connection.
 */
import { MessageType } from './frame';
import { FrameError, FrameReader } from './frame-reader';
import {
  BatteryReading,
  readEventItems,
  readStatus,
  readTimerMessage,
  StatusReading,
  TimerReading,
  TimerState,
  WeightReading,
  WeightUnit,
  withStatusDecimals,
} from './messages';
import { ModelRules } from './models';

export type ScaleReading =
  | WeightReading
  | TimerReading
  | BatteryReading
  | { readonly kind: 'status'; readonly status: StatusReading }
  | { readonly kind: 'timer-state'; readonly state: TimerState };

export interface DecodeResult {
  readonly decoder: ScaleDecoder;
  readonly readings: ScaleReading[];
  /** Number of valid frames, to feed the connection-lost check (section 4). */
  readonly validFrames: number;
  readonly errors: FrameError[];
}

export class ScaleDecoder {
  constructor(
    public readonly rules: ModelRules,
    private readonly reader: FrameReader = new FrameReader(),
    /** Unit from the most recent status message, if the model reports it. */
    public readonly statusUnit: WeightUnit | null = null,
  ) {}

  public feed(notification: ArrayLike<number>): DecodeResult {
    const { reader, results } = this.reader.feed(notification);
    let statusUnit = this.statusUnit;
    const readings: ScaleReading[] = [];
    const errors: FrameError[] = [];
    let validFrames = 0;
    for (const result of results) {
      if (result.kind === 'error') {
        errors.push(result.error);
        continue;
      }
      validFrames++;
      const { payload } = result.frame;
      switch (result.frame.type) {
        case MessageType.STATUS: {
          const status = readStatus(payload, this.rules.statusUnitOffset);
          if (status !== null) {
            statusUnit = status.unit ?? statusUnit;
            readings.push({ kind: 'status', status });
          }
          break;
        }
        case MessageType.EVENT:
          for (const item of readEventItems(
            payload,
            this.rules.timerItemLength,
          )) {
            readings.push(
              item.kind === 'weight' && this.rules.decimalsFromStatus
                ? withStatusDecimals(item, statusUnit)
                : item,
            );
          }
          break;
        case MessageType.TIMER: {
          const state = this.rules.sendsTimerMessages
            ? readTimerMessage(payload)
            : null;
          if (state !== null) {
            readings.push({ kind: 'timer-state', state });
          }
          break;
        }
        default:
          break;
      }
    }
    return {
      decoder: new ScaleDecoder(this.rules, reader, statusUnit),
      readings,
      validFrames,
      errors,
    };
  }
}

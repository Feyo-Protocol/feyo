export type Random = () => number;

/** Small deterministic xorshift32 generator; zero is mapped to a non-zero state. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

export function fuzzSeed(): number {
  const fromEnvironment = process.env.FEYO_FUZZ_SEED;
  if (fromEnvironment === undefined) return 0x105f3e70;
  const parsed = Number(fromEnvironment);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 0xffff_ffff) {
    throw new Error("FEYO_FUZZ_SEED must be an unsigned 32-bit integer.");
  }
  return parsed;
}

export function fuzzIterations(): number {
  const fromEnvironment = process.env.FEYO_FUZZ_ITERATIONS;
  if (fromEnvironment === undefined) return 100;
  const parsed = Number(fromEnvironment);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100_000) {
    throw new Error("FEYO_FUZZ_ITERATIONS must be an integer from 1 through 100000.");
  }
  return parsed;
}

export function randomText(random: Random, maxLength = 256): string {
  const length = Math.floor(random() * (maxLength + 1));
  let value = "";
  for (let index = 0; index < length; index += 1) {
    // Include controls, delimiters, non-ASCII and printable characters.
    value += String.fromCharCode(Math.floor(random() * 0x100));
  }
  return value;
}

function shrinkText(value: string): string[] {
  const candidates = new Set<string>(["", value.slice(0, Math.floor(value.length / 2))]);
  for (let width = Math.floor(value.length / 2); width > 0; width = Math.floor(width / 2)) {
    for (let start = 0; start + width <= value.length; start += Math.max(1, width)) {
      candidates.add(value.slice(0, start) + value.slice(start + width));
    }
  }
  return [...candidates].filter((candidate) => candidate !== value);
}

function shrinkValue<T>(value: T): T[] {
  if (typeof value === "string") return shrinkText(value) as T[];
  if (Array.isArray(value)) return [[], value.slice(0, Math.floor(value.length / 2)), ...value.map((_, index) => value.filter((__, item) => item !== index))] as T[];
  if (typeof value === "number") return [0, Math.trunc(value / 2)].filter((candidate) => candidate !== value) as T[];
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const candidates: Record<string, unknown>[] = [{}];
    for (const key of Object.keys(record)) {
      const without = { ...record };
      delete without[key];
      candidates.push(without);
      if (typeof record[key] === "string") candidates.push({ ...record, [key]: "" });
      else candidates.push({ ...record, [key]: null });
    }
    return candidates.filter((candidate) => JSON.stringify(candidate) !== JSON.stringify(value)) as T[];
  }
  return [];
}

/**
 * Run a deterministic property and greedily remove input chunks while a failure
 * still reproduces. The thrown error includes seed, iteration, input and shrink.
 */
export async function checkProperty<T>(options: {
  name: string;
  seed: number;
  baseSeed?: number;
  iterations: number;
  generate: (random: Random, index: number) => T;
  check: (input: T) => void | Promise<void>;
  shrink?: (input: T) => T[];
}): Promise<void> {
  const random = seededRandom(options.seed);
  for (let index = 0; index < options.iterations; index += 1) {
    const input = options.generate(random, index);
    try {
      await options.check(input);
    } catch (cause) {
      let smallest = input;
      let changed = true;
      let attempts = 0;
      while (changed && attempts < 128) {
        changed = false;
        attempts += 1;
        const candidates = options.shrink ? options.shrink(smallest) : shrinkValue(smallest);
        for (const candidate of candidates) {
          try {
            await options.check(candidate);
          } catch {
            smallest = candidate;
            changed = true;
            break;
          }
        }
      }
      const message = [
        `Fuzz property failed: ${options.name}`,
        `seed=${(options.baseSeed ?? options.seed) >>> 0}`,
        `propertySeed=${options.seed >>> 0}`,
        `iteration=${index}`,
        `input=${JSON.stringify(input)}`,
        `shrunk=${JSON.stringify(smallest)}`,
        `cause=${cause instanceof Error ? cause.message : String(cause)}`,
      ].join("\n");
      throw new Error(message, { cause });
    }
  }
}

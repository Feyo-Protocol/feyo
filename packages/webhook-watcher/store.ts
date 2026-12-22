import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { isValidStellarPublicKey, parseStellarDestination } from "../../src/lib/stellar/address";
import { parsePaymentAmount } from "../../src/lib/payments/money";
import type { IncomingPayment } from "../../src/lib/stellar/incoming-payments";

export interface FailedDelivery {
  account: string;
  payment: IncomingPayment;
  attempts: number;
  failedAt: string;
}

export interface WatcherStore {
  loadPosition(account: string): Promise<string | null>;
  setPosition(account: string, operationId: string): Promise<void>;
  markDelivered(account: string, operationId: string): Promise<void>;
  recordFailedAndAdvance(account: string, payment: IncomingPayment, attempts: number): Promise<void>;
  listFailed(account?: string): Promise<FailedDelivery[]>;
  removeFailed(account: string, operationId: string): Promise<void>;
}

interface AccountState {
  position: string | null;
  failed: FailedDelivery[];
}

interface WatcherState {
  version: 1;
  accounts: Record<string, AccountState>;
}

const operationIdPattern = /^[0-9]{1,20}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const amountPattern = /^(?:0|[1-9]\d*)\.\d{7}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyState(): WatcherState {
  return { version: 1, accounts: {} };
}

function emptyAccount(): AccountState {
  return { position: null, failed: [] };
}

function validPosition(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && operationIdPattern.test(value));
}

function validPayment(value: unknown, account: string): value is IncomingPayment {
  if (!isRecord(value)) return false;
  const { operationId, pagingToken, transactionHash, from, to, amount, asset, createdAt } = value;
  const destination = parseStellarDestination(to);
  if (
    typeof operationId !== "string" ||
    !operationIdPattern.test(operationId) ||
    pagingToken !== operationId ||
    typeof transactionHash !== "string" ||
    !hashPattern.test(transactionHash) ||
    typeof from !== "string" ||
    !isValidStellarPublicKey(from) ||
    !destination ||
    destination.baseAddress !== account ||
    typeof amount !== "string" ||
    !amountPattern.test(amount) ||
    !parsePaymentAmount(amount).ok ||
    typeof createdAt !== "string" ||
    Number.isNaN(Date.parse(createdAt)) ||
    !isRecord(asset)
  ) {
    return false;
  }
  if (asset.type === "native") {
    return asset.code === "XLM" && asset.issuer === undefined;
  }
  return asset.type === "issued" &&
    typeof asset.code === "string" &&
    /^[A-Za-z0-9]{1,12}$/.test(asset.code) &&
    isValidStellarPublicKey(asset.issuer);
}

function parseFailed(value: unknown, account: string): FailedDelivery | null {
  if (!isRecord(value) || value.account !== account || !validPayment(value.payment, account)) return null;
  if (
    !Number.isSafeInteger(value.attempts) ||
    (value.attempts as number) < 1 ||
    typeof value.failedAt !== "string" ||
    Number.isNaN(Date.parse(value.failedAt))
  ) {
    return null;
  }
  return {
    account,
    payment: value.payment,
    attempts: value.attempts as number,
    failedAt: value.failedAt,
  };
}

function parseState(value: unknown): WatcherState {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.accounts)) {
    throw new Error("Watcher state file has an unsupported or malformed shape.");
  }
  const accounts: Record<string, AccountState> = {};
  for (const [account, raw] of Object.entries(value.accounts)) {
    if (!isValidStellarPublicKey(account) || !isRecord(raw) || !validPosition(raw.position) || !Array.isArray(raw.failed)) {
      throw new Error("Watcher state file contains an invalid account record.");
    }
    const failed = raw.failed.map((item) => parseFailed(item, account));
    if (failed.some((item) => item === null)) {
      throw new Error("Watcher state file contains an invalid failed message.");
    }
    accounts[account] = { position: raw.position, failed: failed as FailedDelivery[] };
  }
  return { version: 1, accounts };
}

function positionAfter(current: string | null, next: string): boolean {
  return current === null || BigInt(next) >= BigInt(current);
}

/** JSON state is replaced atomically; the legacy single-account shape is migrated on first read. */
export class FileWatcherStore implements WatcherStore {
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly path: string, private readonly legacyAccount?: string) {}

  async loadPosition(account: string): Promise<string | null> {
    this.assertAccount(account);
    return this.exclusive(async () => {
      const { state, migrated } = await this.readState();
      if (migrated) await this.writeState(state);
      return state.accounts[account]?.position ?? null;
    });
  }

  async setPosition(account: string, operationId: string): Promise<void> {
    if (!operationIdPattern.test(operationId)) throw new Error("Invalid operation ID.");
    await this.updateAccount(account, (state) => {
      if (!positionAfter(state.position, operationId)) {
        throw new Error("Watcher position cannot move backwards.");
      }
      state.position = operationId;
    });
  }

  async markDelivered(account: string, operationId: string): Promise<void> {
    await this.setPosition(account, operationId);
  }

  async recordFailedAndAdvance(account: string, payment: IncomingPayment, attempts: number): Promise<void> {
    this.assertAccount(account);
    if (!validPayment(payment, account) || !Number.isSafeInteger(attempts) || attempts < 1) {
      throw new Error("Cannot save an invalid failed webhook message.");
    }
    await this.updateAccount(account, (state) => {
      if (!positionAfter(state.position, payment.operationId)) {
        throw new Error("Watcher position cannot move backwards.");
      }
      const previous = state.failed.find((item) => item.payment.operationId === payment.operationId);
      const entry: FailedDelivery = {
        account,
        payment,
        attempts: Math.max(attempts, previous?.attempts ?? 0),
        failedAt: new Date().toISOString(),
      };
      state.failed = [
        ...state.failed.filter((item) => item.payment.operationId !== payment.operationId),
        entry,
      ];
      state.position = payment.operationId;
    });
  }

  async listFailed(account?: string): Promise<FailedDelivery[]> {
    if (account !== undefined) this.assertAccount(account);
    return this.exclusive(async () => {
      const { state } = await this.readState();
      return Object.entries(state.accounts)
        .filter(([key]) => account === undefined || key === account)
        .flatMap(([, value]) => value.failed)
        .sort((left, right) => left.failedAt.localeCompare(right.failedAt));
    });
  }

  async removeFailed(account: string, operationId: string): Promise<void> {
    this.assertAccount(account);
    if (!operationIdPattern.test(operationId)) throw new Error("Invalid operation ID.");
    await this.updateAccount(account, (state) => {
      state.failed = state.failed.filter((item) => item.payment.operationId !== operationId);
    });
  }

  private async updateAccount(account: string, update: (state: AccountState) => void): Promise<void> {
    this.assertAccount(account);
    await this.exclusive(async () => {
      const { state } = await this.readState();
      const accountState = state.accounts[account] ?? emptyAccount();
      update(accountState);
      state.accounts[account] = accountState;
      await this.writeState(state);
    });
  }

  private async readState(): Promise<{ state: WatcherState; migrated: boolean }> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return { state: emptyState(), migrated: false };
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error("Watcher state file is not valid JSON.", { cause: error });
    }
    if (isRecord(parsed) && parsed.version === 1) return { state: parseState(parsed), migrated: false };
    if (isRecord(parsed) && typeof parsed.lastOperationId === "string" && operationIdPattern.test(parsed.lastOperationId)) {
      if (!this.legacyAccount) {
        throw new Error("Legacy watcher state needs FEYO_ACCOUNT to identify its account.");
      }
      this.assertAccount(this.legacyAccount);
      return {
        state: { version: 1, accounts: { [this.legacyAccount]: { position: parsed.lastOperationId, failed: [] } } },
        migrated: true,
      };
    }
    throw new Error("Watcher state file has an unsupported or malformed shape.");
  }

  private async writeState(state: WatcherState): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
    let file: Awaited<ReturnType<typeof open>> | undefined;
    let renamed = false;
    try {
      file = await open(temporary, "wx", 0o600);
      await file.writeFile(JSON.stringify(state), "utf8");
      await file.sync();
      await file.close();
      file = undefined;
      await rename(temporary, this.path);
      renamed = true;
      const directory = await open(dirname(this.path), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      if (file) await file.close();
      if (!renamed) {
        try {
          await unlink(temporary);
        } catch (cleanupError) {
          if (!isRecord(cleanupError) || cleanupError.code !== "ENOENT") {
            throw new AggregateError([error, cleanupError], "Watcher state save and temporary-file cleanup both failed.");
          }
        }
      }
      throw error;
    }
  }

  private assertAccount(account: string): void {
    if (!isValidStellarPublicKey(account)) throw new Error("Watcher account must be a valid Stellar G... public key.");
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const predecessor = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await predecessor;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

export function fileStore(path: string, legacyAccount?: string): FileWatcherStore {
  return new FileWatcherStore(path, legacyAccount);
}

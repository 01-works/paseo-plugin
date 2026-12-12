import { lstat, readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HeavyResult } from '../shared/heavy';

// 01-software의 compat FIFO만 읽는다. 슬롯 수를 줄인 뒤에도 기존 점유는 유지된다.
const lockPath = join(homedir(), '.cache', '01-software', 'heavy.lock');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function readSmall(file: string) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > 65536) throw new Error('Invalid lock file');
    return await readFile(file, 'utf8');
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

// 설정만 읽는다. 일반 대기열은 실행 항목을 압축해 내보내므로 실제 슬롯 번호를 추측하지 않는다.
export async function readConfiguredSlots(file = join(homedir(), '.config/bootstrap/heavy-slots')) {
  try {
    const value = (await readSmall(file))?.replace(/\n+$/, '');
    return value && /^[2-8]$/.test(value) ? Number(value) : 1;
  } catch { return null; }
}

function issueNumber(worktree: unknown) {
  return typeof worktree === 'string' ? worktree.match(/(?:^|[-/])issue-(\d{1,10})(?:[-/]|$)/)?.[1] : undefined;
}

function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid pid');
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

async function entries(dir: string) {
  try { return await readdir(dir); }
  catch (error) { if (!missing(error)) throw error; }
}

export async function readVerification(lock = lockPath): Promise<HeavyResult['verification']> {
  try {
    const config = (await readSmall(lock + '.slots'))?.trim();
    const capacity = config && /^[1-4]$/.test(config) ? Number(config) : 1;
    const running: NonNullable<HeavyResult['verification']>['running'] = [];
    const owners = new Set<string>();
    let detected = config !== undefined;
    for (const slot of [1, 2, 3, 4]) {
      const dir = slot === 1 ? lock : lock + '.slot-' + slot;
      const files = await entries(dir);
      if (!files) continue;
      detected = true;
      if (!files.length) continue;
      const id = /^owner-([a-f0-9-]+)\.json$/.exec(files[0])?.[1];
      if (!id || files.length !== 1) return null;
      const raw = await readSmall(join(dir, files[0]));
      if (raw === undefined) continue; // 조회 중 반환
      const owner = JSON.parse(raw);
      if (!alive(owner.pid)) continue;
      owners.add(id);
      const start = Date.parse(owner.acquiredAt ?? owner.startedAt);
      const issue = issueNumber(owner.worktree);
      running.push({ slot, long: owner.long === true, issue, started: Number.isFinite(start) ? start : null });
    }
    const tickets = await entries(lock + '.queue');
    if (!detected && !tickets) return undefined;
    let waiting = 0, earliest: bigint | undefined;
    let firstWaiting: NonNullable<HeavyResult['verification']>['firstWaiting'];
    for (const file of tickets ?? []) {
      const id = /^ticket-([a-f0-9-]+)\.json$/.exec(file)?.[1];
      // 슬롯 등록과 ticket 삭제 사이에 같은 작업이 양쪽에 보일 수 있다.
      if (!id || owners.has(id)) continue;
      const raw = await readSmall(join(lock + '.queue', file));
      if (raw === undefined) continue;
      const ticket = JSON.parse(raw);
      if (!/^\d+$/.test(ticket.queuedAt)) return null;
      if (!alive(ticket.waiterPid)) continue;
      waiting++;
      const rank = BigInt(ticket.queuedAt);
      if (earliest === undefined || rank < earliest) {
        earliest = rank;
        const start = Date.parse(ticket.startedAt);
        firstWaiting = { issue: issueNumber(ticket.worktree), long: ticket.long === true, queued: Number.isFinite(start) ? start : null };
      }
    }
    return { capacity, running, waiting, firstWaiting };
  } catch { return null; }
}

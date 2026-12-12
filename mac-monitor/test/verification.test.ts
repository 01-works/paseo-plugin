import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeavyReader } from '../server/heavy';
import { readConfiguredSlots, readVerification } from '../server/verification';
import { heavyResultSchema } from '../shared/heavy';

describe('검증 슬롯', () => {
  let dir: string, lock: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'monitor-')); lock = join(dir, 'heavy.lock'); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('일반 heavy의 설정을 읽으며 빈 설정과 조회 실패를 구분한다', async () => {
    expect(await readConfiguredSlots(lock)).toBe(1);
    await writeFile(lock, '3\n');
    expect(await readConfiguredSlots(lock)).toBe(3);
    await writeFile(lock, '9');
    expect(await readConfiguredSlots(lock)).toBe(1);
    expect(await readConfiguredSlots(dir)).toBeNull();
  });

  it('미사용, 설정만 있는 빈 슬롯, 읽지 못한 슬롯을 구분한다', async () => {
    expect(await readVerification(lock)).toBeUndefined();
    await writeFile(lock + '.slots', '2\n');
    expect(await readVerification(lock)).toEqual({ capacity: 2, running: [], waiting: 0 });
    await mkdir(lock);
    await writeFile(join(lock, 'owner-a.json'), '{');
    expect(await readVerification(lock)).toBeNull();
  });

  it('실제 슬롯 번호와 인수 시각을 쓰고, 중복·종료 대기자와 민감한 필드는 제외한다', async () => {
    await mkdir(lock + '.slot-2');
    await mkdir(lock + '.queue');
    await writeFile(lock + '.slots', '1');
    const owner = { pid: process.pid, long: true, token: 'hidden', worktree: '/private/fix-issue-42-title/apps/web',
      startedAt: '2026-01-01T00:00:00Z', acquiredAt: '2026-01-01T00:02:00Z' };
    await writeFile(join(lock + '.slot-2', 'owner-a.json'), JSON.stringify(owner));
    for (const id of ['a', 'b', 'c']) {
      await writeFile(join(lock + '.queue', 'ticket-' + id + '.json'), JSON.stringify({ ...owner, queuedAt: '123', waiterPid: id === 'c' ? 2147483647 : process.pid }));
    }
    const verification = await readVerification(lock);
    expect(verification).toEqual({ capacity: 1, waiting: 1,
      firstWaiting: { issue: '42', long: true, queued: Date.parse(owner.startedAt) },
      running: [{ slot: 2, issue: '42', long: true, started: Date.parse(owner.acquiredAt) }] });
  });

  it('큐 등록 시각이 없는 대기표는 집계하지 않고 조회 실패로 알린다', async () => {
    await mkdir(lock + '.queue');
    await writeFile(join(lock + '.queue', 'ticket-a.json'), JSON.stringify({ waiterPid: process.pid }));
    expect(await readVerification(lock)).toBeNull();
  });

  it.each(['compat', 'round-robin'])('%s 모드에서 별도 FIFO를 중복 집계하지 않는다', async mode => {
    const run = async () => JSON.stringify({ schema: 1, mode, paused: false, slots: [{ name: 'main', running: null, waiting: [], turns: null }] });
    const read = vi.fn(async () => null);
    const slots = vi.fn(async () => 3);
    const result = await new HeavyReader(run, Date.now, undefined, read, slots).get();
    expect(heavyResultSchema.parse(result).configuredSlots).toBe(mode === 'compat' ? 3 : undefined);
    expect(slots).toHaveBeenCalledTimes(mode === 'compat' ? 1 : 0);
    expect(read).toHaveBeenCalledTimes(mode === 'compat' ? 1 : 0);
    expect(heavyResultSchema.parse(result).verification).toBe(mode === 'compat' ? null : undefined);
    expect(result.status).toBe('ok');
  });
});

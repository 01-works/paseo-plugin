import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import type { HeavyItem, HeavyQueue, HeavyResult, HeavySlot } from '../shared/heavy';
import { useAgentNames } from './agents';
import { useHeavy } from './heavy-data';
import { findWorkspace, useWorkspaces, type WorkspaceInfo } from './workspaces';
import { Badge, Card, type Theme } from './visuals';

const SHOWN = 20;
// status --json 한 번이 약 0.2초의 CPU를 쓴다. 사이드바는 화면보다 드물게 읽는다.
export const SIDEBAR_INTERVAL = 60_000;
export const CARD_INTERVAL = 15_000;
// 실행 중인 작업이 이만큼 차례를 잡으면 눈에 띄게 한다. 끝나는 시각은 예측하지 않는다(같은 이름 이력이 거의 없어 맞지 않음).
export const LONG_RUN_SECONDS = 30 * 60;

export function duration(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  if (minutes < 1) return '1분 미만';
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? `${hours}시간${rest ? ` ${rest}분` : ''}` : `${minutes}분`;
}
const dead = (item: HeavyItem) => item.state.startsWith('dead:');
const age = (item: HeavyItem, now: number) => item.queued === null ? null : Math.max(0, now / 1000 - item.queued);

export function heavySummary(queue: HeavyQueue, now: number): { waiting: number; oldest: number | null } {
  const live = queue.slots.flatMap(slot => slot.waiting).filter(item => !dead(item));
  const ages = live.map(item => age(item, now)).filter((value): value is number => value !== null);
  return { waiting: live.length, oldest: ages.length ? Math.max(...ages) : null };
}
// compat 다중 실행은 첫 자리를 main, 추가 자리를 main-2·main-3으로 내보낸다. 검증 자리 등은 따로 보인다.
export const isRunSlot = (slot: HeavySlot) => /^main(-\d+)?$/.test(slot.name);
export function heavyRunning(queue: HeavyQueue): number {
  return queue.slots.filter(isRunSlot).filter(slot => slot.running && !dead(slot.running)).length;
}
// 예상 차례를 알면 그 순서, 모르면 등록 순서. 차례에 없는 줄(회수될 줄 등)은 뒤에 둔다.
export function orderedWaiting(slot: HeavySlot): HeavyItem[] {
  if (!slot.turns) return slot.waiting;
  const rank = new Map(slot.turns.map((id, index) => [id, index]));
  const position = (item: HeavyItem) => item.id === null ? Infinity : rank.get(item.id) ?? Infinity;
  return slot.waiting.map((item, index) => ({ item, index, at: position(item) }))
    .sort((a, b) => a.at === b.at ? a.index - b.index : a.at - b.at).map(entry => entry.item);
}

// 이 호스트에 있는 에이전트면 이름, 아니면 ID 앞자리.
type Names = Record<string, string>;
type OpenAgent = (agentId: string) => void;
type OpenWorkspace = (workspaceId: string) => void;
const supervisorName = (id: string | null, names: Names) => id === null ? '감독 확인 불가' : Object.hasOwn(names, id) ? names[id] : id.slice(0, 12);

// 이 호스트에서 찾은 감독만 세션을 연다. 구버전 앱에는 이동 기능이 없다.
function Supervisor({ theme, id, names, openAgent }: { theme: Theme; id: string | null; names: Names; openAgent?: OpenAgent }) {
  const c = theme.colors, name = supervisorName(id, names);
  if (!openAgent || id === null || !Object.hasOwn(names, id)) return <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: c.foregroundMuted, flexShrink: 1 }}>{name}</Text>;
  return <Pressable accessibilityRole="link" accessibilityLabel={`감독 세션 열기: ${name}`} hitSlop={6} onPress={() => openAgent(id)}
    style={({ pressed }) => ({ alignSelf: 'flex-start', maxWidth: '100%', borderRadius: 4, backgroundColor: pressed ? c.surface2 : undefined })}>
    <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: c.accent }}>{name}</Text>
  </Pressable>;
}

type RowContext = { theme: Theme; names: Names; workspaces: readonly WorkspaceInfo[]; openAgent?: OpenAgent; openWorkspace?: OpenWorkspace };
// 제목: workspace 이름 → 작업 폴더 이름 → 작업 ID. 제목이 있으면 작업 ID는 둘째 줄로 내린다.
function Title({ theme, item, workspace, openWorkspace }: { theme: Theme; item: HeavyItem; workspace: WorkspaceInfo | null; openWorkspace?: OpenWorkspace }) {
  const c = theme.colors;
  const label = workspace?.name ?? item.directory?.split('/').filter(Boolean).pop() ?? item.id ?? '작업 확인 불가';
  if (!workspace || !openWorkspace) return <Text selectable numberOfLines={1} ellipsizeMode="tail" style={{ color: c.foreground, fontWeight: '600' }}>{label}</Text>;
  return <Pressable accessibilityRole="link" accessibilityLabel={`workspace 열기: ${label}`} onPress={() => openWorkspace(workspace.id)}
    style={({ pressed }) => ({ alignSelf: 'flex-start', maxWidth: '100%', borderRadius: 4, backgroundColor: pressed ? c.surface2 : undefined })}>
    <Text numberOfLines={1} ellipsizeMode="tail" style={{ color: c.foreground, fontWeight: '600' }}>{label}</Text>
  </Pressable>;
}
function Row({ theme, position, item, time, long = false, wide = false, names, workspaces, openAgent, openWorkspace }: RowContext & { position: string; item: HeavyItem; time: string; long?: boolean; wide?: boolean }) {
  const c = theme.colors, workspace = findWorkspace(workspaces, item.directory);
  const titled = workspace !== null || item.directory !== null;
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderColor: c.border }}>
    <Text style={{ color: c.foregroundMuted, minWidth: wide ? 44 : 32, fontVariant: ['tabular-nums'] }}>{position}</Text>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Title theme={theme} item={item} workspace={workspace} openWorkspace={openWorkspace} />
      {titled && item.id !== null ? <Text selectable numberOfLines={1} ellipsizeMode="middle" style={{ color: c.foregroundMuted }}>{item.id}</Text> : null}
      <Supervisor theme={theme} id={item.supervisor} names={names} openAgent={openAgent} />
      {long || workspace?.pr != null ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 2 }}>
        {long ? <Badge theme={theme} label="오래 실행 중" color={c.statusWarning} dot /> : null}
        {workspace?.pr == null ? null : <Badge theme={theme} label={`PR #${workspace.pr}`} />}
      </View> : null}
    </View>
    {item.state === 'alive' ? null : <Badge theme={theme} label={dead(item) ? '끝남' : '확인 불가'} />}
    <Text style={{ color: c.foregroundMuted, fontVariant: ['tabular-nums'] }}>{time}</Text>
  </View>;
}

// 실행 자리(main·main-N)는 실행 중 작업을 위에 모으고 대기 줄을 한 번 보인다. 자리가 하나면 '실행', 여럿이면 살아 있는 작업에만 머리 배지와 같은 기준으로 '실행 1'부터 번호를 붙인다.
function Slot({ slots, title, now, ...context }: RowContext & { slots: HeavySlot[]; title?: string; now: number }) {
  const { theme } = context, c = theme.colors, turns = new Set(slots.flatMap(slot => slot.turns ?? []));
  const running = slots.flatMap(slot => slot.running ? [slot.running] : []), wide = slots.length > 1;
  const items = slots.flatMap(orderedWaiting);
  const queued = (item: HeavyItem) => { const value = age(item, now); return value === null ? '—' : duration(value); };
  return <View>
    {title ? <Text style={{ color: c.foregroundMuted, fontWeight: '600', paddingTop: 8 }}>{title}</Text> : null}
    {running.length ? running.map((item, index) => <Row key={`run:${item.id}:${index}`} {...context} wide={wide} position={wide && !dead(item) ? `실행 ${running.slice(0, index + 1).filter(run => !dead(run)).length}` : '실행'} item={item}
      time={item.started === null ? '—' : duration(now / 1000 - item.started)}
      long={!dead(item) && item.started !== null && now / 1000 - item.started > LONG_RUN_SECONDS} />)
      : <Text style={{ color: c.foregroundMuted, paddingVertical: 6 }}>실행 중인 작업 없음</Text>}
    {items.slice(0, SHOWN).map((item, index) => <Row key={`${item.id}:${index}`} {...context} wide={wide} position={item.id !== null && turns.has(item.id) ? `${index + 1}` : '·'} item={item} time={queued(item)} />)}
    {items.length > SHOWN ? <Text style={{ color: c.foregroundMuted, paddingTop: 6 }}>외 {items.length - SHOWN}건</Text> : null}
  </View>;
}

// 대기열을 읽은 뒤에만 감독·workspace 목록을 조회한다.
function Slots({ theme, hostId, navigation, slots, now }: { theme: Theme; hostId: string; navigation?: PluginSurfaceProps['navigation']; slots: HeavySlot[]; now: number }) {
  const names = useAgentNames(hostId);
  const workspaces = useWorkspaces(hostId);
  const open = navigation?.openAgent;
  const openAgent = open ? (agentId: string) => open({ agentId, serverId: hostId }) : undefined;
  const show = navigation?.openWorkspace;
  const openWorkspace = show ? (workspaceId: string) => show({ workspaceId, serverId: hostId }) : undefined;
  const context = { theme, now, names, workspaces, openAgent, openWorkspace }, runs = slots.filter(isRunSlot);
  return <>
    {runs.length ? <Slot {...context} slots={runs} /> : null}
    {slots.filter(slot => !isRunSlot(slot)).map(slot => <Slot key={slot.name} {...context} slots={[slot]} title={slot.name === 'verifier' ? '검증 자리' : slot.name} />)}
  </>;
}

function Verification({ theme, data, now }: { theme: Theme; data: HeavyResult['verification']; now: number }) {
  if (data === undefined) return null;
  const c = theme.colors;
  if (data === null) return <Text style={{ color: c.statusWarning }}>검증 슬롯 확인 불가</Text>;
  const { capacity, running, waiting, firstWaiting } = data;
  const slots = Array.from({ length: capacity }, (_, i) => i + 1);
  // 설정 축소 직후에는 상한 밖에서 아직 끝나지 않은 작업도 보인다.
  for (const run of running) if (run.slot > capacity) slots.push(run.slot);
  return <View style={{ borderTopWidth: 1, borderColor: c.border, paddingTop: 10, gap: 6 }}>
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <Text style={{ color: c.foreground, fontWeight: '600', flexGrow: 1 }}>검증 슬롯</Text>
      <Badge theme={theme} label={`점유 ${running.length}/${capacity}`} />
      <Badge theme={theme} label={`대기 ${waiting}`} />
    </View>
    {firstWaiting ? <Text style={{ color: c.foregroundMuted }}>{[
      '최장 대기', firstWaiting.long ? '긴 검증' : '짧은 검증', firstWaiting.issue && '#' + firstWaiting.issue,
      firstWaiting.queued != null && duration((now - firstWaiting.queued) / 1000),
    ].filter(Boolean).join(' · ')}</Text> : null}
    {slots.map(slot => {
      const run = running.find(item => item.slot === slot);
      return <View key={slot} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={{ color: c.foregroundMuted }}>슬롯 {slot}</Text>
        <Text style={{ color: run ? c.foreground : c.foregroundMuted, flexGrow: 1 }}>{run
          ? [run.long ? '긴 검증' : '짧은 검증', run.issue && '#' + run.issue].filter(Boolean).join(' · ') : '비어 있음'}</Text>
        {run?.started != null ? <Text style={{ color: c.foregroundMuted }}>{duration((now - run.started) / 1000)}</Text> : null}
      </View>;
    })}
  </View>;
}

// 막대는 점유 수를 표시한다. 상한을 줄인 뒤에도 이전 슬롯이 살아 있을 수 있어 실제 번호는 상세에서만 보인다.
function Meter({ theme, label, capacity, used, waiting }: {
  theme: Theme; label: string; capacity: number | null; used: number; waiting: number;
}) {
  const c = theme.colors;
  const count = `${used}/${capacity ?? '—'}`;
  const free = capacity === null ? '설정 확인 불가' : used > capacity ? '상한 축소 중' : `빈자리 ${capacity - used}`;
  return <View style={{ flexBasis: 190, flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 7 }}
    accessible accessibilityLabel={`${label} 점유 ${count}, ${free}, 대기 ${waiting}`}>
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <Text style={{ color: c.foreground, fontWeight: '600' }}>{label}</Text>
      <Text style={{ color: used ? c.accent : c.foreground, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{count}</Text>
    </View>
    {capacity ? <View style={{ flexDirection: 'row', gap: 4 }}>
      {Array.from({ length: capacity }, (_, i) => {
        const busy = i < used;
        return <View key={i} style={{ height: 7, flex: 1, borderRadius: 3, backgroundColor: busy ? c.accent : c.border }} />;
      })}
    </View> : null}
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <Text style={{ color: c.foregroundMuted }}>{free}</Text>
      <Text style={{ color: waiting ? c.statusWarning : c.foregroundMuted }}>대기 {waiting}</Text>
    </View>
  </View>;
}

export function HeavyCard({ theme, hostId, navigation }: { theme: Theme; hostId: string; navigation?: PluginSurfaceProps['navigation'] }) {
  const { data, failed } = useHeavy(CARD_INTERVAL);
  const [expanded, setExpanded] = useState(false);
  const c = theme.colors;
  // yw-heavy가 없는 Mac에는 카드를 보이지 않는다.
  if (!data) return failed ? <Text style={{ color: c.statusWarning }}>슬롯 조회 실패</Text> : null;
  if (data.status === 'missing') return null;
  const summary = data.queue ? heavySummary(data.queue, data.sampledAt) : null, running = data.queue ? heavyRunning(data.queue) : 0;
  const v = data.verification;
  const overview = data.configuredSlots !== undefined && summary !== null;
  return <Card theme={theme}>
    {overview ? <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 20 }}>
        <Meter theme={theme} label="일반 heavy" capacity={data.configuredSlots ?? null} used={running} waiting={summary.waiting} />
        {v ? <Meter theme={theme} label="검증 슬롯" capacity={v.capacity} used={v.running.length} waiting={v.waiting} />
          : v === null ? <Text style={{ color: c.statusWarning }}>검증 슬롯 확인 불가</Text> : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', borderTopWidth: 1, borderColor: c.border, paddingTop: 6 }}>
        <Text style={{ color: failed ? c.statusWarning : c.foregroundMuted, flexGrow: 1 }}>{failed ? '이전 값' : '갱신'} {new Date(data.sampledAt).toLocaleTimeString('ko-KR')}</Text>
        {data.queue?.paused ? <Badge theme={theme} label="새 제출 중지" color={c.statusWarning} dot /> : null}
        <Pressable accessibilityRole="button" accessibilityLabel="슬롯 상세" accessibilityState={{ expanded }} hitSlop={6} onPress={() => setExpanded(value => !value)}
          style={({ pressed }) => ({ padding: 5, borderRadius: 5, backgroundColor: pressed ? c.surface2 : undefined })}>
          <Text style={{ color: c.accent, fontWeight: '600' }}>{expanded ? '상세 접기 ▲' : '상세 보기 ▼'}</Text>
        </Pressable>
      </View>
    </> : null}
    {!overview || expanded ? <>
      {v && overview ? <Verification theme={theme} data={v} now={data.sampledAt} /> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <Text style={{ color: c.foreground, fontWeight: '600' }}>heavy 대기열</Text>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          {!overview && data.queue?.paused ? <Badge theme={theme} label="새 제출 중지" color={c.statusWarning} dot /> : null}
          {!overview && failed ? <Badge theme={theme} label="이전 값" /> : null}
          {running ? <Badge theme={theme} label={`실행 ${running}`} /> : null}
          {summary ? <Badge theme={theme} label={`대기 ${summary.waiting}${summary.oldest === null ? '' : ` · 최장 ${duration(summary.oldest)}`}`} /> : null}
        </View>
      </View>
      {data.queue ? <Slots theme={theme} hostId={hostId} navigation={navigation} slots={data.queue.slots} now={data.sampledAt} />
        : <Text style={{ color: c.foregroundMuted }}>{data.status === 'unsupported' ? '이 기기의 yw-heavy가 현황 조회를 지원하지 않음' : '대기열 확인 불가'}</Text>}
      {!overview ? <Verification theme={theme} data={v} now={data.sampledAt} /> : null}
    </> : null}
  </Card>;
}

export function HeavyTrailing({ theme }: { theme: Theme }) {
  const { data, failed } = useHeavy(SIDEBAR_INTERVAL);
  // 사이드바에는 '이전 값' 표시 자리가 없어, 조회가 실패하면 옛 건수를 보이지 않는다.
  if (failed || !data?.queue) return null;
  const { waiting, oldest } = heavySummary(data.queue, data.sampledAt);
  if (data.configuredSlots !== undefined) {
    const v = data.verification;
    const label = `heavy ${heavyRunning(data.queue)}/${data.configuredSlots ?? '—'}` + (v ? ` · 검증 ${v.running.length}/${v.capacity}` : v === null ? ' · 검증 —' : '');
    const pending = waiting + (v?.waiting ?? 0);
    return <Text numberOfLines={1} accessibilityLabel={`${label}, 대기 ${pending}`}
      style={{ color: pending ? theme.colors.statusWarning : theme.colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{label}{pending ? ` · 대기 ${pending}` : ''}</Text>;
  }
  const labels = [];
  const v = data.verification, active = v && (v.running.length || v.waiting);
  if (waiting) labels.push(`대기 ${waiting}${active || oldest === null ? '' : ` · ${duration(oldest)}`}`);
  if (active) labels.push(`검증 ${v.running.length}/${v.capacity}${v.waiting ? ` 대기 ${v.waiting}` : ''}`);
  if (!labels.length) return null;
  return <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontVariant: ['tabular-nums'] }}>{labels.join(' · ')}</Text>;
}

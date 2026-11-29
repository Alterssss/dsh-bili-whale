import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLifeStore } from '../tools/lib/life-store.mjs'

const home = await mkdtemp(path.join(os.tmpdir(), 'whale-diary-quota-'))
const config = {
  self: { mid: '100' },
  owner: { mid: '200' },
  diary: { enabled: true, push: false },
}
const quiet = 2 * 60_000
const cooldown = 30 * 60_000
let at = Date.parse('2026-11-29T04:00:00Z')
const life = createLifeStore({
  dshHome: home, account: config.self.mid, owner: config.owner.mid, fullConfig: config, now: () => at,
})

const commit = async (job, source, scope) => {
  assert.equal(job.scope, scope)
  assert.deepEqual(job.sources.map(item => item.id), [source.id])
  const raw = JSON.stringify({
    action: 'write', text: '根据当轮原文写下这段日记。', quotes: [{ eventId: source.id, text: source.text }],
  })
  assert.equal((await life.commitDiaryJob(job, raw)).status, 'committed')
  assert.equal(life.diaryStatus().cursors[scope], source.seq)
}

try {
  const initial = life.diaryStatus()
  assert.equal(initial.daily, null)
  assert.deepEqual(initial.dailyQuota, { public: { limit: 4, remaining: 4 }, private: { limit: null, unlimited: true } })

  let lastClaimAt
  let blockedPublicSeq
  for (let turn = 1; turn <= 6; turn++) {
    const publicSource = turn <= 5 ? await life.record('video-read', {
      origin: 'video', target: 'video-' + turn, text: '当轮公开字幕原文 ' + turn, data: { subtitle: true },
    }) : null
    const privateSource = await life.ingestOwnerMessage({
      actor: config.owner.mid, messageId: 'diary-turn-' + turn, text: '当轮私人对话原文 ' + turn,
    })

    const claimAt = turn === 1 ? at + quiet : lastClaimAt + cooldown
    if (turn > 1) assert.ok(claimAt - 1 - privateSource.at >= quiet)
    at = claimAt - 1
    assert.equal(await life.claimDiaryJob(), null, turn === 1 ? '静默尚不足两分钟' : '冷却尚不足三十分钟')
    at = claimAt

    if (turn <= 4) {
      await commit(await life.claimDiaryJob(), publicSource, 'public')
    } else if (publicSource) {
      blockedPublicSeq = publicSource.seq
    }
    await commit(await life.claimDiaryJob(), privateSource, 'private')
    assert.equal(await life.claimDiaryJob(), null)
    const status = life.diaryStatus()
    assert.equal(status.daily.day, '2026-11-29')
    assert.equal(status.daily.public, Math.min(turn, 4))
    assert.equal(status.daily.private, turn)
    assert.equal(status.dailyQuota.public.remaining, Math.max(0, 4 - turn))
    if (blockedPublicSeq) assert.ok(status.cursors.public < blockedPublicSeq)
    lastClaimAt = at
    at++
  }

  at = lastClaimAt + cooldown
  assert.equal(await life.claimDiaryJob(), null)
  assert.equal(life.diaryEntries('public').length, 4)
  assert.equal(life.diaryEntries('private').length, 6)
  console.log('PASS 公开日记写满 4 篇后，第 5 个合格来源仍被日额度拦截')
  console.log('PASS 私人日记同日第 5/6 篇均提交，独立来源游标正确前进')
  console.log('PASS 私人日记仍需静默满 2 分钟、冷却满 30 分钟')

  const configFile = path.join(home, 'fixture-config.json')
  await writeFile(configFile, JSON.stringify(config))
  const cli = spawnSync(process.execPath, [
    fileURLToPath(new URL('../tools/bili.mjs', import.meta.url)), 'life', 'diary-status',
  ], {
    encoding: 'utf8', timeout: 20_000, windowsHide: true,
    env: { ...process.env, HOME: home, USERPROFILE: home, DSH_HOME: home, BILI_WHALE_CONFIG: configFile },
  })
  assert.equal(cli.status, 0, cli.stderr || String(cli.error ?? ''))
  const status = JSON.parse(cli.stdout)
  assert.equal(status.dailyQuota.public.limit, 4)
  assert.deepEqual(status.dailyQuota.private, { limit: null, unlimited: true })
  assert.equal(status.daily.private, 6)
  console.log('PASS life diary-status 清楚区分公开限额和私人不限额')
} finally {
  await rm(home, { recursive: true, force: true })
}

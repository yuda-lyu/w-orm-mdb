import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { pathToFileURL } from 'url'
import { isWindows, cleanStorage } from './unit-setup.mjs'
import { importSrc, getSrcDir } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-LOCK-01(寫入遇他方鎖定)
//  K1 他方以交易寫入期間, 本方之單筆insert、多筆insert、insertBulk、save、del、delAll皆等候後成功, 列數與內容正確
//  K2 鎖定持續至等候上限(opt.queryTimeoutMs, 自該次操作第一次遇鎖定起累計)者結束: insert、insertBulk、delAll以Jet之訊息reject, save、del該筆ok為0
//  K3 只重做因鎖定而未生效者: 逐筆獨立者只重送該些筆, 交易者以確知已回滾為前提整批重送; 其餘各筆之結果與位置不變
//  K4 重做時逾時、結果檔讀不到、執行檔中途結束、整批性失敗者不再試
//  K5 等候間隔由短而長且有上限, 累計不超過等候上限; 同一佇列之其他操作依序等待
//  K6 insert多筆之撞鍵再試次數(5次)與鎖定之等候分開計
//  K7 save、del同批內主鍵相同(寬鬆鍵kLoose, 含大小寫、尾端空白與全半形)者依輸入順序生效: 較前者遇鎖定時, 其後之同鍵者不先寫入, 故最終內容與各筆結果同未遇鎖定時;
//     其後尚有同鍵者之指令以stopOnError為true送出; 沒有同鍵者之指令內容與啟動次數不變


const MSG = 'Could not update; currently locked.'
let locked = () => {
    return { ok: false, errorCode: 3218, error: MSG }
}


describe('unit-locked', function() {

    this.timeout(120000)

    let WOrmMdb = null
    let mod = null

    before(async function() {
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
        mod = await importSrc('runLocked.mjs')
    })

    //mk, 建立實例並收集事件
    let mk = (ext = {}) => {
        let evs = []
        let w = WOrmMdb({ url: 'mdb://:', cl: 'users', useStable: false, ...ext })
        w.on('error', (mode, data, msg) => {
            evs.push(['error', mode, msg])
        })
        w.on('change', (mode, data, res) => {
            evs.push(['change', mode, res])
        })
        return { w, evs }
    }

    let attrs = { id: DataTypes.STRING, name: DataTypes.TEXT }

    //mkInst, 替身實例; fun(c)給各指令之結果, runs為每次啟動所送之{sqls,opt}
    let mkInst = (fun) => {
        let { inst } = mkStubInst(attrs, fun)
        let run = inst.jet.run
        let runs = []
        inst.jet.run = async (cmds, opt = {}) => {
            runs.push({ sqls: cmds.map((c) => c.sql), tx: opt.useTransaction === true })
            return run(cmds, opt)
        }
        return { inst, runs }
    }

    //isWrite, 是否為寫入語句
    let isWrite = (sql) => {
        return /^(INSERT|UPDATE|DELETE)/.test(sql)
    }

    //idOf, 寫入語句所指之主鍵(本檔之主鍵皆為k加數字)
    let idOf = (sql) => {
        return sql.match(/'(k\d+)'/)[1]
    }

    //readRow, 讀取類指令之結果; has為資料表已有之主鍵
    let readRow = (sql, has) => {
        let rows = has.filter((id) => sql.includes(`'${id}'`) || !/WHERE/.test(sql)).map((id) => ({ id, name: 'old' }))
        return { ok: true, count: rows.length, rows }
    }

    //withClock, 以假時鐘取代performance.now與setTimeout, 令等候立即完成而可核對各次間隔; 回傳{ms(各次間隔),res}
    let withClock = async (fn) => {
        let oriNow = Object.getOwnPropertyDescriptor(performance, 'now')
        let oriSet = globalThis.setTimeout
        let t = 1000
        let ms = []
        Object.defineProperty(performance, 'now', { value: () => t, configurable: true, writable: true })
        globalThis.setTimeout = (f, m) => {
            if (m > 0) { //間隔為0者為sequelize所用, 不屬等候
                ms.push(m)
                t += m
            }
            return oriSet(f, 0)
        }
        try {
            return {
                ms,
                res: await fn((d) => {
                    t += d
                }),
            }
        }
        finally {
            globalThis.setTimeout = oriSet
            if (oriNow) {
                Object.defineProperty(performance, 'now', oriNow)
            }
            else {
                delete performance.now
            }
        }
    }


    describe('K5 等候間隔', function() {

        it('自100ms起逐次加倍, 至3000ms為止; 累計恰為上限, 其後不再等候', async function() {
            let { ms, res } = await withClock(async () => {
                let wait = mod.genLockWait(20000)
                let bs = []
                for (let i = 0; i < 14; i++) {
                    bs.push(await wait())
                }
                return bs
            })
            assert.deepStrictEqual(ms, [100, 200, 400, 800, 1600, 3000, 3000, 3000, 3000, 3000, 1900])
            assert.strictEqual(ms.reduce((a, b) => a + b, 0), 20000)
            assert.deepStrictEqual(res, [...ms.map(() => true), false, false, false])
        })

        it('自第一次等候起累計: 之前經過之時間不計, 兩次等候之間經過之時間(重做之耗時)計入', async function() {
            let { ms, res } = await withClock(async (pass) => {
                let wait = mod.genLockWait(1000)
                pass(1e6)
                let bs = [await wait()]
                pass(850)
                bs.push(await wait(), await wait())
                return bs
            })
            assert.deepStrictEqual(ms, [100, 50])
            assert.deepStrictEqual(res, [true, true, false])
        })

        it('佇列內之其他操作依序等待, 不插隊', async function() {
            let { w } = mk({ useStable: true })
            let n = 0
            let { inst, runs } = mkInst((c) => {
                if (!isWrite(c.sql)) {
                    return readRow(c.sql, [])
                }
                return idOf(c.sql) === 'k1' && n++ < 2 ? locked() : { ok: true, n: 1 }
            })
            let rs = await Promise.all([w.insert({ id: 'k1' }, { instance: inst }), w.insert({ id: 'k2' }, { instance: inst })])
            assert.deepStrictEqual(rs.map((r) => r.nInserted), [1, 1])
            assert.deepStrictEqual(runs.map((r) => idOf(r.sqls[0])), ['k1', 'k1', 'k1', 'k2'])
        })

    })


    //ops, 全部寫入路徑; has為資料表已有之主鍵, res為成功時之結果
    let ops = [
        ['單筆insert', 'insert', (w, o) => w.insert({ id: 'k1' }, o), [], { n: 1, nInserted: 1, ok: 1 }],
        ['多筆insert', 'insert', (w, o) => w.insert([{ id: 'k1' }, { id: 'k2' }], o), [], { n: 2, nInserted: 2, ok: 1 }],
        ['insertBulk', 'insertBulk', (w, o) => w.insertBulk([{ id: 'k1' }, { id: 'k2' }], o), [], { n: 2, nInserted: 2, ok: 1 }],
        ['save更新', 'save', (w, o) => w.save({ id: 'k1', name: 'new' }, o), ['k1'], [{ n: 1, nInserted: 0, nModified: 1, ok: 1 }]],
        ['save插入', 'save', (w, o) => w.save({ id: 'k1', name: 'new' }, o), [], [{ n: 1, nInserted: 1, nModified: 0, ok: 1 }]],
        ['del', 'del', (w, o) => w.del({ id: 'k1' }, o), ['k1'], [{ n: 1, nDeleted: 1, ok: 1 }]],
        ['delAll有條件', 'delAll', (w, o) => w.delAll({ name: 'old' }, o), ['k1', 'k2'], { n: 2, nDeleted: 2, ok: 1 }],
        ['delAll無條件', 'delAll', (w, o) => w.delAll({}, o), ['k1'], { n: 1, nDeleted: 1, ok: 1 }],
    ]

    for (let [nm, mode, fn, has, want] of ops) {

        it(`K3 ${nm}: 鎖定2次後恢復者得到與未遇鎖定時相同之結果, 重送之內容相同, 不多發事件`, async function() {
            let { w, evs } = mk()
            let run = async (nLock) => {
                let n = 0
                let { inst, runs } = mkInst((c) => {
                    if (!isWrite(c.sql)) {
                        return readRow(c.sql, has)
                    }
                    return n++ < nLock ? locked() : { ok: true, n: 1 }
                })
                evs.length = 0
                let res = await fn(w, { instance: inst })
                return { res, evs: [...evs], writes: runs.filter((r) => isWrite(r.sqls[0])), nRead: runs.filter((r) => !isWrite(r.sqls[0])).length }
            }
            let a = await run(0)
            let b = await run(2)
            assert.deepStrictEqual(a.res, want)
            assert.deepStrictEqual(b.res, want)
            assert.deepStrictEqual(b.evs, a.evs)
            assert.strictEqual(a.writes.length, 1)
            assert.deepStrictEqual(b.writes, [a.writes[0], a.writes[0], a.writes[0]])
            assert.strictEqual(b.nRead, a.nRead, '不因鎖定而多啟動查詢')
        })

        it(`K2 ${nm}: 鎖定持續至等候上限者結束, 訊息為Jet之訊息`, async function() {
            let { w, evs } = mk({ queryTimeoutMs: 1000 })
            let { inst, runs } = mkInst((c) => {
                return isWrite(c.sql) ? locked() : readRow(c.sql, has)
            })
            let { ms, res: r } = await withClock(() => fn(w, { instance: inst }).then((res) => ({ res }), (err) => ({ err })))
            assert.deepStrictEqual(ms, [100, 200, 400, 300], '累計恰為opt.queryTimeoutMs')
            assert.strictEqual(runs.filter((v) => isWrite(v.sqls[0])).length, 5)
            if (mode === 'save' || mode === 'del') {
                let rest = mode === 'save' ? { n: 1, nInserted: 0, nModified: 0, ok: 0, err: MSG } : { n: 1, nDeleted: 0, ok: 0, err: MSG }
                assert.deepStrictEqual(r.res, [rest])
                assert.deepStrictEqual(evs, [['error', mode, MSG], ['change', mode, [rest]]])
            }
            else {
                assert.strictEqual(r.err instanceof Error ? r.err.message : r.err, MSG)
                assert.deepStrictEqual(evs, [['error', mode, MSG]])
            }
        })

    }


    it('K2 未給opt.queryTimeoutMs(或給無效值)者, 等候上限為預設之300000ms', async function() {
        for (let ext of [{}, { queryTimeoutMs: undefined }, { queryTimeoutMs: 0 }, { queryTimeoutMs: 'x' }]) {
            let { w } = mk(ext)
            let { inst } = mkInst(() => locked())
            let { ms, res } = await withClock(() => w.insert({ id: 'k1' }, { instance: inst }).then(() => null, (err) => err.message))
            assert.strictEqual(res, MSG)
            assert.strictEqual(ms.reduce((a, b) => a + b, 0), 300000, JSON.stringify(ext))
        }
    })

    it('K2 以真實時鐘: 鎖定持續者於等候上限到時結束, 不提早', async function() {
        let { w } = mk({ queryTimeoutMs: 1000 })
        let { inst } = mkInst(() => locked())
        let t0 = performance.now()
        await assert.rejects(w.insert({ id: 'k1' }, { instance: inst }), { message: MSG })
        let ms = performance.now() - t0
        assert.ok(ms >= 990, `等候${ms}ms`)
    })


    describe('K3 只重做未生效者', function() {

        it('save: 只重送鎖定之各筆, 結果與輸入對位; 其他錯誤與成功者不重送', async function() {
            let { w, evs } = mk()
            let left = { k1: 0, k2: 1, k3: 9, k4: 2, k5: 0 }
            let { inst, runs } = mkInst((c) => {
                if (!isWrite(c.sql)) {
                    return readRow(c.sql, ['k1', 'k2', 'k3'])
                }
                let id = idOf(c.sql)
                if (id === 'k3') {
                    return { ok: false, errorCode: 3464, error: 'type mismatch' }
                }
                return left[id]-- > 0 ? locked() : { ok: true, n: 1 }
            })
            let rs = await w.save(['k1', 'k2', 'k3', 'k4', 'k5'].map((id) => ({ id, name: 'new' })), { instance: inst })
            assert.deepStrictEqual(rs, [
                { n: 1, nInserted: 0, nModified: 1, ok: 1 },
                { n: 1, nInserted: 0, nModified: 1, ok: 1 },
                { n: 1, nInserted: 0, nModified: 0, ok: 0, err: 'type mismatch' },
                { n: 1, nInserted: 1, nModified: 0, ok: 1 },
                { n: 1, nInserted: 1, nModified: 0, ok: 1 },
            ])
            let ws = runs.filter((r) => isWrite(r.sqls[0])).map((r) => r.sqls.map(idOf))
            assert.deepStrictEqual(ws, [['k1', 'k2', 'k3', 'k4', 'k5'], ['k2', 'k4'], ['k4']])
            assert.strictEqual(evs.filter((v) => v[0] === 'error').length, 1)
        })

        it('save: 等候後重做時主鍵已由他方插入者改走更新, 已由他方刪除者改走插入', async function() {
            let { w } = mk()
            let has = ['k1']
            let n = 0
            let { inst } = mkInst((c) => {
                if (!isWrite(c.sql)) {
                    return readRow(c.sql, has)
                }
                if (n++ < 2) {
                    has = ['k2'] //他方之交易完成: 刪除k1, 插入k2
                    return locked()
                }
                let bHas = has.includes(idOf(c.sql))
                if (/^INSERT/.test(c.sql)) {
                    return bHas ? { ok: false, errorCode: 3022, error: 'dup' } : { ok: true, n: 1 }
                }
                return { ok: true, n: bHas ? 1 : 0 }
            })
            let rs = await w.save([{ id: 'k1', name: 'new' }, { id: 'k2', name: 'new' }], { instance: inst })
            assert.deepStrictEqual(rs, [{ n: 1, nInserted: 1, nModified: 0, ok: 1 }, { n: 1, nInserted: 0, nModified: 1, ok: 1 }])
        })

        it('save: 各回合之等候合計不超過同一上限', async function() {
            let { w } = mk({ queryTimeoutMs: 1500 })
            let nWrite = 0
            let { inst, runs } = mkInst((c) => {
                if (!isWrite(c.sql)) {
                    return readRow(c.sql, ['k1'])
                }
                //第4次寫入時該列已不存在而進入下一回合, 其餘皆鎖定
                nWrite++
                return nWrite === 4 ? { ok: true, n: 0 } : locked()
            })
            let { ms, res } = await withClock(() => w.save({ id: 'k1', name: 'new' }, { instance: inst }))
            assert.deepStrictEqual(res.map((r) => [r.ok, r.err]), [[0, MSG]])
            assert.strictEqual(runs.filter((r) => !isWrite(r.sqls[0])).length, 2, '須經兩回合')
            assert.deepStrictEqual(ms, [100, 200, 400, 800])
        })

        it('del: 只重送鎖定之各筆', async function() {
            let { w } = mk()
            let left = { k1: 0, k2: 2, k3: 1 }
            let { inst, runs } = mkInst((c) => {
                return left[idOf(c.sql)]-- > 0 ? locked() : { ok: true, n: 1 }
            })
            let rs = await w.del([{ id: 'k1' }, { id: 'k2' }, { id: 'k3' }], { instance: inst })
            assert.deepStrictEqual(rs.map((r) => [r.nDeleted, r.ok]), [[1, 1], [1, 1], [1, 1]])
            assert.deepStrictEqual(runs.map((r) => r.sqls.map(idOf)), [['k1', 'k2', 'k3'], ['k2', 'k3'], ['k2']])
        })

        it('交易: 未確知已回滾、或鎖定者非末筆結果者不重做', async function() {
            let base = { ok: false, stopped: true, openFailed: false, error: MSG }
            for (let r of [
                { ...base, rolledBack: false, results: [locked()] },
                { ...base, rolledBack: true, results: [] },
                { ...base, rolledBack: true, results: [locked(), { ok: true, n: 1 }] },
                { ...base, rolledBack: true, results: [{ ok: true, n: 1, errorCode: 3218 }] },
            ]) {
                let n = 0
                let res = await mod.default(async () => {
                    n++
                    return r
                }, [{}], { useTransaction: true }, async () => {
                    throw new Error('不得等候')
                })
                assert.strictEqual(res, r)
                assert.strictEqual(n, 1)
            }
        })

        it('沒有鎖定者原樣回傳結果, 不等候', async function() {
            for (let r of [
                { ok: true, stopped: false, rolledBack: false, openFailed: false, error: null, results: [{ ok: true, n: 1 }] },
                { ok: false, stopped: false, rolledBack: false, openFailed: false, error: 'x', results: [{ ok: false, errorCode: 3464, error: 'x' }] },
                { ok: false, stopped: true, rolledBack: false, openFailed: true, error: MSG, results: [locked()] },
            ]) {
                let res = await mod.default(async () => r, [{}], {}, async () => {
                    throw new Error('不得等候')
                })
                assert.deepStrictEqual(res, r)
            }
        })

    })


    describe('K7 同批內主鍵相同者依輸入順序生效', function() {

        let attrs7 = { id: DataTypes.STRING, name: DataTypes.TEXT, memo: DataTypes.TEXT }

        //norm, 模擬Jet之主鍵等值(大小寫、尾端空白、全半形)
        let norm = (s) => {
            return s.normalize('NFKC').replace(/ +$/, '').toLowerCase()
        }

        //mkDb, 替身實例, 依語句維護資料表內容; init為原有之列, isLock(n,sql)為第n次(自0起)寫入語句是否遇鎖定, onWrite於每次寫入語句前呼叫(供模擬他方)
        let mkDb = (init, isLock, onWrite = () => {}) => {
            let db = new Map(init.map((r) => [norm(r.id), { ...r }]))
            let nWrite = 0
            let vals = (s) => {
                return [...s.matchAll(/\[(\w+)\] = '([^']*)'/g)].map((m) => [m[1], m[2]])
            }
            let { inst } = mkStubInst(attrs7, ({ sql }) => {
                let id = (sql.match(/WHERE \[id\] = '([^']*)'/) || [])[1]
                if (/^SELECT/.test(sql)) {
                    let r = db.get(norm(id))
                    let rows = r === undefined ? [] : [{ ...r }]
                    return { ok: true, count: rows.length, rows }
                }
                onWrite(nWrite, db)
                if (isLock(nWrite++, sql)) {
                    return locked()
                }
                if (/^INSERT/.test(sql)) {
                    let m = sql.match(/\(([^)]*)\) VALUES \((.*)\)$/)
                    let vs = [...m[2].matchAll(/'([^']*)'/g)].map((v) => v[1])
                    let r = Object.fromEntries([...m[1].matchAll(/\[(\w+)\]/g)].map((v, j) => [v[1], vs[j]]))
                    if (db.has(norm(r.id))) {
                        return { ok: false, errorCode: 3022, error: 'dup' }
                    }
                    db.set(norm(r.id), { name: null, memo: null, ...r })
                    return { ok: true, n: 1 }
                }
                let r = db.get(norm(id))
                if (r === undefined) {
                    return { ok: true, n: 0 }
                }
                if (/^DELETE/.test(sql)) {
                    db.delete(norm(id))
                    return { ok: true, n: 1 }
                }
                if (sql.includes('\'bad\'')) {
                    return { ok: false, errorCode: 3464, error: 'type mismatch' }
                }
                Object.assign(r, Object.fromEntries(vals(sql.split(' WHERE ')[0])))
                return { ok: true, n: 1 }
            })
            let run = inst.jet.run
            let runs = []
            inst.jet.run = async (cmds, opt = {}) => {
                runs.push(cmds.map((c) => ({ ...c })))
                return run(cmds, opt)
            }
            return { inst, runs, db }
        }

        //exec, 執行一次操作, 回傳結果、最終內容、事件與各次啟動之指令
        let exec = async (mode, rows, init, isLock, ext = {}, onWrite) => {
            let { w, evs } = mk(ext)
            let { inst, runs, db } = mkDb(init, isLock, onWrite)
            let { res, ms } = await withClock(() => w[mode](rows.map((r) => ({ ...r })), { instance: inst }))
            return { res, db: [...db.values()], evs, runs, ms, writes: runs.filter((cs) => isWrite(cs[0].sql)) }
        }
        let never = () => false
        let old = { id: 'k1', name: 'old', memo: 'old' }
        let old2 = { id: 'k2', name: 'old', memo: 'old' }

        let cases = [
            ['save更新與更新', 'save', [{ id: 'k1', name: 'first' }, { id: 'k1', name: 'last' }], [old]],
            ['save新增與更新', 'save', [{ id: 'k1', name: 'first' }, { id: 'k1', name: 'last' }], []],
            ['save各給不同欄位', 'save', [{ id: 'k1', name: 'first', memo: 'm1' }, { id: 'k1', memo: 'm2' }], [old]],
            ['del與del', 'del', [{ id: 'k1' }, { id: 'k1' }], [old]],
            ['save更新, 主鍵為大小寫與全半形之變體', 'save', [{ id: 'k1', name: 'first' }, { id: 'K1 ', name: 'mid' }, { id: 'ｋ１', name: 'last' }], [old]],
            ['save新增, 主鍵為大小寫與全半形之變體', 'save', [{ id: 'k1', name: 'first' }, { id: 'K1', name: 'mid' }, { id: 'ｋ１', name: 'last' }], []],
            ['del, 主鍵為大小寫與全半形之變體', 'del', [{ id: 'ｋ１' }, { id: 'K1' }, { id: 'k1' }], [old]],
            ['save, 中間夾有其他主鍵', 'save', [{ id: 'k1', name: 'a' }, { id: 'k2', name: 'b' }, { id: 'K1', name: 'c' }, { id: 'K2', name: 'd' }], [old]],
            ['del, 中間夾有其他主鍵', 'del', [{ id: 'k1' }, { id: 'k2' }, { id: 'K1' }, { id: 'K2' }], [old, old2]],
            ['save, 較前者另有失敗', 'save', [{ id: 'k1', name: 'bad' }, { id: 'k2', name: 'b' }, { id: 'k1', name: 'c' }], [old, old2]],
        ]
        for (let [nm, mode, rows, init] of cases) {
            it(`${nm}: 不論哪幾次寫入遇鎖定, 最終內容、各筆結果與事件皆同未遇鎖定時`, async function() {
                let a = await exec(mode, rows, init, never)
                let nLock = 0
                for (let mask = 1; mask < 64; mask++) {
                    let b = await exec(mode, rows, init, (n) => {
                        let bLock = n < 6 && (mask >> n) % 2 === 1
                        nLock += bLock ? 1 : 0
                        return bLock
                    })
                    let msg = `鎖定之次序${mask.toString(2)}`
                    assert.deepStrictEqual(b.db, a.db, msg)
                    assert.deepStrictEqual(b.res, a.res, msg)
                    assert.deepStrictEqual(b.evs, a.evs, msg)
                }
                assert.ok(nLock > 0)
            })
        }

        it('未遇鎖定時之結果與最終內容, 啟動次數同改前', async function() {
            let up = { n: 1, nInserted: 0, nModified: 1, ok: 1 }
            let ins = { n: 1, nInserted: 1, nModified: 0, ok: 1 }
            let a = await exec('save', cases[0][2], [old], never)
            assert.deepStrictEqual([a.res, a.db, a.runs.length], [[up, up], [{ ...old, name: 'last' }], 2])
            a = await exec('save', cases[1][2], [], never)
            assert.deepStrictEqual([a.res, a.db, a.runs.length], [[ins, up], [{ id: 'k1', name: 'last', memo: null }], 4])
            a = await exec('save', cases[5][2], [], never)
            assert.deepStrictEqual([a.res, a.db, a.runs.length], [[ins, up, up], [{ id: 'k1', name: 'last', memo: null }], 4])
            a = await exec('del', cases[3][2], [old], never)
            assert.deepStrictEqual([a.res, a.db, a.runs.length], [[{ n: 1, nDeleted: 1, ok: 1 }, { n: 0, nDeleted: 0, ok: 1 }], [], 1])
        })

        it('只有其後尚有同鍵者之指令以stopOnError為true送出', async function() {
            let a = await exec('save', cases[7][2], [old, old2], never)
            assert.deepStrictEqual(a.writes.map((cs) => cs.map((c) => c.stopOnError)), [[true, true, false, false]])
            a = await exec('del', cases[6][2], [old], never)
            assert.deepStrictEqual(a.writes.map((cs) => cs.map((c) => c.stopOnError)), [[true, true, false]])
        })

        it('遇鎖定時: 較前者未生效前, 其後之同鍵者不送出; 其他主鍵不受影響', async function() {
            let a = await exec('save', [{ id: 'k1', name: 'a' }, { id: 'k2', name: 'b' }, { id: 'k1', name: 'c' }], [old, old2], (n) => n < 2)
            assert.deepStrictEqual(a.writes.map((cs) => cs.map((c) => c.sql.match(/'(\w)'/)[1])), [['a', 'b', 'c'], ['a', 'b', 'c'], ['a', 'b', 'c']])
            assert.deepStrictEqual(a.db.map((r) => r.name), ['c', 'b'])
            a = await exec('save', [{ id: 'k2', name: 'b' }, { id: 'k1', name: 'a' }, { id: 'k1', name: 'c' }], [old, old2], (n) => n === 1)
            assert.deepStrictEqual(a.writes.map((cs) => cs.map((c) => c.sql.match(/'(\w)'/)[1])), [['b', 'a', 'c'], ['a', 'c']], '已成功者不重送')
        })

        it('較前者因鎖定以外之原因失敗: 不等候, 其後之同鍵者照常處理', async function() {
            let { w } = mk()
            let { inst, runs } = mkInst((c) => {
                return runs.length === 1 ? { ok: false, errorCode: 3464, error: 'type mismatch' } : { ok: true, n: 1 }
            })
            let { res, ms } = await withClock(() => w.del([{ id: 'k1' }, { id: 'k1' }, { id: 'k2' }], { instance: inst }))
            assert.deepStrictEqual(res.map((r) => [r.nDeleted, r.ok]), [[0, 0], [1, 1], [1, 1]])
            assert.deepStrictEqual(runs.map((r) => r.sqls.map(idOf)), [['k1', 'k1', 'k2'], ['k1', 'k2']])
            assert.deepStrictEqual(ms, [])
        })

        it('鎖定持續至等候上限: 同鍵者亦各附Jet之訊息, 上限到時後只再啟動執行檔1次', async function() {
            for (let mode of ['save', 'del']) {
                let a = await exec(mode, [{ id: 'k1', name: 'a' }, { id: 'k1', name: 'b' }, { id: 'K1', name: 'c' }, { id: 'k2', name: 'd' }], [old, old2], () => true, { queryTimeoutMs: 1000 })
                assert.deepStrictEqual(a.res.map((r) => [r.ok, r.err]), Array(4).fill([0, MSG]))
                assert.deepStrictEqual(a.ms, [100, 200, 400, 300])
                assert.strictEqual(a.writes.length, 6)
                assert.deepStrictEqual(a.db, [old, old2])
            }
        })

        it('save: 等候期間他方插入同一主鍵, 較前者須改走更新時, 其後之同鍵者不先寫入', async function() {
            //較前者預讀時不存在而後者預讀時已存在(他方於兩次預讀之間寫入後又刪除, 再於等候期間寫入)
            let { w } = mk()
            let { inst, runs, db } = mkDb([], (n) => n === 0, (n, db) => {
                if (n === 1) {
                    db.set('k1', { id: 'k1', name: 'other', memo: 'other' })
                }
            })
            let run = inst.jet.run
            inst.jet.run = async (cmds, opt) => {
                let r = await run(cmds, opt)
                if (runs.length === 1) {
                    r.results[1] = { ok: true, count: 1, rows: [{ id: 'k1', name: 'other', memo: 'other' }] }
                }
                return r
            }
            let { res } = await withClock(() => w.save([{ id: 'k1', name: 'first' }, { id: 'k1', name: 'last' }], { instance: inst }))
            assert.deepStrictEqual(res.map((r) => r.nModified), [1, 1])
            assert.deepStrictEqual([...db.values()], [{ id: 'k1', name: 'last', memo: 'other' }])
        })

        it('同批沒有同鍵者: 指令內容與啟動次數同改前, 只重送遇鎖定之各筆', async function() {
            let cmd = (sql) => {
                return { type: 'execute', sql, stopOnError: false }
            }
            let a = await exec('save', [{ id: 'k1', name: 'a' }, { id: 'k2', name: 'b' }, { id: 'k3', name: 'c' }], [old, old2], (n) => n === 0 || n === 2)
            let cs = [
                cmd('UPDATE [users] SET [name] = \'a\' WHERE [id] = \'k1\''),
                cmd('UPDATE [users] SET [name] = \'b\' WHERE [id] = \'k2\''),
                cmd('INSERT INTO [users] ([id], [name]) VALUES (\'k3\', \'c\')'),
            ]
            assert.deepStrictEqual(a.writes, [cs, [cs[0], cs[2]]])
            assert.strictEqual(a.runs.length, 3)
            a = await exec('del', [{ id: 'k1' }, { id: 'k2' }, { id: 'k3' }], [old, old2], (n) => n === 1)
            cs = ['k1', 'k2', 'k3'].map((id) => cmd(`DELETE FROM [users] WHERE [id] = '${id}'`))
            assert.deepStrictEqual(a.runs, [cs, [cs[1]]])
        })

    })


    describe('K4 重做時結果不明或整批失敗者不再試', function() {

        let timeout = () => {
            return Object.assign(new Error('query timeout'), { code: 'TIMEOUT' })
        }
        let cases = [
            ['逾時', () => Promise.reject(timeout()), 'query timeout'],
            ['結果檔讀不到', () => Promise.reject('can not read result file of connMDB.exe'), 'can not read result file of connMDB.exe'],
            ['執行檔中途結束', () => Promise.reject('connMDB.exe did not produce result file'), 'connMDB.exe did not produce result file'],
            ['整批性失敗', async () => ({ ok: false, stopped: true, rolledBack: false, openFailed: false, error: 'the request can not be read', results: [] }), 'the request can not be read'],
            ['開啟失敗', async () => ({ ok: false, stopped: true, rolledBack: false, openFailed: true, error: 'open failed', results: [{ ok: false, errorCode: 3024, error: 'open failed' }] }), 'open failed'],
        ]
        for (let [nm, bad, msg] of cases) {
            it(`${nm}: 各寫入路徑皆reject該原因, 不再啟動執行檔, error事件一次而無change`, async function() {
                for (let [op, mode, fn, has] of ops) {
                    let { w, evs } = mk()
                    let { inst } = mkInst((c) => {
                        return isWrite(c.sql) ? locked() : readRow(c.sql, has)
                    })
                    let run = inst.jet.run
                    let nWrite = 0
                    inst.jet.run = async (cmds, opt) => {
                        if (isWrite(cmds[0].sql)) {
                            nWrite++
                            if (nWrite > 1) {
                                return bad()
                            }
                        }
                        return run(cmds, opt)
                    }
                    let err = await fn(w, { instance: inst }).then(() => null, (e) => e)
                    assert.strictEqual(err instanceof Error ? err.message : err, msg, op)
                    assert.strictEqual(nWrite, 2, op)
                    assert.deepStrictEqual(evs, [['error', mode, msg]], op)
                }
            })
        }

    })


    describe('K6 多筆insert之再試次數', function() {

        it('鎖定12次而後恢復者全數寫入', async function() {
            let { w } = mk()
            let n = 0
            let { inst, runs } = mkInst((c) => {
                if (!isWrite(c.sql)) {
                    return readRow(c.sql, [])
                }
                return n++ < 12 ? locked() : { ok: true, n: 1 }
            })
            let { res } = await withClock(() => w.insert([{ id: 'k1' }, { id: 'k2' }], { instance: inst }))
            assert.deepStrictEqual(res, { n: 2, nInserted: 2, ok: 1 })
            assert.strictEqual(runs.filter((r) => r.tx).length, 13)
        })

        //每次撞鍵之筆皆較前次為前(他方反覆插入與刪除), 故始終未能排除任何一筆; 每次撞鍵之前各鎖定一次
        for (let [nDup, want] of [[4, null], [5, 'dup k2']]) {
            it(`撞鍵與鎖定交錯, 連續${nDup}次未能排除任何一筆: ${want === null ? '繼續再試而成功' : '以Jet之錯誤reject'}`, async function() {
                let { w } = mk()
                let targets = ['k6', 'k5', 'k4', 'k3', 'k2'].slice(0, nDup)
                let isLock = true
                let { inst, runs } = mkInst((c) => {
                    if (!isWrite(c.sql)) {
                        return readRow(c.sql, [])
                    }
                    let id = idOf(c.sql)
                    if (isLock) {
                        isLock = false
                        return locked()
                    }
                    if (id === targets[0]) {
                        targets.shift()
                        isLock = true
                        return { ok: false, errorCode: 3022, error: `dup ${id}` }
                    }
                    return { ok: true, n: 1 }
                })
                let rows = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'].map((id) => ({ id }))
                let { res } = await withClock(() => w.insert(rows, { instance: inst }).then((v) => v.nInserted, (err) => err.message))
                assert.strictEqual(res, want === null ? 6 : want)
                assert.strictEqual(runs.filter((r) => r.tx).length, 10)
            })
        }

    })


    ;(isWindows() ? describe : describe.skip)('K1 真實Jet', function() {

        this.timeout(300000) //與等候上限opt.queryTimeoutMs之預設值相同: 他方寫入之耗時隨整機負載而變, 本案不驗耗時

        let fd = path.resolve('./test/temp-locked')

        before(function() {
            cleanStorage(fd)
            fs.mkdirSync(fd, { recursive: true })
        })

        after(function() {
            cleanStorage(fd)
        })

        it('他方以一個交易寫入大批數據期間, 本方各種寫入(含同批同鍵)皆成功, 列數與內容正確, 且確曾遇鎖定', async function() {
            let fp = path.join(fd, 'k1.mdb')
            fs.copyFileSync('./test/assets/worm_def.mdb', fp)
            let nBig = 14000
            let opt = { cl: 'users', fdModels: './test/assets/models', storage: fp }
            let { w, evs } = mk(opt)
            await w.insertBulk([
                { id: 'u1', name: 'old', value: 1 },
                { id: 'd1', name: 'old', value: 2 },
                { id: 'g1', name: 'gone', value: 3 },
                { id: 'g2', name: 'gone', value: 4 },
                { id: 'keep', name: 'old', value: 5 },
                { id: 's1', name: 'old', value: 6 },
                { id: 'd2', name: 'old', value: 7 },
            ])
            evs.length = 0

            //他方: 另一行程以insertBulk(單一交易)寫入
            let code = `
let { default: W } = await import(process.env.SRC)
let w = W({ url: 'mdb://:', cl: 'users', fdModels: './test/assets/models', storage: process.env.STORAGE })
let r = await w.insertBulk(Array.from({ length: ${nBig} }, (v, i) => ({ id: 'b' + i, name: 'big', value: i })))
console.log(JSON.stringify(r))
`
            let out = ''
            let isDone = false
            let p = spawn(process.execPath, ['--input-type=module', '-e', code], {
                env: { ...process.env, SRC: pathToFileURL(path.join(getSrcDir(), 'WOrmMdb.mjs')).href, STORAGE: fp },
                windowsHide: true,
            })
            p.stdout.on('data', (c) => {
                out += c
            })
            p.stderr.on('data', (c) => {
                out += c
            })
            let pmBig = new Promise((resolve) => {
                p.on('close', (ec) => {
                    isDone = true
                    resolve(ec)
                })
            })

            //等他方開啟檔案(鎖檔出現)後, 再等其交易寫入首批列
            let sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
            let isOpened = () => isDone || fs.existsSync(fp.replace(/\.mdb$/, '.ldb'))
            while (!isOpened()) {
                await sleep(20)
            }
            await sleep(800)
            assert.ok(!isDone, `他方須仍在寫入: ${out}`)

            //本方: 各以一個可觀察之實例同時寫入
            let codes = []
            let one = async (fn) => {
                let inst = await w.init()
                let run = inst.jet.run
                inst.jet = {
                    ...inst.jet,
                    run: async (cmds, o) => {
                        let r = await run(cmds, o)
                        codes.push(...r.results.map((v) => v.errorCode).filter((v) => v !== undefined && v !== null))
                        return r
                    },
                }
                let r = await fn({ instance: inst })
                await inst.close()
                return r
            }
            let rs = await Promise.all([
                one((o) => w.insert({ id: 'n1', name: 'new', value: 11 }, o)),
                one((o) => w.insert([{ id: 'n2', name: 'new', value: 12 }, { id: 'keep', name: 'no' }], o)),
                one((o) => w.insertBulk([{ id: 'n3', name: 'new', value: 13 }, { id: 'n4', name: 'new', value: 14 }], o)),
                one((o) => w.save([{ id: 'u1', name: 'upd' }, { id: 'n5', name: 'new', value: 15 }], o)),
                one((o) => w.del([{ id: 'd1' }, { id: 'none' }], o)),
                one((o) => w.delAll({ name: 'gone' }, o)),
                one((o) => w.save([{ id: 's1', name: 'first' }, { id: 'S1', name: 'last' }, { id: 'n6', name: 'first', value: 16 }, { id: 'ｎ６', name: 'last' }], o)),
                one((o) => w.del([{ id: 'd2' }, { id: 'D2' }], o)),
            ])
            assert.strictEqual(await pmBig, 0, out)
            assert.deepStrictEqual(JSON.parse(out), { n: nBig, nInserted: nBig, ok: 1 })

            assert.deepStrictEqual(rs, [
                { n: 1, nInserted: 1, ok: 1 },
                { n: 2, nInserted: 1, ok: 1 },
                { n: 2, nInserted: 2, ok: 1 },
                [{ n: 1, nInserted: 0, nModified: 1, ok: 1 }, { n: 1, nInserted: 1, nModified: 0, ok: 1 }],
                [{ n: 1, nDeleted: 1, ok: 1 }, { n: 0, nDeleted: 0, ok: 1 }],
                { n: 2, nDeleted: 2, ok: 1 },
                [{ n: 1, nInserted: 0, nModified: 1, ok: 1 }, { n: 1, nInserted: 0, nModified: 1, ok: 1 }, { n: 1, nInserted: 1, nModified: 0, ok: 1 }, { n: 1, nInserted: 0, nModified: 1, ok: 1 }],
                [{ n: 1, nDeleted: 1, ok: 1 }, { n: 0, nDeleted: 0, ok: 1 }],
            ])
            assert.ok(codes.includes(3218) && codes.every((c) => c === 3218 || c === 3022), `錯誤碼${JSON.stringify(codes)}`)
            assert.deepStrictEqual(evs.filter((v) => v[0] === 'error'), [])

            let rows = await w.select()
            assert.strictEqual(rows.filter((v) => v.name === 'big').length, nBig)
            assert.deepStrictEqual(rows.filter((v) => v.name !== 'big').map((v) => `${v.id}:${v.name}:${v.value}`).sort(), [
                'keep:old:5', 'n1:new:11', 'n2:new:12', 'n3:new:13', 'n4:new:14', 'n5:new:15', 'n6:last:16', 's1:last:6', 'u1:upd:1',
            ])
        })

    })

})

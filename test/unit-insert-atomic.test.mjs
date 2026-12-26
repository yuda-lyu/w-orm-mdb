import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { pathToFileURL } from 'url'
import { isWindows, cleanStorage } from './unit-setup.mjs'
import { importSrc, getSrcDir } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-INS-01(多筆insert全有全無)
//  I1 只略過主鍵已存在者; 其他唯一索引、型別等任一筆失敗即整批reject, 且不寫入任何一筆(筆數增量0)
//  I2 主鍵相等與否以Jet之判定為準(大小寫、尾端空白、全半形); 同批重複者只寫第一筆; n、nInserted、returnList與事件次數之約定不變
//  I3 無衝突時啟動執行檔2次, 全數已存在為1次, 單筆為1次; 已存在之變體或同批內之變體很多時, 次數不隨筆數成長
//  I4 查詢與寫入之間他方寫入同一主鍵者: 回滾後重新查詢並排除再試, 多行程同時插入重疊主鍵時各鍵恰寫入一次
//  I5 他方鎖定而回滾者等待後再試(詳見unit-locked); 撞鍵而連續5次未能排除任何一筆即以Jet之錯誤reject
//  I6 未確知已回滾、提交失敗、開啟失敗者不再試


if (isWindows()) {
    describe('unit-insert-atomic', function() {

        this.timeout(120000)

        let fd = './test/temp-insert-atomic'
        let WOrmMdb = null
        let seq = 0

        before(async function() {
            cleanStorage(fd)
            fs.mkdirSync(fd, { recursive: true })
            WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
        })

        after(function() {
            cleanStorage(fd)
        })

        //mk, 新檔與新實例; cl為users(id、name、value DOUBLE)或uqx(id、code唯一、name)
        let mk = (cl = 'users', ext = {}) => {
            let fp = `${fd}/t${++seq}.mdb`
            fs.copyFileSync(cl === 'users' ? './test/assets/worm_def.mdb' : './test/assets/worm_pk_def.mdb', fp)
            let evs = []
            let opt = { url: 'mdb://:', db: 'worm', cl, fdModels: './test/assets/models', storage: fp, ...ext }
            let w = WOrmMdb(opt)
            w.on('error', (mode, data, msg) => {
                evs.push(['error', mode, msg])
            })
            w.on('change', (mode, data, res) => {
                evs.push(['change', mode, res])
            })
            return { w, evs, opt, fp }
        }

        //mkInst, 可觀察與改寫jet.run之實例; hook(k, cmds, opt, run)於第k次(自1起)呼叫時執行, 回傳undefined者照常執行
        let mkInst = async (w, hook = () => undefined) => {
            let inst = await w.init()
            let run = inst.jet.run
            let calls = []
            inst.jet = {
                ...inst.jet,
                run: async (cmds, opt) => {
                    calls.push({ tx: !!(opt && opt.useTransaction), cmds })
                    let r = await hook(calls.length, cmds, opt, run)
                    return r === undefined ? run(cmds, opt) : r
                },
            }
            return { inst, calls }
        }

        let ids = async (w) => {
            return (await w.select()).map((v) => v.id).sort()
        }

        describe('I1 全有全無', function() {

            it('中途撞及其他唯一索引: 整批reject, 其前後各筆皆不寫入, 發出一次error事件而無change', async function() {
                let { w, evs } = mk('uqx')
                await w.insert({ id: 'k0', code: 'C0' })
                evs.length = 0
                let err = null
                await w.insert([{ id: 'k1', code: 'C1' }, { id: 'k2', code: 'C0' }, { id: 'k3', code: 'C3' }]).catch((e) => {
                    err = e
                })
                assert.ok(err instanceof Error)
                assert.match(err.message, /duplicate|重複/)
                assert.deepStrictEqual(await ids(w), ['k0'])
                assert.deepStrictEqual(evs, [['error', 'insert', err.message]])
            })

            it('同批兩筆於其他唯一索引互撞: 整批reject且不寫入任何一筆', async function() {
                let { w } = mk('uqx')
                await assert.rejects(w.insert([{ id: 'k1', code: 'C1' }, { id: 'k2', code: 'C2' }, { id: 'k3', code: 'C1' }]))
                assert.deepStrictEqual(await ids(w), [])
            })

            it('同批有主鍵已存在者, 另一筆撞及其他唯一索引: 仍整批reject', async function() {
                let { w } = mk('uqx')
                await w.insert({ id: 'k0', code: 'C0' })
                await assert.rejects(w.insert([{ id: 'K0', code: 'C9' }, { id: 'k1', code: 'C1' }, { id: 'k2', code: 'C0' }]))
                assert.deepStrictEqual(await ids(w), ['k0'])
            })

            it('中途型別錯誤: 整批reject, 筆數增量為0', async function() {
                let { w } = mk()
                await w.insert({ id: 'k0', value: 0 })
                await assert.rejects(w.insert([{ id: 'k1', value: 1 }, { id: 'k2', value: 'abc' }, { id: 'k3', value: 3 }]))
                assert.deepStrictEqual(await ids(w), ['k0'])
            })

            it('主鍵已存在而被略過之筆不送Jet, 其他欄位之型別不影響同批其餘筆', async function() {
                let { w } = mk()
                await w.insert({ id: 'k0', value: 0 })
                assert.deepStrictEqual(await w.insert([{ id: 'k0', value: 'abc' }, { id: 'k1', value: 1 }]), { n: 2, nInserted: 1, ok: 1 })
                assert.strictEqual((await w.selectByPk('k0')).value, 0)
            })

            it('單筆撞及其他唯一索引或型別錯誤: reject; 主鍵已存在: nInserted為0', async function() {
                let { w } = mk('uqx')
                await w.insert({ id: 'k0', code: 'C0' })
                await assert.rejects(w.insert({ id: 'k1', code: 'C0' }))
                assert.deepStrictEqual(await w.insert({ id: 'K0 ', code: 'C1' }), { n: 1, nInserted: 0, ok: 1 })
                assert.deepStrictEqual(await ids(w), ['k0'])
            })

        })

        describe('I2 主鍵之相等依Jet', function() {

            it('同批大小寫、尾端空白、全半形不同之主鍵: 各只寫第一筆, returnList與輸入對位', async function() {
                let { w, evs } = mk()
                let rows = [
                    { id: 'Ab', name: '1' },
                    { id: 'x1', name: '2' },
                    { id: 'aB', name: '3' },
                    { id: 'ＡＢ', name: '4' },
                    { id: 'x2', name: '5' },
                    { id: 'AB  ', name: '6' },
                    { id: 'ｘ１', name: '7' },
                    { id: 'x3', name: '8' },
                ]
                let r = await w.insert(rows, { returnList: true })
                assert.deepStrictEqual(r, [1, 1, 0, 0, 1, 0, 0, 1].map((v) => {
                    return { n: 1, nInserted: v, ok: 1 }
                }))
                let rs = (await w.select()).map((v) => `${v.id}:${v.name}`).sort()
                assert.deepStrictEqual(rs, ['Ab:1', 'x1:2', 'x2:5', 'x3:8'])
                assert.deepStrictEqual(evs.map((v) => v[0]), ['change'], '再試不得多發事件')
            })

        })

        describe('I3 啟動執行檔之次數', function() {

            it('無衝突2次(查詢、交易寫入), 全數已存在1次, 單筆1次', async function() {
                let { w } = mk()
                let { inst, calls } = await mkInst(w)
                let rows = Array.from({ length: 450 }, (v, i) => {
                    return { id: `k${i}`, value: i }
                })
                assert.deepStrictEqual(await w.insert(rows, { instance: inst }), { n: 450, nInserted: 450, ok: 1 })
                assert.deepStrictEqual(calls.map((v) => v.tx), [false, true])
                calls.length = 0
                assert.deepStrictEqual(await w.insert(rows, { instance: inst }), { n: 450, nInserted: 0, ok: 1 })
                assert.deepStrictEqual(calls.map((v) => v.tx), [false])
                calls.length = 0
                assert.deepStrictEqual(await w.insert({ id: 'one' }, { instance: inst }), { n: 1, nInserted: 1, ok: 1 })
                assert.deepStrictEqual(calls.map((v) => [v.tx, v.cmds.length]), [[false, 1]])
                await inst.close()
            })

            it('已存在者皆為快速鍵辨識不出之變體(全形)120筆: 結果正確, 交易次數不隨筆數成長', async function() {
                let { w } = mk()
                let full = (s) => {
                    return s.replace(/[A-Z0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
                }
                let keys = Array.from({ length: 120 }, (v, i) => `A${100 + i}`)
                await w.insertBulk(keys.map((k) => ({ id: full(k), name: 'old' })))
                let { inst, calls } = await mkInst(w)
                let rows = [{ id: 'new1' }, ...keys.map((k) => ({ id: k, name: 'new' })), { id: 'new2' }]
                assert.deepStrictEqual(await w.insert(rows, { instance: inst }), { n: 122, nInserted: 2, ok: 1 })
                let nTx = calls.filter((v) => v.tx).length
                assert.ok(nTx <= 3, `交易次數${nTx}`)
                await inst.close()
                let rs = await w.select()
                assert.strictEqual(rs.length, 122)
                assert.ok(rs.every((v) => v.name !== 'new'))
            })

        })

        describe('I2、I3 同批內之變體(快速鍵辨識不出者)', function() {

            let full = (s) => {
                return s.replace(/[A-Za-z0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
            }

            //insertBatch, 寫入後回傳啟動次數、逐筆結果與資料表內容
            let insertBatch = async (rows) => {
                let { w, evs } = mk()
                let { inst, calls } = await mkInst(w)
                let r = await w.insert(rows, { instance: inst, returnList: true })
                await inst.close()
                assert.deepStrictEqual(evs.map((v) => v[0]), ['change'])
                return { n: calls.length, ins: r.map((v) => v.nInserted), names: (await w.select()).map((v) => v.name).sort() }
            }

            for (let [m, n] of [[1, 7], [2, 8], [20, 8]]) {
                it(`變體${m}筆: 啟動${n}次, 各只寫先出現者`, async function() {
                    let keys = Array.from({ length: 30 }, (v, i) => `Ka${100 + i}`)
                    let rows = [
                        ...keys.map((id) => ({ id, name: `first${id}` })),
                        ...keys.slice(0, m).map((id) => ({ id: full(id), name: 'later' })),
                        { id: 'z', name: 'z' },
                    ]
                    let r = await insertBatch(rows)
                    assert.deepStrictEqual(r.ins, rows.map((v) => v.name === 'later' ? 0 : 1))
                    assert.deepStrictEqual(r.names, rows.map((v) => v.name).filter((v) => v !== 'later').sort())
                    assert.strictEqual(r.n, n)
                })
            }

            it('同一主鍵之變體64種: 只寫第一筆, 啟動次數不增', async function() {
                let rows = Array.from({ length: 64 }, (v, i) => {
                    return { id: [...'abcdef'].map((c, j) => (i >> j) & 1 ? full(c) : c).join(''), name: `n${i}` }
                })
                let r = await insertBatch([...rows, { id: 'z', name: 'z' }])
                assert.deepStrictEqual(r.names, ['n0', 'z'])
                assert.strictEqual(r.ins.filter((v) => v).length, 2)
                assert.strictEqual(r.n, 8)
            })

            it('寬鬆鍵相同而Jet視為相異者皆寫入; Jet視為相等而寬鬆鍵不同者仍只寫先出現者', async function() {
                let rows = [
                    { id: 'x1', name: '1' },
                    { id: 'x①', name: '2' }, //NFKC後同x1, Jet視為相異
                    { id: 'x2', name: '3' },
                    { id: 'ｘ２', name: '4' }, //同x2
                    { id: 'x3', name: '5' },
                    { id: 'x3😀', name: '6' }, //Jet忽略增補平面字元故同x3, NFKC不變
                    { id: 'x3\ufffd', name: '7' }, //同上
                    { id: 'ｘ１', name: '8' }, //同x1
                ]
                let r = await insertBatch(rows)
                assert.deepStrictEqual(r.ins, [1, 1, 1, 0, 1, 0, 0, 0])
                assert.deepStrictEqual(r.names, ['1', '2', '3', '5'])
            })

            it('判定同批變體之啟動失敗: 整批reject, 不寫入任何一筆', async function() {
                let { w } = mk()
                let { inst } = await mkInst(w, (k, cmds) => {
                    return cmds[0].type === 'query' && !/FROM/.test(cmds[0].sql) ? { ok: false, stopped: true, rolledBack: false, openFailed: false, error: 'can not compare', results: [] } : undefined
                })
                await assert.rejects(w.insert([{ id: 'a' }, { id: 'b' }, { id: 'ａ' }, { id: 'ｂ' }], { instance: inst }), { message: 'can not compare' })
                await inst.close()
                assert.deepStrictEqual(await ids(w), [])
            })

        })

        describe('I4 他方同時寫入', function() {

            it('查詢之後、寫入之前他方寫入同一主鍵: 該筆視為已存在, 其餘照常寫入', async function() {
                let { w, opt } = mk()
                let other = WOrmMdb(opt)
                let { inst, calls } = await mkInst(w, async (k) => {
                    if (k === 2) {
                        await other.init().then(async (si) => {
                            await si.jet.execute('INSERT INTO [users] ([id],[name]) VALUES (\'k1\',\'other\')')
                            await si.close()
                        })
                    }
                })
                let r = await w.insert([{ id: 'k0' }, { id: 'k1', name: 'mine' }, { id: 'k2' }], { instance: inst, returnList: true })
                assert.deepStrictEqual(r.map((v) => v.nInserted), [1, 0, 1])
                assert.deepStrictEqual(calls.map((v) => v.tx), [false, true, false, true])
                await inst.close()
                assert.strictEqual((await w.selectByPk('k1')).name, 'other')
            })

            it('數字主鍵: 再試之交易內查得該主鍵者同樣視為已存在, 其餘照常寫入', async function() {
                let { w } = mk()
                let isTx = false
                let nDup = 0
                let { inst, cmds } = mkStubInst({ id: DataTypes.INTEGER, name: DataTypes.TEXT }, (c) => {
                    if (c.type === 'query') { //他方於第二次交易之前寫入2, 交易以外之查詢皆在其寫入之前
                        let rows = isTx && nDup === 1 && c.sql.endsWith('= 2') ? [{ id: 2 }] : []
                        return { ok: true, count: rows.length, rows }
                    }
                    if (c.sql.includes('VALUES (2,') && nDup < 2) {
                        nDup++
                        return { ok: false, errorCode: 3022, error: 'dup' }
                    }
                    return { ok: true, n: 1 }
                })
                let run = inst.jet.run
                inst.jet.run = (cs, opt = {}) => {
                    isTx = opt.useTransaction === true
                    return run(cs, opt)
                }
                let r = await w.insert([1, 2, 3].map((id) => ({ id, name: 'n' })), { instance: inst, returnList: true })
                assert.deepStrictEqual(r.map((v) => v.nInserted), [1, 0, 1])
                assert.strictEqual(nDup, 2)
                assert.ok(!cmds.some((c) => c.type === 'query' && !c.sql.includes('FROM'))) //不同之數字不需詢問是否相等
            })

            it('交易內查無該主鍵而撞鍵, 回滾後查得該主鍵: 為他方寫入而非其他唯一索引', async function() {
                let { w } = mk()
                let fail = (results) => {
                    return { ok: false, stopped: true, rolledBack: true, openFailed: false, error: 'dup', results }
                }
                let dup = { ok: false, errorCode: 3022, error: 'dup' }
                let steps = [
                    { ok: true, results: [{ ok: true, rows: [] }] },
                    fail([dup]),
                    { ok: true, results: [{ ok: true, rows: [] }] },
                    { ok: true, results: [{ ok: true, rows: [] }] },
                    fail([{ ok: true, rows: [] }, dup]),
                    { ok: true, results: [{ ok: true, rows: [{ id: 'k0' }] }] },
                    { ok: true, results: [{ ok: true, n: 1 }] },
                ]
                let { inst, calls } = await mkInst(w, (k) => steps[k - 1])
                assert.deepStrictEqual(await w.insert([{ id: 'k0' }, { id: 'k1' }], { instance: inst }), { n: 2, nInserted: 1, ok: 1 })
                assert.strictEqual(calls.length, steps.length)
                assert.deepStrictEqual(calls.map((v) => v.tx), [false, true, false, false, true, false, true])
                await inst.close()
            })

            it('兩行程同時插入重疊之主鍵各300筆(重疊200筆): nInserted總和等於相異主鍵數, 各鍵恰一列', async function() {
                let { w, fp } = mk()
                let code = `
let { default: W } = await import(process.env.SRC)
let w = W({ url: 'mdb://:', db: 'worm', cl: 'users', fdModels: './test/assets/models', storage: process.env.STORAGE })
let off = Number(process.env.OFF)
let r = await w.insert(Array.from({ length: 300 }, (v, i) => ({ id: 'k' + (i + off), value: i })))
console.log(JSON.stringify(r))
`
                let runProc = (off) => new Promise((resolve, reject) => {
                    let out = ''
                    let p = spawn(process.execPath, ['--input-type=module', '-e', code], {
                        env: { ...process.env, SRC: pathToFileURL(path.join(getSrcDir(), 'WOrmMdb.mjs')).href, STORAGE: path.resolve(fp), OFF: String(off) },
                        windowsHide: true,
                    })
                    p.stdout.on('data', (c) => {
                        out += c
                    })
                    p.stderr.on('data', (c) => {
                        out += c
                    })
                    p.on('close', (ec) => {
                        ec === 0 ? resolve(JSON.parse(out)) : reject(new Error(out))
                    })
                })
                let rs = await Promise.all([runProc(0), runProc(100)])
                assert.deepStrictEqual(rs.map((v) => [v.n, v.ok]), [[300, 1], [300, 1]])
                assert.strictEqual(rs[0].nInserted + rs[1].nInserted, 400)
                let ks = await ids(w)
                assert.strictEqual(ks.length, 400)
                assert.strictEqual(new Set(ks).size, 400)
            })

        })

        describe('I5、I6 再試之上限與不再試者', function() {

            let locked = { ok: false, stopped: true, rolledBack: true, openFailed: false, error: 'Could not update; currently locked.', results: [{ ok: false, errorCode: 3218, error: 'Could not update; currently locked.' }] }

            it('他方鎖定2次後恢復: 全數寫入', async function() {
                let { w } = mk()
                let n = 0
                let { inst } = await mkInst(w, (k, cmds, opt) => {
                    return opt && opt.useTransaction && n++ < 2 ? locked : undefined
                })
                assert.deepStrictEqual(await w.insert([{ id: 'k0' }, { id: 'k1' }], { instance: inst }), { n: 2, nInserted: 2, ok: 1 })
                assert.strictEqual(n, 3)
                await inst.close()
            })

            it('持續鎖定: 至等候上限後以Jet之錯誤reject, 不寫入任何一筆', async function() {
                let { w } = mk('users', { queryTimeoutMs: 1000 })
                let { inst, calls } = await mkInst(w, (k, cmds, opt) => {
                    return opt && opt.useTransaction ? locked : undefined
                })
                await assert.rejects(w.insert([{ id: 'k0' }, { id: 'k1' }], { instance: inst }), { message: 'Could not update; currently locked.' })
                assert.ok(calls.filter((v) => v.tx).length >= 2)
                await inst.close()
                assert.deepStrictEqual(await ids(w), [])
            })

            let dup = { ok: false, errorCode: 3022, error: 'dup' }
            let cases = [
                ['撞鍵而未能回滾', { ok: false, stopped: true, rolledBack: false, openFailed: false, error: 'dup', results: [dup] }, 'dup'],
                ['提交失敗(各筆皆成功)', { ok: false, stopped: true, rolledBack: true, openFailed: false, error: 'commit failed', results: [{ ok: true, n: 1 }, { ok: true, n: 1 }] }, 'commit failed'],
                ['開啟失敗', { ok: false, stopped: true, rolledBack: false, openFailed: true, error: 'open failed', results: [{ ok: false, errorCode: 3024, error: 'open failed' }] }, 'open failed'],
                ['執行檔回報整體失敗而無逐筆結果', { ok: false, stopped: true, rolledBack: false, openFailed: false, error: 'bad input', results: [] }, 'bad input'],
            ]
            for (let [nm, r, msg] of cases) {
                it(`${nm}: 整批reject, 不再試; 單筆者同樣不得當成已存在`, async function() {
                    let { w } = mk()
                    let { inst, calls } = await mkInst(w, (k, cmds) => {
                        return cmds[0].type === 'execute' ? r : undefined
                    })
                    await assert.rejects(w.insert([{ id: 'k0' }, { id: 'k1' }], { instance: inst }), { message: msg })
                    assert.strictEqual(calls.length, 2)
                    calls.length = 0
                    if (r.results.length !== 1 || r.results[0].errorCode !== 3022) {
                        await assert.rejects(w.insert({ id: 'k0' }, { instance: inst }), { message: msg })
                        assert.strictEqual(calls.length, 1)
                    }
                    await inst.close()
                })
            }

        })

    })
}

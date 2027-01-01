import assert from 'assert/strict'
import fs from 'fs'
import { spawnSync } from 'child_process'
import Sequelize from 'sequelize'
import { mkStubInst } from './tools/stubInst.mjs'
import { importSrc } from './tools/srcDir.mjs'
import { getBytesCases, TEXT_CASES } from './unit-bytes-setup.mjs'


//spec: rulebook_bytes.md之R-BYTES, 不經真實Jet之部分
//  B1、B3 換算; B6 一列合計之上限; B14 判定二進位之查詢只在必要時送出, 且失敗時明確回報; B15 以呼叫當下之位元組存入, 其後之改寫不影響
//本檔: 純函數(bytes.mjs、getCmd.mjs)與替身實例


let { DataTypes } = Sequelize

const kBytes = Buffer.from([1, 0, 255])


describe('unit-bytes', function() {
    let gc = null
    let WOrmMdb = null
    before(async function() {
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
        gc = await importSrc('getCmd.mjs')
    })

    describe('純函數', function() {
        let bs = null
        before(async function() {
            bs = await importSrc('bytes.mjs')
        })

        it('宣告為二進位之欄位型別: BLOB、STRING與CHAR之BINARY, 與名稱含blob、binary、image之字串型別, 其餘皆否', function() {
            let isBin = (type) => {
                return bs.getDeclBins({ a: { type } }, ['a'], 'id').length === 1
            }

            //DataTypes全部型別逐一判定, 只有BLOB為二進位
            let ts = Object.entries(DataTypes).filter(([, T]) => {
                return typeof T === 'function' && typeof T.key === 'string'
            })
            assert.equal(ts.length > 30, true)
            assert.deepEqual([...new Set(ts.filter(([, T]) => {
                return isBin(T)
            }).map(([k]) => {
                return k
            }))], ['BLOB'])

            assert.equal(isBin(new DataTypes.BLOB('long')), true)
            assert.equal(isBin(DataTypes.STRING(20).BINARY), true)
            assert.equal(isBin(DataTypes.CHAR(4).BINARY), true)
            assert.equal(isBin(DataTypes.STRING(20)), false)
            for (let t of ['IMAGE', 'LongBinary', 'VARBINARY(20)', 'blob']) {
                assert.equal(isBin(t), true, t)
            }
            //引號內之文字不是型別名
            for (let t of ['TEXT', 'MONEY', '', undefined, null, {}, 'ENUM(\'image\')', 'ENUM(\'a\',\'blob\')', 'TEXT DEFAULT \'binary\'']) {
                assert.equal(isBin(t), false, String(t))
            }
            assert.equal(isBin('VARBINARY(20) DEFAULT \'a\''), true)
        })

        it('以文字宣告之欄位作條件時所報之型別: 名稱含image等者為BLOB, 只在引號內者不是', async function() {
            let { chkFindColKind } = await importSrc('queryMemory.mjs')
            for (let [type, kind] of [['IMAGE', 'BLOB'], ['ENUM(\'image\')', 'unknown']]) {
                assert.throws(() => chkFindColKind({ a: { type } }, { a: 'x' }), (err) => {
                    return (err.message ?? err) === `invalid find: column type ${kind} is not supported at [find.a]`
                })
            }
        })

        it('getDeclBins: 只取所給欄位中宣告為二進位者, 主鍵欄(不分大小寫)除外', function() {
            let b = { type: new DataTypes.BLOB() }
            let attrs = { ID: b, a: b, b: { type: new DataTypes.STRING() }, c: b }
            assert.deepEqual(bs.getDeclBins(attrs, ['ID', 'a', 'b', 'x'], 'id'), ['a'])
            assert.deepEqual(bs.getDeclBins(attrs, ['a', 'c'], 'c'), ['a'])
        })

        it('B1、B3 toBinary: 位元組值取所指範圍, 字串取UTF-8, 有限數字陣列取低8位元, 其他為null', function() {
            for (let [nm, v, hex] of [...getBytesCases(), ...TEXT_CASES]) {
                let b = bs.toBinary(v)
                assert.equal(Buffer.isBuffer(b), true, nm)
                assert.equal(b.toString('hex'), hex, nm)
            }
            //字串包裝物件同字串
            assert.equal(bs.toBinary(new String('ab')).toString('hex'), '6162') // eslint-disable-line no-new-wrappers
            for (let v of [5, 0, true, false, 5n, {}, { length: 1, 0: 1 }, [NaN], [Infinity], [1, '2'], [1n], [null], new Array(1), new Date(0), new Map(), Symbol('a'), () => {}]) {
                assert.equal(bs.toBinary(v), null, Object.prototype.toString.call(v))
            }

            //是否為陣列只看Array.isArray(T15.2), 不看可自訂之標籤
            let tagged = (o, value) => {
                return Object.defineProperty(o, Symbol.toStringTag, { value })
            }
            assert.equal(bs.toBinary(tagged([1, 255], 'Row')).toString('hex'), '01ff')
            for (let v of [{}, { length: 0 }, { length: 1, 0: 1 }]) {
                assert.equal(bs.toBinary(tagged(v, 'Array')), null)
            }
        })

        it('B6 cvRowBytes: 一列內二進位欄合計恰為上限者可存, 逾1者指出最長之欄', function() {
            assert.equal(bs.LEN_BYTES_MAX, 1500000)
            let bins = new Set(['a', 'b', 'c'])
            let row = (na, nb, nc) => {
                return { a: Buffer.alloc(na), b: Buffer.alloc(nb), c: Buffer.alloc(nc) }
            }
            let msg = (...ns) => {
                return bs.cvRowBytes(row(...ns), ['a', 'b', 'c'], bins, 'data[3]').msg
            }
            let ans = (c) => {
                return `invalid data: bytes are too long at [data[3].${c}], at most 1500000 bytes in one row`
            }
            assert.equal(msg(500000, 500000, 500000), null)
            assert.equal(msg(500001, 500000, 500000), ans('a'))
            assert.equal(msg(500000, 500001, 500000), ans('b'))
            assert.equal(msg(500000, 500000, 500001), ans('c'))
            assert.equal(msg(0, 750001, 750001), ans('b'))

            //字串以其UTF-8之長度計
            assert.equal(bs.cvRowBytes({ a: '中'.repeat(500000) }, ['a'], bins, 'data[0]').msg, null)
            assert.equal(bs.cvRowBytes({ a: '中'.repeat(500001) }, ['a'], bins, 'data[3]').msg, ans('a'))
        })

        it('B8 cvRowBytes: 一列內多欄不合者依所給之欄位順序取第一個', function() {
            let bins = new Set(['a', 'b'])
            for (let cols of [['a', 'b'], ['b', 'a']]) {
                assert.equal(bs.cvRowBytes({ a: 5, b: 6 }, cols, bins, 'data[0]').msg, `invalid data: only bytes, a string or an array of numbers can be stored at [data[0].${cols[0]}]`)
            }
        })

        it('README之還原程式碼: 只改列出之舊列並依原值種類還原, 其餘列不動', async function() {
            let s = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
            let code = /```js\n(\/\/olds: [\s\S]+?)```/.exec(s)[1]
            let AsyncFunction = (async () => {}).constructor
            let u16 = (v) => {
                return Buffer.from(String(v), 'utf16le')
            }
            let rows = { a: u16('中文A'), b: u16([1, 300, -1]), c: u16(new Uint16Array([1, 65535])), n: Buffer.from('AB') }
            let wo = {
                selectByPk: async (id) => {
                    return { id, content: rows[id] }
                },
                select: async () => {
                    throw new Error('不得讀取全部列')
                },
                save: async (v) => {
                    rows[v.id] = v.content
                },
            }
            await new AsyncFunction('wo', code)(wo)
            assert.deepEqual(rows, {
                a: Buffer.from('中文A'),
                b: Buffer.from([1, 44, 255]),
                c: Buffer.from(new Uint16Array([1, 65535]).buffer),
                n: Buffer.from('AB'),
            })

            //其他種類與不可還原者
            let fromOld = new AsyncFunction('wo', `${code}\nreturn fromOld`)
            fromOld = await fromOld(wo)
            assert.deepEqual(fromOld(u16(new BigInt64Array([5n, -6n])), BigInt64Array), Buffer.from(new BigInt64Array([5n, -6n]).buffer))
            assert.deepEqual(fromOld(u16(new Float32Array([1.5, NaN])), Float32Array), Buffer.from(new Float32Array([1.5, NaN]).buffer))
            assert.deepEqual(fromOld(Buffer.alloc(0), Uint8Array), Buffer.alloc(0))
            assert.equal(fromOld(u16('[object ArrayBuffer]'), 'text'), null)
            assert.equal(fromOld(u16('a\uFFFD'), 'text'), null)
            assert.equal(fromOld(Buffer.from([1]), 'text'), null)
        })

        it('cvRowBytes: 不改寫傳入之列, 只取自有之值, 只回傳二進位欄', function() {
            let row = { a: 'x', b: 'x', n: null, z: kBytes }
            let r = bs.cvRowBytes(row, ['constructor', 'a', 'b', 'n', 'u'], new Set(['a', 'n', 'u', 'constructor']), 'data[0]')
            assert.deepEqual(r, { msg: null, vs: { a: Buffer.from('x') } })
            assert.deepEqual(row, { a: 'x', b: 'x', n: null, z: kBytes })
        })

        it('cvReadBins: 只換算二進位欄之字串', function() {
            let rows = [{ a: 'AQD/', b: 'AQD/' }, { a: null, b: null }, { a: '' }]
            assert.equal(bs.cvReadBins(rows, new Set(['a'])), rows)
            assert.deepEqual(rows, [{ a: kBytes, b: 'AQD/' }, { a: null, b: null }, { a: Buffer.alloc(0) }])
        })

        it('escVal: Buffer為0x十六進位, 長度0為空字串', function() {
            assert.equal(gc.escVal(kBytes), '0x0100ff')
            assert.equal(gc.escVal(Buffer.from([7])), '0x07')
            assert.equal(gc.escVal(Buffer.alloc(0)), '\'\'')
        })

        it('getIsBin與isBinRow: 語句引用之名稱經跳脫; 文字常值未改變者不是二進位, 查詢失敗者視為二進位', function() {
            assert.equal(
                gc.getIsBin('my tab', 'my col'),
                'SELECT [my col] AS [v] FROM [my tab] WHERE 1 = 0 UNION ALL SELECT \'a\' AS [v] FROM (SELECT Count(*) AS [n] FROM [my tab] WHERE 1 = 0) AS [x]'
            )
            assert.equal(gc.isBinRow({ ok: true, rows: [{ v: 'a' }] }), false)
            assert.equal(gc.isBinRow({ ok: true, rows: [{ v: 'YQA=' }] }), true)
            assert.equal(gc.isBinRow({ ok: false }), true)
        })

    })

    describe('替身實例', function() {
        let attrs = {
            id: DataTypes.STRING,
            str: DataTypes.STRING,
            blo: DataTypes.BLOB,
            img: DataTypes.BLOB,
        }
        let getMsg = (e) => {
            return typeof e === 'string' ? e : e.message
        }
        let getExes = (cmds) => {
            return cmds.filter((c) => {
                return c.type === 'execute'
            }).map((c) => {
                return c.sql
            })
        }
        let isProbe = (c) => {
            return /UNION ALL/.test(c.sql)
        }

        //open, fun處置判定二進位之查詢以外之指令, probe處置判定查詢
        let open = (fun, probe = () => ({ ok: true, rows: [{ v: 'YQA=' }] }), ats = attrs) => {
            let { inst, cmds } = mkStubInst(ats, (c) => {
                return isProbe(c) ? probe(c) : fun(c)
            })
            let w = WOrmMdb({ url: 'mdb://:', db: 'worm', cl: 'users', fdModels: './none', storage: './none.mdb' })
            let errs = []
            w.on('error', (mode, data, err) => {
                errs.push([mode, getMsg(err)])
            })
            return { w, cmds, errs, option: { instance: inst } }
        }
        let okExe = () => {
            return { ok: true, n: 1 }
        }
        let calls = {
            insert: (w, rows, option) => {
                return w.insert(rows, option)
            },
            insertBulk: (w, rows, option) => {
                return w.insertBulk(rows, option)
            },
            save: (w, rows, option) => {
                return w.save(rows, option)
            },
        }
        let okAny = (c) => {
            return c.type === 'query' ? { ok: true, rows: [] } : okExe()
        }

        it('B14 寫入: 宣告為二進位之欄皆未給值者不送判定查詢, 有給值者只查該欄且先於寫入', async function() {
            for (let [nm, fn] of Object.entries(calls)) {
                let { w, cmds, option } = open(okAny)
                let nEmpty = 0
                let run = option.instance.jet.run
                option.instance.jet.run = (cs, opt) => {
                    nEmpty += cs.length === 0 ? 1 : 0
                    return run(cs, opt)
                }
                await fn(w, [{ id: 'a', str: 'x', blo: null }, { id: 'b', img: undefined }], option)
                assert.equal(cmds.filter(isProbe).length, 0, nm)
                assert.equal(cmds.length > 0, true, nm)
                assert.equal(nEmpty, 0, nm)

                cmds.length = 0
                await fn(w, [{ id: 'a', str: 'x' }, { id: 'b', img: kBytes }], option)
                assert.deepEqual(cmds.filter(isProbe), [{ type: 'query', sql: gc.getIsBin('users', 'img'), stopOnError: false, tx: false }], nm)
                assert.equal(isProbe(cmds[0]), true, nm)
                assert.equal(cmds.some((c) => {
                    return c.type === 'execute' && c.sql.includes('0x0100ff')
                }), true, nm)
            }
        })

        it('B14 寫入: 不可存入者未送出任何寫入', async function() {
            for (let [nm, fn] of Object.entries(calls)) {
                let { w, cmds, option } = open(okAny)
                let r = await fn(w, [{ id: 'a', str: kBytes, blo: kBytes }], option).catch((err) => {
                    return err.message
                })
                let msg = 'invalid data: bytes can not be stored at [data[0].str]'
                assert.deepEqual(r, nm === 'save' ? [{ n: 1, nInserted: 0, nModified: 0, ok: 0, err: msg }] : msg, nm)
                assert.equal(cmds.filter((c) => {
                    return c.type === 'execute'
                }).length, 0, nm)
            }
        })

        it('B14 判定查詢連線失敗者整批reject, 不寫入', async function() {
            for (let [nm, fn] of Object.entries(calls)) {
                let { w, cmds, option } = open(okAny)
                let run = option.instance.jet.run
                option.instance.jet.run = async (cs, opt) => {
                    return cs.some(isProbe) ? { ok: false, openFailed: true, error: 'can not open', results: [{ ok: false, error: 'can not open' }] } : run(cs, opt)
                }
                await assert.rejects(fn(w, [{ id: 'a', blo: kBytes }], option), (e) => {
                    return (typeof e === 'string' ? e : e.message) === 'can not open'
                }, nm)
                assert.equal(cmds.length, 0, nm)
            }
        })

        it('B14 判定查詢因該欄不存在而失敗者, 以其後寫入之錯誤回報', async function() {
            let bad = () => {
                return { ok: false, errorCode: 3127, error: 'no such column' }
            }
            for (let nm of ['insert', 'insertBulk']) {
                let { w, option } = open((c) => {
                    return c.type === 'query' ? { ok: true, rows: [] } : bad()
                }, () => {
                    return { ok: false, errorCode: 0, error: 'probe failed' }
                })
                await assert.rejects(calls[nm](w, [{ id: 'a', blo: kBytes }], option), (e) => {
                    return (typeof e === 'string' ? e : e.message) === 'no such column'
                }, nm)
            }
        })

        it('B14 讀取: 判定查詢與原查詢同一次送出; model無二進位欄者只送原查詢', async function() {
            let rows = () => {
                return { ok: true, rows: [{ id: 'a', str: 'AQD/', blo: 'AQD/', img: 'AQD/' }] }
            }
            let probe = (c) => {
                return { ok: true, rows: [{ v: c.sql === gc.getIsBin('users', 'blo') ? 'YQA=' : 'a' }] }
            }
            let ans = { id: 'a', str: 'AQD/', blo: kBytes, img: 'AQD/' }
            for (let fn of ['select', 'selectByPk']) {
                let { w, cmds, option } = open(rows, probe)
                let nRun = 0
                let run = option.instance.jet.run
                option.instance.jet.run = (cs, opt) => {
                    nRun++
                    return run(cs, opt)
                }
                let get = async (w, option) => {
                    return fn === 'select' ? (await w.select({}, option))[0] : w.selectByPk('a', option)
                }
                let main = { type: 'query', sql: fn === 'select' ? gc.getSelectAll('users') : gc.getSelectByPk('users', 'id', 'a'), tx: false }
                let mkProbe = (c) => {
                    return { type: 'query', sql: gc.getIsBin('users', c), stopOnError: false, tx: false }
                }
                assert.deepEqual(await get(w, option), ans, fn)
                assert.equal(nRun, 1, fn)
                assert.deepEqual(cmds, [main, mkProbe('blo'), mkProbe('img')], fn)

                //只有一個宣告為二進位之欄
                let one = open(rows, probe, { id: DataTypes.STRING, blo: DataTypes.BLOB })
                assert.deepEqual(await get(one.w, one.option), ans, fn)
                assert.deepEqual(one.cmds, [main, mkProbe('blo')], fn)

                //沒有者
                let non = open(rows, probe, { id: DataTypes.STRING, str: DataTypes.STRING })
                non.option.instance.jet.run = () => {
                    return Promise.reject(new Error('not expected'))
                }
                assert.deepEqual(await get(non.w, non.option), { ...ans, blo: 'AQD/' }, fn)
                assert.deepEqual(non.cmds, [main], fn)
            }
        })

        it('B14 讀取: 原查詢失敗者以其錯誤reject', async function() {
            for (let fn of ['select', 'selectByPk']) {
                let { w, option } = open(() => {
                    return { ok: false, errorCode: 3078, error: 'no such table' }
                })
                await assert.rejects(fn === 'select' ? w.select({}, option) : w.selectByPk('a', option), (e) => {
                    return (typeof e === 'string' ? e : e.message) === 'no such table'
                }, fn)
            }
        })

        it('B8、B9、B10、B6 不可存入者: insert與insertBulk整批reject且error事件一次, save該筆ok為0而其餘筆照常寫入', async function() {
            let long = Buffer.alloc(1500001)
            let cs = [
                [{ str: kBytes }, 'bytes can not be stored at [data[1].str]'],
                [{ str: new ArrayBuffer(0) }, 'bytes can not be stored at [data[1].str]'],
                [{ str: new Blob([]) }, 'a Blob can not be stored at [data[1].str]'],
                [{ blo: new Blob([]) }, 'a Blob can not be stored at [data[1].blo]'],
                [{ blo: 5 }, 'only bytes, a string or an array of numbers can be stored at [data[1].blo]'],
                [{ blo: kBytes, img: { a: 1 } }, 'only bytes, a string or an array of numbers can be stored at [data[1].img]'],
                [{ blo: kBytes, img: long }, 'bytes are too long at [data[1].img], at most 1500000 bytes in one row'],
            ]
            for (let [v, why] of cs) {
                let msg = `invalid data: ${why}`
                let rows = [{ id: 'a', blo: kBytes }, { id: 'b', ...v }, { id: 'c', str: kBytes }]
                for (let nm of ['insert', 'insertBulk']) {
                    let { w, cmds, errs, option } = open(okAny)
                    await assert.rejects(calls[nm](w, rows, option), (e) => {
                        return getMsg(e) === msg
                    }, `${nm} ${why}`)
                    assert.deepEqual(errs, [[nm, msg]])
                    assert.deepEqual(getExes(cmds), [])
                }
                let { w, cmds, option } = open(okAny)
                assert.deepEqual(await w.save(rows, option), [
                    { n: 1, nInserted: 1, nModified: 0, ok: 1 },
                    { n: 1, nInserted: 0, nModified: 0, ok: 0, err: msg },
                    { n: 1, nInserted: 0, nModified: 0, ok: 0, err: 'invalid data: bytes can not be stored at [data[2].str]' },
                ])
                assert.equal(getExes(cmds).length, 1)
            }
        })

        it('B8 save: 與良構不合、不可能存在之主鍵同批時, 各筆保留其原因', async function() {
            let lone = { id: 'a\ud800', str: kBytes }
            let far = 'z'.repeat(256)
            let msg = (k) => {
                return `invalid data: bytes can not be stored at [data[${k}].str]`
            }
            for (let autoInsert of [true, false]) {
                let { w, option } = open(okAny)
                let rs = await w.save([lone, { id: far, str: kBytes }, { id: far, str: 'x' }, { id: 'c', str: 'x' }], { ...option, autoInsert })
                assert.equal(rs[0].err, 'invalid id: string contains lone surrogate at [data[0].id]')
                assert.equal(rs[1].err, msg(1))
                assert.equal(rs[2].err === undefined, !autoInsert)
                assert.notEqual(rs[2].err, msg(2))
                assert.deepEqual(rs.map((r) => {
                    return [r.n, r.nInserted, r.ok]
                }), autoInsert ? [[1, 0, 0], [1, 0, 0], [1, 0, 0], [1, 1, 1]] : [[1, 0, 0], [1, 0, 0], [0, 0, 1], [0, 0, 1]])
            }
        })

        it('B4 save: 位元組相同者不送UPDATE, 不同者以0x寫入; 文字欄之值不作base64解讀', async function() {
            let cur = (c) => {
                return c.type === 'query' ? { ok: true, rows: [{ id: 'a', str: 'AQD/', blo: 'AQD/', img: null }] } : okExe()
            }
            let go = async (v) => {
                let { w, cmds, option } = open(cur)
                let [r] = await w.save([{ id: 'a', ...v }], option)
                assert.equal(r.ok, 1)
                return [r.nModified, getExes(cmds).length, getExes(cmds).join('')]
            }
            assert.deepEqual(await go({ blo: kBytes, str: 'AQD/' }), [0, 0, ''])
            assert.deepEqual(await go({ blo: new Uint8Array(kBytes), img: null }), [0, 0, ''])
            let [n, nExe, sql] = await go({ blo: [1, 0, 254] })
            assert.deepEqual([n, nExe, sql.includes('0x0100fe')], [1, 1, true])
            ;[n, nExe, sql] = await go({ blo: 'AQD/' })
            assert.deepEqual([n, nExe, sql.includes(`0x${Buffer.from('AQD/').toString('hex')}`)], [1, 1, true])
        })

        it('B1 日期之正規化與位元組之換算同時生效', async function() {
            let ats = { ...attrs, dat: DataTypes.DATE }
            let t = '2026-05-01T10:20:30+08:00'
            //存入者為本地之牆上時間, 依執行時之時區而異
            let d = new Date(t)
            let [mo, da, h, mi, s] = [d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0'))
            let reg = new RegExp(`${d.getFullYear()}-${mo}-${da}[ T]${h}:${mi}:${s}[^',#]*`)
            for (let [nm, fn] of Object.entries(calls)) {
                let sqls = []
                for (let ext of [{}, { blo: kBytes }]) {
                    let { w, cmds, option } = open(okAny, undefined, ats)
                    await fn(w, [{ id: 'a', dat: t, ...ext }], option)
                    sqls.push(getExes(cmds)[0])
                }
                assert.equal(sqls[1].includes('0x0100ff'), true, nm)
                assert.deepEqual(sqls.map((v) => reg.test(v)), [true, true], nm)
                assert.equal(sqls[1].match(reg)[0], sqls[0].match(reg)[0], nm)
                assert.equal(sqls[1].includes('+08:00'), false, nm)
            }
        })

        it('B5 宣告為STRING.BINARY而於Jet為二進位者不可作為條件且不刪除, 於Jet為文字者可', async function() {
            let ats = { ...attrs, sb: { type: DataTypes.STRING.BINARY, field: 'sbf' } }
            let rows = () => {
                return { ok: true, rows: [{ id: 'a', str: 'x', blo: 'AQD/', img: null, sb: 'AQD/' }], n: 1 }
            }
            let { w, cmds, option } = open(rows, undefined, ats)
            for (let fn of ['select', 'delAll']) {
                for (let find of [{ sb: 'AQD/' }, { sbf: 'AQD/' }, { $or: [{ id: 'a' }, { sb: null }] }]) {
                    await assert.rejects(w[fn](find, option), (e) => {
                        return /^invalid find: column type BLOB is not supported at \[find\.(sbf?|\$or\[1\]\.sb)\]$/.test(e.message)
                    }, `${fn} ${JSON.stringify(find)}`)
                }
            }
            assert.deepEqual(getExes(cmds), [])
            assert.deepEqual(await w.select({ str: 'x' }, option), [{ id: 'a', str: 'x', blo: kBytes, img: null, sb: kBytes }])

            let m = open(rows, () => {
                return { ok: true, rows: [{ v: 'a' }] }
            }, { ...attrs, sb: DataTypes.STRING.BINARY })
            assert.deepEqual(await m.w.select({ sb: 'AQD/' }, m.option), [{ id: 'a', str: 'x', blo: 'AQD/', img: null, sb: 'AQD/' }])
            assert.deepEqual(await m.w.select({ sb: 'x' }, m.option), [])
        })

        it('B5 條件之欄名以屬性名優先, 不因二進位欄之欄名與其相同而拒收; 含二進位欄之資料表可用主鍵條件', async function() {
            let ats = { ...attrs, sb: { type: DataTypes.STRING.BINARY, field: 'str' } }
            let { w, errs, option } = open(() => {
                return { ok: true, rows: [{ id: 'a', str: 'x', blo: 'AQD/', img: null, sb: 'AQD/' }, { id: 'b', str: 'y', blo: null, img: null, sb: null }] }
            }, undefined, ats)
            let a = { id: 'a', str: 'x', blo: kBytes, img: null, sb: kBytes }
            let b = { id: 'b', str: 'y', blo: null, img: null, sb: null }
            assert.deepEqual(await w.select({ str: 'x' }, option), [a])
            assert.deepEqual(await w.select({ id: 'b' }, option), [b])
            assert.deepEqual(await w.select({ $or: [{ id: 'b' }, { str: 'x' }] }, option), [a, b])
            assert.deepEqual(errs, [])
        })

        it('B5 二進位欄不放入記憶體過濾表', async function() {
            let { inst } = mkStubInst(attrs, (c) => {
                return { ok: true, rows: isProbe(c) ? [{ v: c.sql === gc.getIsBin('users', 'blo') ? 'YQA=' : 'a' }] : [{ id: 'a', str: 'x', blo: 'AQD/', img: 'y' }] }
            })
            let sqls = []
            let w = WOrmMdb({
                url: 'mdb://:',
                db: 'worm',
                cl: 'users',
                fdModels: './none',
                storage: './none.mdb',
                logging: true,
                logDetail: true,
                funLog: (label, safe, detail) => {
                    sqls.push(String(typeof detail === 'function' ? detail() : detail))
                }
            })
            assert.deepEqual(await w.select({ str: 'x' }, { instance: inst }), [{ id: 'a', str: 'x', blo: kBytes, img: 'y' }])
            let s = sqls.join('\n')
            assert.deepEqual([/\bstr\b/.test(s), /\bimg\b/.test(s), /\bblo\b/.test(s)], [true, true, false])
        })

        it('B15 呼叫後改寫位元組值不影響存入之內容', async function() {
            for (let [nm, fn] of Object.entries(calls)) {
                for (let k of getBytesCases().keys()) {

                    //每案重新產生, 因部分案例共用底層記憶體
                    let [lb, v, hex] = getBytesCases()[k]
                    if (hex === '') {
                        continue
                    }

                    //mem, 只含所指之範圍: Buffer之底層記憶體為共用之池, 不可改寫其他部分
                    let mem = ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v)
                    let { w, cmds, option } = open(okAny)
                    let pm = fn(w, [{ id: 'a', blo: v }], option)
                    mem.fill(0x5a)
                    await pm
                    let sql = cmds.find((c) => {
                        return c.type === 'execute'
                    }).sql
                    assert.equal(sql.includes(`0x${hex}`), true, `${nm} ${lb}`)
                }
            }
        })

        it('B15 打包後之dist之條件下(lodash之cloneDeep與原Buffer共用記憶體), 呼叫後改寫Buffer亦不影響存入之內容', function() {
            //打包後之lodash得見exports與module, 其cloneDeep即改以buffer.slice()複製Buffer; 於子行程造出相同條件, 並以cloneDeep之結果證明條件成立
            let code = `
                globalThis.exports = {}
                globalThis.module = { exports: globalThis.exports }
                let { default: cloneDeep } = await import('lodash-es/cloneDeep.js')
                let { importSrc } = await import(process.argv[1])
                let { mkStubInst, DataTypes } = await import(process.argv[2])
                let { default: WOrmMdb } = await importSrc('WOrmMdb.mjs')
                let b0 = Buffer.from('ab')
                let c0 = cloneDeep({ b0 }).b0
                b0.fill(0)
                let r = [c0.toString('hex')]
                for (let fn of ['insert', 'insertBulk', 'save']) {
                    let { inst, cmds } = mkStubInst({ id: DataTypes.STRING, blo: DataTypes.BLOB }, (c) => {
                        return c.type === 'query' ? { ok: true, rows: /UNION ALL/.test(c.sql) ? [{ v: 'YQA=' }] : [] } : { ok: true, n: 1 }
                    })
                    let w = WOrmMdb({ url: 'mdb://:', db: 'worm', cl: 'users', fdModels: './none', storage: './none.mdb' })
                    let b = Buffer.from('ab')
                    let pm = w[fn]([{ id: 'a', blo: b }], { instance: inst })
                    b.fill(0)
                    await pm
                    r.push(/0x([0-9a-f]+)/.exec(cmds.find((c) => c.type === 'execute').sql)[1])
                }
                console.log(JSON.stringify(r))`
            let r = spawnSync(process.execPath, ['--input-type=module', '-e', code, new URL('./tools/srcDir.mjs', import.meta.url).href, new URL('./tools/stubInst.mjs', import.meta.url).href], { encoding: 'utf8', timeout: 60000, windowsHide: true })
            assert.deepEqual([r.stdout.trim(), r.stderr], ['["0000","6162","6162","6162"]', ''])
        })

    })

})

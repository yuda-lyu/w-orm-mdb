import assert from 'assert/strict'
import { isWindows } from './unit-setup.mjs'
import { setupBytes, writeBy, getBytesCases, PATHS } from './unit-bytes-setup.mjs'


//spec: rulebook_bytes.md之R-BYTES(不可存入者明確失敗)
//  B8 非二進位欄(文字、數值、日期、布林、JSON, 與宣告為二進位而於Jet為文字者)收到位元組值: insert與insertBulk整批reject且不寫入任何一筆,
//     save該筆ok為0而同批其餘筆照常; 訊息為[invalid data: bytes can not be stored at [data[k].欄]]
//  B9 Blob與File存入任何欄皆拒絕, 訊息為[invalid data: a Blob can not be stored at [data[k].欄]]
//  B10 二進位欄收到位元組值、字串、數字陣列以外之值者拒絕, 訊息為[invalid data: only bytes, a string or an array of numbers can be stored at [data[k].欄]]
//  B11 非資料表欄位之鍵不寫入, 其值不檢核
//  B12 宣告為二進位而於Jet為文字之欄, 字串仍以文字存入
//  B13 本套件不執行model之setter與hook, 以所給之值判定


//非二進位欄, 末二者為宣告為二進位而於Jet為文字者
const NO_BYTES = ['str', 'txt', 'itg', 'dbl', 'dec', 'dat', 'dao', 'boo', 'jsn', 'mblo', 'msb']

const msgBytes = (k, c) => `invalid data: bytes can not be stored at [data[${k}].${c}]`
const msgBlob = (k, c) => `invalid data: a Blob can not be stored at [data[${k}].${c}]`
const msgOnly = (k, c) => `invalid data: only bytes, a string or an array of numbers can be stored at [data[${k}].${c}]`


if (isWindows()) {
    describe('unit-bytes-reject', function() {
        let env = null
        before(async function() {
            env = await setupBytes('bytes-reject')
        })
        after(function() {
            env.clean()
        })
        beforeEach(async function() {
            await env.run(['DELETE FROM [bt]'])
            env.evs.length = 0
        })

        //chkBads, 各案[案名, 欄名, 值, 訊息函數]皆拒絕, 有效之筆依各路徑之規則處置
        let chkBads = async (p, cs) => {
            let good = { id: 'good', str: 'g' }
            if (p.startsWith('save')) {
                let upd = p === 'save更新'

                //全部案例與有效之筆同批: 各案ok為0, 有效之筆照常
                let r = await writeBy(env.w, env.run, p, [...cs.map(([, c, v], k) => {
                    return { id: `k${k}`, [c]: v }
                }), good])
                assert.deepEqual(r.res, [...cs.map(([, c, , msg], k) => {
                    return { n: 1, nInserted: 0, nModified: 0, ok: 0, err: msg(k, c) }
                }), { n: 1, nInserted: upd ? 0 : 1, nModified: upd ? 1 : 0, ok: 1 }])

                //各案未寫入; 是否欄之空值為false
                let raws = await env.raw([])
                assert.equal(raws.good.str, 'g')
                assert.equal(Object.keys(raws).length, upd ? cs.length + 1 : 1)
                for (let [k, [nm, c]] of cs.entries()) {
                    if (upd) {
                        assert.equal(raws[`k${k}`][c], c === 'boo' ? false : null, nm)
                    }
                }
                return
            }

            //各案皆整批reject, error事件恰一次, 同批有效之筆亦未寫入
            for (let [nm, c, v, msg] of cs) {
                env.evs.length = 0
                let r = await writeBy(env.w, env.run, p, [good, { id: 'bad', [c]: v }])
                assert.equal(r.err, msg(1, c), nm)
                assert.deepEqual(env.evs.map((e) => {
                    return [e.ev, e.mode]
                }), [['error', p]], nm)
            }
            assert.deepEqual(await env.raw([]), {})
        }

        for (let p of PATHS) {

            it(`B8 ${p}: 各非二進位欄收到Buffer皆拒絕, 文字欄收到任一種位元組值(含長度0)皆拒絕`, async function() {
                await chkBads(p, [
                    ...NO_BYTES.map((c) => {
                        return [c, c, Buffer.from('a\u0000'), msgBytes]
                    }),
                    ...getBytesCases().map(([nm, v]) => {
                        return [nm, 'str', v, msgBytes]
                    }),
                ])
            })

            it(`B9 ${p}: 二進位欄與非二進位欄收到Blob、File皆拒絕`, async function() {
                await chkBads(p, [
                    ...['blo', 'vbi', 'str', 'itg', 'dat', 'boo', 'mblo'].map((c) => {
                        return [c, c, new Blob(['ab']), msgBlob]
                    }),
                    ['File', 'blo', new File(['ab'], 'x.txt'), msgBlob],
                ])
            })

            it(`B10 ${p}: 二進位欄收到不合之值者拒絕`, async function() {
                await chkBads(p, [
                    ['物件', { a: 1 }],
                    ['空物件', {}],
                    ['含非數字之陣列', [1, 'a']],
                    ['含NaN之陣列', [NaN]],
                    ['含null之陣列', [1, null]],
                    ['數值', 5],
                    ['布林', true],
                    ['Date', new Date(2026, 0, 1)],
                    ['BigInt', 5n],
                ].map(([nm, v]) => {
                    return [nm, 'blo', v, msgOnly]
                }))
            })

        }

        it('B8 索引最小者為準, 一列內依model宣告之欄位順序', async function() {
            let b = Buffer.from([1])
            for (let p of ['insert', 'insertBulk']) {
                let r = await writeBy(env.w, env.run, p, [{ id: 'a' }, { id: 'b', itg: b, str: b }, { id: 'c', blo: new Blob(['a']) }])
                assert.equal(r.err, msgBytes(1, 'str'), p)
            }
            let rs = await env.w.save([{ id: 'a' }, { id: 'b', itg: b, str: b }, { id: 'c', blo: new Blob(['a']) }])
            assert.deepEqual(rs.map((r) => {
                return r.err
            }), [undefined, msgBytes(1, 'str'), msgBlob(2, 'blo')])
        })

        it('B8 save之autoInsert為false且不存在者亦為該筆失敗; 與日期越界同批時各依其規則', async function() {
            let rs = await env.w.save([{ id: 'a', str: Buffer.from([1]) }, { id: 'b', str: 'x' }], { autoInsert: false })
            assert.deepEqual(rs, [
                { n: 1, nInserted: 0, nModified: 0, ok: 0, err: msgBytes(0, 'str') },
                { n: 0, nInserted: 0, nModified: 0, ok: 1 },
            ])

            //日期欄收到位元組值為該筆失敗, 不使整批reject
            rs = await env.w.save([{ id: 'a', dat: new Uint8Array([1, 2, 3]) }, { id: 'b', dat: '2026-05-01T10:00:00' }])
            assert.deepEqual(rs.map((r) => {
                return [r.ok, r.err]
            }), [[0, msgBytes(0, 'dat')], [1, undefined]])

            //已因位元組值定為失敗之列不檢查日期(R-DATE-02), 其餘列之越界日期仍使整批reject且不寫入
            await env.run(['DELETE FROM [bt]'])
            let far = '10000-01-01T00:00:00'
            rs = await env.w.save([{ id: 'a', str: Buffer.from([1]), dat: far }, { id: 'b', str: 'x' }])
            assert.deepEqual(rs.map((r) => {
                return [r.ok, r.err]
            }), [[0, msgBytes(0, 'str')], [1, undefined]])
            assert.deepEqual(Object.keys(await env.raw()), ['b'])
            await env.run(['DELETE FROM [bt]'])
            await assert.rejects(env.w.save([{ id: 'a', str: Buffer.from([1]) }, { id: 'b', dat: far }]), (e) => {
                return e.message === 'invalid data: date is not a valid time in years 100-9999 at [data[1].dat]'
            })
            assert.deepEqual(await env.raw(), {})
        })

        it('B8 主鍵欄收到位元組值依主鍵之既有規則拒絕', async function() {
            for (let p of ['insert', 'insertBulk']) {
                let r = await writeBy(env.w, env.run, p, [{ id: Buffer.from('a') }])
                assert.equal(r.err, 'invalid id: not a string or finite number at [data[0].id]', p)
            }
            assert.deepEqual(await env.raw(), {})
        })

        it('B11 非資料表欄位之鍵帶位元組值、Blob或不合之值者照常寫入其餘欄', async function() {
            let r = await env.w.insert([{ id: 'a', str: 'x', nocol: Buffer.from([1]), nocol2: new Blob(['a']) }])
            assert.deepEqual(r, { n: 1, nInserted: 1, ok: 1 })
            assert.equal((await env.raw()).a.str, 'x')
        })

        it('B12 宣告為二進位而於Jet為文字者: 字串以文字存入與讀回, 可再存為相同', async function() {
            for (let p of PATHS) {
                await env.run(['DELETE FROM [bt]'])
                let r = await writeBy(env.w, env.run, p, [{ id: 'a', mblo: '中a', msb: 'b\'c' }])
                assert.equal(r.err, undefined, p)
                let raws = await env.raw([])
                assert.deepEqual([raws.a.mblo, raws.a.msb], ['中a', 'b\'c'], p)
            }
            let v = await env.w.selectByPk('a')
            assert.deepEqual([v.mblo, v.msb], ['中a', 'b\'c'])
            let [r] = await env.w.save([{ id: 'a', mblo: '中a', msb: 'b\'c' }])
            assert.equal(r.nModified, 0)

            //宣告為STRING.BINARY而於Jet為文字者照常可作為條件
            assert.equal((await env.w.select({ msb: 'b\'c' })).length, 1)
        })

        it('B8 事件之數據為呼叫端所給之值', async function() {
            let b = new Uint8Array([1, 0])
            await env.w.insert([{ id: 'a', blo: b, dat: '2026-05-01T10:00:00' }])
            assert.deepEqual(env.evs.map((e) => {
                return [e.ev, e.mode, e.data[0].blo]
            }), [['change', 'insert', b]])
        })

    })

    //判定欄型之語句以[v]為別名(getIsBin), 欄名恰為v者亦須判對
    describe('unit-bytes-reject 欄名恰為v', function() {
        for (let [t, jetType, declType, v, stored] of [
            ['宣告為二進位而於Jet為文字', 'TEXT(255)', 'STRING.BINARY', '中a', '中a'],
            ['二進位', 'LONGBINARY', 'BLOB', Buffer.from([1, 0, 255]), '0100ff'],
        ]) {
            it(`B12 ${t}: 依其Jet欄型存入與讀回`, async function() {
                let env = await setupBytes('bytes-col-v', {
                    sql: `CREATE TABLE [bt] ([id] TEXT(255) CONSTRAINT [pk] PRIMARY KEY, [v] ${jetType})`,
                    model: `module.exports = (sequelize, DataTypes) => sequelize.define('bt', {
    id: { type: DataTypes.STRING, primaryKey: true, allowNull: false },
    v: { type: DataTypes.${declType} },
}, { tableName: 'bt' })
`,
                })
                try {
                    for (let p of PATHS) {
                        await env.run(['DELETE FROM [bt]'])
                        let r = await writeBy(env.w, env.run, p, [{ id: 'a', v }])
                        assert.equal(r.err, undefined, p)
                        assert.equal([r.res].flat()[0].ok, 1, p)
                        assert.deepEqual(await env.raw(jetType === 'LONGBINARY' ? ['v'] : []), { a: { id: 'a', v: stored } }, p)
                        assert.deepEqual((await env.w.selectByPk('a')).v, v, p)
                    }
                    let [r] = await env.w.save([{ id: 'a', v }])
                    assert.deepEqual([r.ok, r.nModified], [1, 0])
                }
                finally {
                    env.clean()
                }
            })
        }
    })

    describe('unit-bytes-reject setter', function() {
        let env = null
        before(async function() {
            env = await setupBytes('bytes-setter', {
                sql: 'CREATE TABLE [bt] ([id] TEXT(255) CONSTRAINT [pk] PRIMARY KEY, [str] TEXT(255), [blo] LONGBINARY)',
                model: `module.exports = (sequelize, DataTypes) => sequelize.define('bt', {
    id: { type: DataTypes.STRING, primaryKey: true, allowNull: false },
    str: { type: DataTypes.STRING, set(v) { this.setDataValue('str', Buffer.isBuffer(v) ? 'set' : Buffer.from('a')) } },
    blo: { type: DataTypes.BLOB, set(v) { this.setDataValue('blo', 'set') } },
}, { tableName: 'bt', hooks: { beforeCreate: (o) => { o.str = 'hook' } } })
`,
            })
        })
        after(function() {
            env.clean()
        })

        it('B13 model之setter與hook不執行, 以所給之值判定與存入', async function() {
            for (let p of PATHS) {
                await env.run(['DELETE FROM [bt]'])
                let r = await writeBy(env.w, env.run, p, [{ id: 'a', str: 'x', blo: Buffer.from([1]) }])
                assert.equal(r.err, undefined, p)
                assert.deepEqual((await env.raw(['blo'])).a, { id: 'a', str: 'x', blo: '01' }, p)
                await env.run(['DELETE FROM [bt]'])
                r = await writeBy(env.w, env.run, p, [{ id: 'a', str: Buffer.from('a') }])
                assert.equal(p.startsWith('save') ? r.res[0].err : r.err, msgBytes(0, 'str'), p)
            }
        })

    })

}

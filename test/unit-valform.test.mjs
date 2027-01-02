import assert from 'assert/strict'
import vm from 'vm'
import Sequelize from 'sequelize'
import { mkStubInst } from './tools/stubInst.mjs'
import { importSrc } from './tools/srcDir.mjs'


//spec: rulebook_valform.md之R-VALFORM(沒有可寫入形式之欄位值一律拒絕), 不經真實Jet之部分; 真實Jet者見unit-valform-jet
//  R-VALFORM-01 何者沒有可寫入之形式: 函數、Symbol、陣列、沒有自己之文字寫法之物件於任何欄皆是; 有自己之文字寫法之物件只於文字欄是
//  R-VALFORM-02 先於送出任何語句判定: insert、insertBulk整批拒絕且error事件恰一次, save該筆ok為0而同批其餘筆照常; 取索引最小者, 一列內依欄位順序
//  R-VALFORM-03 escVal為最後防線


let { DataTypes } = Sequelize

class Plain {
    constructor() {
        this.a = 1
    }
}
class Texted {
    toString() {
        return 'secret 1.25'
    }
}


//ALWAYS, 於任何欄皆不可存入者: [案名, 值之產生函數, 種類]
const ALWAYS = [
    ['一般物件', () => ({ a: 1 }), 'an object'],
    ['空物件', () => ({}), 'an object'],
    ['無原型物件', () => Object.assign(Object.create(null), { a: 1 }), 'an object'],
    ['toString不是函數之物件', () => ({ toString: 1 }), 'an object'],
    ['Symbol.toPrimitive為null之物件', () => ({ [Symbol.toPrimitive]: null }), 'an object'],
    ['沒有自訂toString之類別實例', () => new Plain(), 'an object'],
    ['只有toJSON之物件', () => ({ toJSON: () => 'x' }), 'an object'],
    ['標籤偽成String之物件', () => ({ [Symbol.toStringTag]: 'String' }), 'an object'],
    ['標籤偽成Date之物件', () => ({ [Symbol.toStringTag]: 'Date' }), 'an object'],
    ['arguments', () => (function() {
        return arguments
    })(1), 'an object'],
    ['Map', () => new Map([['k', 1]]), 'an object'],
    ['Set', () => new Set([1]), 'an object'],
    ['WeakMap', () => new WeakMap(), 'an object'],
    ['Promise', () => Promise.resolve(1), 'an object'],
    ['迭代器', () => [1][Symbol.iterator](), 'an object'],
    ['空陣列', () => [], 'an array'],
    ['一個元素之陣列', () => [12], 'an array'],
    ['陣列', () => [1, 2], 'an array'],
    ['巢狀陣列', () => [[1], [{ a: 1 }]], 'an array'],
    ['自訂toString之陣列', () => Object.assign([1], { toString: () => 'x' }), 'an array'],
    ['他領域之陣列', () => vm.runInNewContext('[1, 2]'), 'an array'],
    ['函數', () => function f() {}, 'a function'],
    ['類別', () => Plain, 'a function'],
    ['自訂toString之函數', () => Object.assign(() => 1, { toString: () => 'x' }), 'a function'],
    ['Symbol', () => Symbol('s'), 'a symbol'],
    ['Symbol之包裝物件', () => Object(Symbol('s')), 'a symbol'],
]

//TEXTED, 有自己之文字寫法之物件: 只於文字欄不可存入
const TEXTED = [
    ['自訂toString之物件', () => ({ toString: () => '1.25' })],
    ['自訂Symbol.toPrimitive之物件', () => ({ [Symbol.toPrimitive]: () => '1.25' })],
    ['無原型而自訂toString之物件', () => Object.assign(Object.create(null), { toString: () => '1.25' })],
    ['自訂toString之類別實例', () => new Texted()],
    ['URL', () => new URL('http://a.b/')],
    ['RegExp', () => /a/g],
    ['Error', () => new Error('m')],
]

//KEPT, 有可寫入之形式者
const KEPT = [
    ['字串', () => 'a'], ['空字串', () => ''], ['數值', () => 1.5], ['NaN', () => NaN], ['BigInt', () => 12n], ['布林', () => false], ['null', () => null], ['undefined', () => undefined],
    ['Date', () => new Date(2026, 5, 15)], ['無效之Date', () => new Date(NaN)], ['Date子類別', () => new (class D extends Date {})(0)], ['他領域之Date', () => vm.runInNewContext('new Date(0)')],
    ['String之包裝物件', () => new String('a')], ['Number之包裝物件', () => new Number(5)], ['Boolean之包裝物件', () => new Boolean(false)], ['BigInt之包裝物件', () => Object(12n)], // eslint-disable-line no-new-wrappers
    ['他領域之String包裝物件', () => vm.runInNewContext('new String("a")')],
]


describe('unit-valform', function() {
    let vf = null
    let bs = null
    let gc = null
    let WOrmMdb = null
    before(async function() {
        vf = await importSrc('valForm.mjs')
        bs = await importSrc('bytes.mjs')
        gc = await importSrc('getCmd.mjs')
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
    })

    describe('純函數', function() {

        it('R-VALFORM-01 getNoForm: 各種類於文字欄與其他欄', function() {
            for (let [nm, mk, what] of ALWAYS) {
                assert.equal(vf.getNoForm(mk()), what, nm)
                assert.equal(vf.getNoForm(mk(), true), what, `${nm}, 文字欄`)
            }
            for (let [nm, mk] of TEXTED) {
                assert.equal(vf.getNoForm(mk()), '', nm)
                assert.equal(vf.getNoForm(mk(), true), 'an object', `${nm}, 文字欄`)
            }
            for (let [nm, mk] of KEPT) {
                assert.equal(vf.getNoForm(mk()), '', nm)
                assert.equal(vf.getNoForm(mk(), true), '', `${nm}, 文字欄`)
            }
        })

        it('R-VALFORM-01 getNoForm: 不執行物件之toString', function() {
            let n = 0
            let v = {
                toString: () => {
                    n++
                    return 'x'
                },
            }
            vf.getNoForm(v)
            vf.getNoForm(v, true)
            assert.equal(n, 0)
        })

        it('R-VALFORM-01 isTextCol: 數值、日期、布林、TIME以外之型別為文字欄; 以字串所寫之型別依其名稱', function() {
            let isText = (type) => {
                let sq = new Sequelize({ dialect: 'sqlite', logging: false })
                return vf.isTextCol(sq.define('t', { a: { type } }).rawAttributes, 'a')
            }
            let D = DataTypes
            for (let type of [D.STRING, D.STRING(20), D.CHAR(4), D.TEXT, D.CITEXT, D.UUID, D.ENUM('a', 'b'), D.JSON, D.JSONB, D.BLOB, D.STRING.BINARY, 'NVARCHAR(20)', 'LONGTEXT', 'memo', 'GUID', 'ENUM(\'a\')', 'JSON', 'VARBINARY(20)', 'IMAGE']) {
                assert.equal(isText(type), true, String(type.key ?? type))
            }
            for (let type of [D.INTEGER, D.BIGINT, D.SMALLINT, D.TINYINT, D.FLOAT, D.REAL, D.DOUBLE, D.DECIMAL(18, 4), D.DATE, D.DATEONLY, D.TIME, D.BOOLEAN, 'MONEY', 'NUMERIC(18, 4)', 'SMALLDATETIME', 'COUNTER', 'BIT']) {
                assert.equal(isText(type), false, String(type.key ?? type))
            }
        })

        it('R-VALFORM-01 cvRowBytes: 一列內多欄不合者依欄位順序取第一個, 與位元組值、Blob同列時亦然; 未給文字欄者視為皆不是文字欄', function() {
            let row = { a: [1], b: {}, c: Buffer.from([1]), d: new Blob(['x']), e: new Texted() }
            let msg = (cols, texts) => bs.cvRowBytes(row, cols, new Set(), 'data[2]', texts).msg
            assert.equal(msg(['a', 'b', 'c']), 'invalid data: an array can not be stored at [data[2].a]')
            assert.equal(msg(['b', 'a', 'c']), 'invalid data: an object can not be stored at [data[2].b]')
            assert.equal(msg(['c', 'a']), 'invalid data: bytes can not be stored at [data[2].c]')
            assert.equal(msg(['d', 'a']), 'invalid data: a Blob can not be stored at [data[2].d]')
            assert.equal(msg(['e']), null)
            assert.equal(msg(['e'], new Set(['a'])), null)
            assert.equal(msg(['e'], new Set(['e'])), 'invalid data: an object can not be stored at [data[2].e]')
        })

        it('R-VALFORM-03 escVal: 沒有可寫入之形式者拋錯且不回顯值; 有自己之文字寫法之物件、包裝物件照寫', function() {
            for (let [nm, mk, what] of ALWAYS) {
                assert.throws(() => gc.escVal(mk()), { message: `invalid data: ${what} can not be stored` }, nm)
            }
            assert.equal(gc.escVal(new Texted()), '\'secret 1.25\'')
            assert.equal(gc.escVal(new Number(5)), '\'5\'') // eslint-disable-line no-new-wrappers
            assert.equal(gc.escVal(12n), '\'12\'')
            assert.equal(gc.escVal(''), '\'\'')
        })

    })

    describe('替身實例', function() {
        let attrs = {
            id: DataTypes.STRING,
            str: DataTypes.STRING,
            itg: DataTypes.INTEGER,
            dat: DataTypes.DATE,
            jsn: DataTypes.JSON,
            blo: DataTypes.BLOB,
            mblo: DataTypes.BLOB,
        }

        //open, 判定二進位之查詢: blo於Jet為二進位, mblo為文字
        let open = () => {
            let { inst, cmds } = mkStubInst(attrs, (c) => {
                if (/UNION ALL/.test(c.sql)) {
                    return { ok: true, rows: [{ v: c.sql.includes('[mblo]') ? 'a' : 'YQA=' }] }
                }
                return c.type === 'query' ? { ok: true, rows: [] } : { ok: true, n: 1 }
            })
            let w = WOrmMdb({ url: 'mdb://:', db: 'worm', cl: 'users', fdModels: './none', storage: './none.mdb' })
            let evs = []
            w.on('change', (mode) => evs.push(['change', mode]))
            w.on('error', (mode, data, err) => evs.push(['error', mode, typeof err === 'string' ? err : err.message]))
            let call = (fn, rows) => w[fn](rows, { instance: inst }).then((res) => ({ res }), (err) => ({ err: err.message }))
            return { cmds, evs, call }
        }
        let bad = (err) => ({ n: 1, nInserted: 0, nModified: 0, ok: 0, err })
        let exes = (cmds) => cmds.filter((c) => c.type === 'execute').map((c) => c.sql)

        it('R-VALFORM-02 各種類: 未送出任何語句即拒絕, 訊息含欄位位置而不含值, error事件恰一次', async function() {
            for (let [nm, mk, what] of [...ALWAYS, ...TEXTED.map(([nm, mk]) => [nm, mk, 'an object'])]) {
                for (let c of ['str', 'jsn']) {
                    let msg = `invalid data: ${what} can not be stored at [data[1].${c}]`
                    for (let fn of ['insert', 'insertBulk']) {
                        let { cmds, evs, call } = open()
                        assert.deepEqual(await call(fn, [{ id: 'a', str: 'ok', blo: Buffer.from([1]) }, { id: 'b', [c]: mk() }]), { err: msg }, `${nm} ${fn}`)
                        assert.equal(cmds.length, 0, `${nm} ${fn}`)
                        assert.deepEqual(evs, [['error', fn, msg]], `${nm} ${fn}`)
                    }
                    let { cmds, call } = open()
                    assert.deepEqual(await call('save', [{ id: 'b', [c]: mk(), blo: Buffer.from([1]) }]), { res: [bad(msg.replace('data[1]', 'data[0]'))] }, `${nm} save`)
                    assert.equal(cmds.length, 0, `${nm} save`)
                }
            }
        })

        it('R-VALFORM-02 save: 不合之筆ok為0, 同批其餘筆照常寫入, 其二進位欄照常換算', async function() {
            let { cmds, evs, call } = open()
            let { res } = await call('save', [{ id: 'a', jsn: { a: 1 }, blo: Buffer.from([9]) }, { id: 'b', blo: Buffer.from([7]) }, { id: 'c', itg: [1, 2] }, { id: 'd', str: 'x' }])
            let msgs = ['invalid data: an object can not be stored at [data[0].jsn]', 'invalid data: an array can not be stored at [data[2].itg]']
            assert.deepEqual(res, [bad(msgs[0]), { n: 1, nInserted: 1, nModified: 0, ok: 1 }, bad(msgs[1]), { n: 1, nInserted: 1, nModified: 0, ok: 1 }])
            assert.deepEqual(exes(cmds), ['INSERT INTO [users] ([id], [blo]) VALUES (\'b\', 0x07)', 'INSERT INTO [users] ([id], [str]) VALUES (\'d\', \'x\')'])
            //逐筆事件依輸入順序, 新增者為change insert, 皆早於整批之change save
            assert.deepEqual(evs, [['error', 'save', msgs[0]], ['change', 'insert'], ['error', 'save', msgs[1]], ['change', 'insert'], ['change', 'save']])
        })

        it('R-VALFORM-02 save: 不合之筆所給之二進位欄不為其查欄型', async function() {
            let { cmds, call } = open()
            await call('save', [{ id: 'a', jsn: {}, blo: Buffer.from([9]) }, { id: 'b', str: 'x' }])
            assert.equal(cmds.some((c) => /UNION ALL/.test(c.sql)), false)
            assert.equal(exes(cmds).length, 1)
        })

        it('R-VALFORM-02 多筆不合者取索引最小者, 一列內依欄位順序', async function() {
            for (let fn of ['insert', 'insertBulk']) {
                let { call } = open()
                assert.deepEqual(await call(fn, [{ id: 'a' }, { id: 'b', jsn: {}, str: [] }, { id: 'c', str: () => 1 }]), { err: 'invalid data: an array can not be stored at [data[1].str]' }, fn)
                assert.deepEqual(await call(fn, [{ id: 'a', str: Buffer.from([1]) }, { id: 'b', jsn: {} }]), { err: 'invalid data: bytes can not be stored at [data[0].str]' }, fn)
            }
        })

        it('R-VALFORM-02 日期欄: 沒有可寫入之形式者先於日期檢核, save為該筆失敗而非整批拒絕', async function() {
            let { call } = open()
            let { res } = await call('save', [{ id: 'a', dat: ['2026-06-15'] }, { id: 'b', dat: '2026-06-15' }])
            assert.deepEqual(res.map((v) => [v.ok, v.err]), [[0, 'invalid data: an array can not be stored at [data[0].dat]'], [1, undefined]])
        })

        it('R-VALFORM-02 宣告為二進位之欄: 於Jet為文字者查得欄型後拒絕而不寫入, 字串照存; 確為二進位者訊息不變', async function() {
            for (let [v, what] of [[{}, 'an object'], [[1, 2], 'an array'], [new Texted(), 'an object']]) {
                for (let fn of ['insert', 'insertBulk', 'save']) {
                    let { cmds, call } = open()
                    let msg = `invalid data: ${what} can not be stored at [data[0].mblo]`
                    assert.deepEqual(await call(fn, [{ id: 'a', mblo: v }]), fn === 'save' ? { res: [bad(msg)] } : { err: msg }, fn)
                    assert.deepEqual(exes(cmds), [], fn)
                }
            }
            let { cmds, call } = open()
            await call('insert', [{ id: 'a', mblo: 'x', blo: [1, 2] }])
            assert.deepEqual(exes(cmds), ['INSERT INTO [users] ([id], [blo], [mblo]) VALUES (\'a\', 0x0102, \'x\')'])
            assert.deepEqual(await call('insert', [{ id: 'a', blo: {} }]), { err: 'invalid data: only bytes, a string or an array of numbers can be stored at [data[0].blo]' })
        })

        it('R-VALFORM-01 有自己之文字寫法之物件於數值欄、日期欄照寫', async function() {
            let { cmds, call } = open()
            let num = { toString: () => '1.25' }
            let day = { toString: () => '2026-06-15T12:30:45' }
            assert.deepEqual((await call('insert', [{ id: 'a', itg: num, dat: day }])).res, { n: 1, nInserted: 1, ok: 1 })
            assert.deepEqual(exes(cmds), ['INSERT INTO [users] ([id], [itg], [dat]) VALUES (\'a\', \'1.25\', \'2026-06-15 12:30:45\')'])
        })

        it('R-VALFORM-02 非資料表欄位之鍵不寫入, 其值不檢核; null與undefined照舊', async function() {
            let { cmds, call } = open()
            assert.deepEqual((await call('insert', [{ id: 'a', other: { a: 1 }, str: null, jsn: undefined }])).res, { n: 1, nInserted: 1, ok: 1 })
            assert.deepEqual(exes(cmds), ['INSERT INTO [users] ([id], [str]) VALUES (\'a\', NULL)'])
        })

    })

})

import assert from 'assert/strict'
import { importSrc } from './tools/srcDir.mjs'
import { mkStubInst, DataTypes } from './tools/stubInst.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-EVCOPY-01(事件所帶之結果為複本)與 R-ERRMSG-01(錯誤訊息文字)
//  V1 change事件(含save逐筆之insert)傳結果之深層複本: 訂閱函數改寫後, 呼叫端所得之回傳值不變, 其他事件所帶者亦不變
//  V2 無change訂閱者時不發出事件(不複製)
//  M1 error事件與逐筆err取不到訊息者為unknown error(整批reject之值不變, 仍為原值); 取得者遮罩憑證, 且兩者同源


describe('unit-event-copy', function() {

    let WOrmMdb = null

    before(async function() {
        WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
    })

    let attrs = { id: DataTypes.STRING, name: DataTypes.STRING }
    let mk = () => WOrmMdb({ url: 'mdb://username:secretpw', cl: 'users' })

    let cases = [
        ['insert', (w, o) => w.insert([{ id: 'a' }, { id: 'b' }], { ...o, returnList: true }), [{ n: 1, nInserted: 1, ok: 1 }, { n: 1, nInserted: 1, ok: 1 }], ['insert']],
        ['insertBulk', (w, o) => w.insertBulk([{ id: 'a' }, { id: 'b' }], o), { n: 2, nInserted: 2, ok: 1 }, ['insertBulk']],
        ['save', (w, o) => w.save([{ id: 'a' }, { id: 'b' }], o), [{ n: 1, nInserted: 1, nModified: 0, ok: 1 }, { n: 1, nInserted: 1, nModified: 0, ok: 1 }], ['insert', 'insert', 'save']],
        ['del', (w, o) => w.del([{ id: 'a' }], o), [{ n: 1, nDeleted: 1, ok: 1 }], ['del']],
        ['delAll', (w, o) => w.delAll({}, o), { n: 1, nDeleted: 1, ok: 1 }, ['delAll']],
    ]
    for (let [nm, fn, res, modes] of cases) {
        it(`V1 ${nm}: 訂閱函數改寫結果, 回傳值不變`, async function() {
            let w = mk()
            let got = []
            w.on('change', (mode, data, r) => {
                got.push([mode, JSON.stringify(r)])
                for (let v of Array.isArray(r) ? r : [r]) {
                    v.ok = 'changed'
                }
                if (Array.isArray(r)) {
                    r.length = 0
                }
            })
            let { inst } = mkStubInst(attrs, (c) => c.type === 'query' ? { ok: true, rows: [] } : { ok: true, n: 1 })
            assert.deepStrictEqual(await fn(w, { instance: inst }), res)
            assert.deepStrictEqual(got.map((v) => v[0]), modes)
            assert.strictEqual(got[got.length - 1][1], JSON.stringify(res), '訂閱函數得到之結果與回傳值相同, 不受先前事件之改寫影響')
        })
    }

    it('V2 無訂閱者時不發出change事件, 有訂閱者時發出(對照)', async function() {
        let w = mk()
        let n = 0
        let emit = w.emit
        w.emit = function(ev, ...rest) {
            if (ev === 'change') {
                n++
            }
            return emit.call(this, ev, ...rest)
        }
        let { inst } = mkStubInst(attrs, () => ({ ok: true, n: 1 }))
        await w.insertBulk({ id: 'a' }, { instance: inst })
        assert.strictEqual(n, 0)
        w.on('change', () => {})
        await w.insertBulk({ id: 'a' }, { instance: inst })
        assert.strictEqual(n, 1)
    })

    let empties = [['空字串', ''], ['null', null], ['訊息為空之Error', new Error('')]]
    for (let [nm, e] of empties) {
        it(`M1 取不到訊息者(${nm}): 整批之error事件、save與del之逐筆err皆為unknown error`, async function() {
            let w = mk()
            let evs = []
            w.on('error', (mode, data, msg) => {
                evs.push([mode, msg])
            })
            let { inst } = mkStubInst(attrs, (c) => c.type === 'query' ? { ok: true, rows: [] } : { ok: false, error: e })
            let inst2 = { ...inst, jet: { ...inst.jet, query: () => Promise.reject(e) } }
            let r = await w.selectByPk('a', { instance: inst2 }).then((res) => ({ res }), (err) => ({ err }))
            assert.deepStrictEqual(Object.keys(r), ['err'], '須reject')
            assert.strictEqual(r.err, e, 'reject之值為原值, 不因取不到訊息而改變')
            let rs = [...await w.save({ id: 'a' }, { instance: inst }), ...await w.del({ id: 'a' }, { instance: inst })]
            assert.deepStrictEqual(rs.map((v) => [v.ok, v.err]), [[0, 'unknown error'], [0, 'unknown error']])
            assert.deepStrictEqual(evs, [['selectByPk', 'unknown error'], ['save', 'unknown error'], ['del', 'unknown error']])
        })
    }

    it('M1 訊息在內層者取得內層文字並遮罩憑證, 逐筆err與error事件相同', async function() {
        let w = mk()
        let evs = []
        w.on('error', (mode, data, msg) => {
            evs.push(msg)
        })
        let { inst } = mkStubInst(attrs, (c) => c.type === 'query' ? { ok: true, rows: [] } : { ok: false, error: { message: { message: 'fail secretpw end' } } })
        let [r] = await w.save({ id: 'a' }, { instance: inst })
        assert.ok(r.err.includes('fail *** end'), r.err)
        assert.ok(!r.err.includes('secretpw'))
        assert.deepStrictEqual(evs, [r.err])
    })

})

import assert from 'assert'
import wo from '../src/WOrmMdb.mjs'
import { isWindows, setupStorage, cleanStorage, mkOpt } from './unit-setup.mjs'


//spec: w-orm系列套件統一規格.md 之 delAll(find)
//n與nDeleted皆為實際刪除筆數, n不得取全表筆數; find未給或為空物件時刪除全部數據


let nm = 'delall'
let ss = null

if (isWindows()) {
    describe('WOrmMdb delAll', function() {

        let w = null

        before(function() {
            ss = setupStorage(nm)
            w = wo(mkOpt(ss.fpStorage))
            w.on('error', function() {})
        })

        beforeEach(async function() {
            await w.delAll()
            await w.insert([
                { id: 'a', name: 'peter', value: 10 },
                { id: 'b', name: 'rosemary', value: 20 },
                { id: 'c', name: 'kettle', value: 30 },
                { id: 'd', name: 'peterson', value: 40 },
            ])
        })

        after(function() {
            cleanStorage(ss.fdTmp)
        })

        it('find未給時刪除全部數據', async function() {
            let res = await w.delAll()
            assert.strict.deepStrictEqual(res, { n: 4, nDeleted: 4, ok: 1 })
            assert.strict.deepStrictEqual(await w.select(), [])
        })

        it('find為空物件時刪除全部數據', async function() {
            let res = await w.delAll({})
            assert.strict.deepStrictEqual(res, { n: 4, nDeleted: 4, ok: 1 })
        })

        it('條件無命中時回{n:0,nDeleted:0,ok:1}且不視為錯誤', async function() {
            let res = await w.delAll({ name: 'nobody' })
            assert.strict.deepStrictEqual(res, { n: 0, nDeleted: 0, ok: 1 })
            assert.strict.strictEqual((await w.select()).length, 4, '不得誤刪')
        })

        it('帶條件且僅部份命中時n為實際刪除筆數而非全表筆數', async function() {
            let res = await w.delAll({ value: { $gt: 25 } })
            assert.strict.deepStrictEqual(res, { n: 2, nDeleted: 2, ok: 1 })
            let rs = await w.select()
            assert.strict.strictEqual(rs.length, 2)
            assert.strict.deepStrictEqual(rs.map((v) => v.id).sort(), ['a', 'b'])
        })

        it('帶條件僅命中一筆', async function() {
            let res = await w.delAll({ id: 'a' })
            assert.strict.deepStrictEqual(res, { n: 1, nDeleted: 1, ok: 1 })
            assert.strict.strictEqual((await w.select()).length, 3)
        })

        it('刪除範圍與select(find)之結果一致: $in', async function() {
            let find = { id: { $in: ['a', 'c'] } }
            let expect = await w.select(find)
            assert.strict.strictEqual(expect.length, 2)
            let res = await w.delAll(find)
            assert.strict.deepStrictEqual(res, { n: 2, nDeleted: 2, ok: 1 })
        })

        it('帶條件時命中之判定依查詢當下: 查詢與刪除之間被改過而不再符合條件之列仍被刪除, 其間新增之符合者不刪', async function() {
            let si = await w.init()
            let run = si.jet.run
            let other = wo(mkOpt(ss.fpStorage, { useStable: false })) //他方, 不經佇列(同行程之操作共用一個佇列, 於delAll期間排入者會等到其結束)
            let n = 0
            let instance = {
                ...si,
                jet: {
                    ...si.jet,
                    run: async (cmds, opt) => {
                        if (cmds[0].sql.startsWith('DELETE')) { //已查得命中清單而尚未刪除
                            n++
                            await other.save({ id: 'c', value: 1 })
                            await other.insert({ id: 'e', value: 99 })
                        }
                        return run(cmds, opt)
                    },
                },
            }
            try {
                assert.strict.deepStrictEqual(await w.delAll({ value: { $gt: 25 } }, { instance }), { n: 2, nDeleted: 2, ok: 1 })
            }
            finally {
                await si.close()
            }
            assert.strict.strictEqual(n, 1)
            assert.strict.deepStrictEqual((await w.select()).map((v) => v.id).sort(), ['a', 'b', 'e'])
        })

        it('刪除範圍與select(find)之結果一致: $nin', async function() {
            let find = { id: { $nin: ['a'] } }
            let expect = await w.select(find)
            assert.strict.strictEqual(expect.length, 3)
            let res = await w.delAll(find)
            assert.strict.deepStrictEqual(res, { n: 3, nDeleted: 3, ok: 1 })
            assert.strict.deepStrictEqual((await w.select()).map((v) => v.id), ['a'])
        })

        it('$regex(系列白名單外)整批reject且不刪除任何數據', async function() {
            //spec: dspec〈一之三〉5.; 傳了白名單外之運算子一律整批reject, 不得視為無條件而全刪(1.0.36 為字面子字串比對而刪除peter與peterson)
            await assert.strict.rejects(w.delAll({ name: { $regex: 'PeT', $options: '$i' } }), /unsupported operator \[\$regex\]/)
            assert.strict.strictEqual((await w.select()).length, 4, '不得刪除任何數據')
        })

        it('刪除範圍與select(find)之結果一致: 字串等值不分大小寫(Jet)', async function() {
            let find = { name: 'PETER' }
            let expect = await w.select(find)
            assert.strict.strictEqual(expect.length, 1, '僅peter, 不含peterson')
            let res = await w.delAll(find)
            assert.strict.deepStrictEqual(res, { n: 1, nDeleted: 1, ok: 1 })
            assert.strict.deepStrictEqual((await w.select()).map((v) => v.id).sort(), ['b', 'c', 'd'])
        })

        it('傳了非條件物件(null、陣列、字串)整批reject且不刪除任何數據(不得視為無條件而全刪)', async function() {
            //spec: dspec〈一之一〉2.
            for (let bad of [null, [], 'a', 123, [{ id: 'a' }]]) {
                await assert.strict.rejects(w.delAll(bad), /invalid find: condition must be a plain object/, JSON.stringify(bad))
            }
            assert.strict.strictEqual((await w.select()).length, 4, '不得刪除任何數據')
        })

        it('刪除範圍與select(find)之結果一致: 複合條件', async function() {
            let find = { '$or': [{ value: { '$lte': 10 } }, { value: { '$gte': 40 } }] }
            let expect = await w.select(find)
            assert.strict.strictEqual(expect.length, 2)
            let res = await w.delAll(find)
            assert.strict.deepStrictEqual(res, { n: 2, nDeleted: 2, ok: 1 })
        })

        it('於空表執行回{n:0,nDeleted:0,ok:1}', async function() {
            await w.delAll()
            assert.strict.deepStrictEqual(await w.delAll(), { n: 0, nDeleted: 0, ok: 1 })
            assert.strict.deepStrictEqual(await w.delAll({ id: 'a' }), { n: 0, nDeleted: 0, ok: 1 })
        })

        it('大量數據帶條件刪除時分批送出且筆數精確', async function() {
            await w.delAll()
            let rs = []
            for (let i = 0; i < 450; i++) {
                rs.push({ id: `k${i}`, name: `N${i}`, value: i })
            }
            await w.insertBulk(rs)
            assert.strict.strictEqual((await w.select()).length, 450)

            //命中250筆, 超出單一IN清單上限(200)故須分批
            let res = await w.delAll({ value: { $gte: 200 } })
            assert.strict.deepStrictEqual(res, { n: 250, nDeleted: 250, ok: 1 })
            assert.strict.strictEqual((await w.select()).length, 200)
        })

        it('含單引號之主鍵可正確刪除', async function() {
            await w.delAll()
            await w.insert([{ id: `it's`, name: `O'Brien`, value: 1 }])
            let res = await w.delAll({ name: `O'Brien` })
            assert.strict.deepStrictEqual(res, { n: 1, nDeleted: 1, ok: 1 })
        })

    })
}
